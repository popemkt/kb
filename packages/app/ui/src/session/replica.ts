/**
 * The browser replica's sync with the server's transaction log, as one state
 * machine. DESIGN-UI.md → Replica sync states it, transition by transition;
 * this class is that table. It owns the replica's `rev`, the server image, the
 * holds of unconfirmed local writes and the phase of the stream. The socket
 * only carries messages, and the graph store only holds what this machine
 * applies.
 */
import type { GraphSnapshot, ServerMessage } from "@kb/contracts";
import type { KbNode, StoreTx } from "@kb/model";
import { sortWireNodes } from "@/lib/tx";

/** The graph-stream messages of the socket, as the server sends them. */
export type GraphMessage = Extract<ServerMessage, { op: "hello" | "tx" | "snapshot-required" }>;

/** Everything on the network side that can move the machine. */
export type SyncEvent =
  | GraphMessage
  | { op: "snapshot"; snapshot: GraphSnapshot }
  | { op: "snapshot-failed" }
  | { op: "retry" }
  | { op: "reconcile" };

export type SyncPhase =
  | { readonly tag: "live" }
  /**
   * A `since(from)` is outstanding; a later gap from the same rev is the same
   * question. `installed`: it was asked of the snapshot just installed at
   * `from`, which is this socket's server's.
   */
  | { readonly tag: "catching-up"; readonly from: number; readonly installed: boolean }
  /**
   * The server answered `snapshot-required`; only an installed snapshot leaves
   * this. `crossed`: a new socket said hello while the fetch was in flight, so
   * what it brings may be the server's before it.
   */
  | {
      readonly tag: "awaiting-snapshot";
      readonly fetching: boolean;
      readonly crossed: boolean;
      readonly failures: number;
    };

/**
 * Where the machine's decisions land: the visible replica. `virtual`, the
 * whole virtual set (the nodes served from a source that is not the store),
 * comes with an apply that moved it and with every install.
 */
export interface ReplicaView {
  /** Whether what the page shows would still be an outline with `tx`, stored nodes all: every child there, under one parent. */
  stands(tx: StoreTx): boolean;
  apply(tx: StoreTx, rev: number, virtual?: readonly KbNode[]): void;
  install(nodes: KbNode[], rev: number, virtual: readonly KbNode[]): void;
  /** The node as the replica shows it now, which for a held id is its local image. */
  local(id: string): KbNode | undefined;
  /** A frame made elsewhere changed what the page shows (none of it this page's held writes). */
  arrived(): void;
}

/** What the machine asks of the network. */
export interface ReplicaLink {
  since(rev: number): void;
  fetchSnapshot(): void;
  retryAfter(ms: number): void;
}

/** One pushed local write the server has not confirmed: what it touched, and the rev its receipt named. */
export class Hold {
  readonly ids = new Set<string>();
  at: number | null = null;
}

const LIVE: SyncPhase = { tag: "live" };
const NOTHING: StoreTx = { upserts: [], deletes: [] };
const NOT_FETCHED = {
  tag: "awaiting-snapshot",
  fetching: false,
  crossed: false,
  failures: 0,
} as const satisfies SyncPhase;
const RETRY_INITIAL_MS = 500;
const RETRY_MAX_MS = 10_000;

export class BrowserReplica {
  private phase: SyncPhase = LIVE;
  private rev: number;
  private readonly server: Map<string, KbNode>;
  private readonly holds = new Set<Hold>();
  private readonly view: ReplicaView;
  private readonly link: () => ReplicaLink | null;
  /**
   * What the visible replica takes of the server image, by id (`null`: it is
   * gone), not yet applied. Each entry point applies it once, at its end, all
   * of it or, while it does not stand with what is held, none (`standing`).
   */
  private readonly taken = new Map<string, KbNode | null>();
  /** The rev the view was last given; a frame that changes nothing still moves it. */
  private shownRev: number;
  /**
   * The ids of the server image the server holds as virtual: what a snapshot
   * names, what a virtual frame adds or removes, and what a stored write of
   * the same id takes out of the set, as the server's index does.
   */
  private readonly virtual: Set<string>;
  /** The virtual set moved since the view was last given it. */
  private virtualMoved = false;

  constructor(
    nodes: readonly KbNode[],
    rev: number,
    view: ReplicaView,
    link: () => ReplicaLink | null,
    virtual: Iterable<string> = [],
  ) {
    this.server = new Map(nodes.map((node) => [node.id, node]));
    this.virtual = new Set(virtual);
    this.rev = rev;
    this.shownRev = rev;
    this.view = view;
    this.link = link;
  }

  get state(): { readonly phase: SyncPhase; readonly rev: number; readonly holds: number } {
    return { phase: this.phase, rev: this.rev, holds: this.holds.size };
  }

  receive(event: SyncEvent): void {
    this.receiveAll([event]);
  }

  /**
   * Move the machine through `events`, in order, then apply what they decided
   * to the visible replica as one update: a burst of frames is one view
   * apply, at the burst's rev.
   */
  receiveAll(events: Iterable<SyncEvent>): void {
    for (const event of events) this.step(event);
    this.flush();
  }

  private step(event: SyncEvent): void {
    const awaiting = this.phase.tag === "awaiting-snapshot" ? this.phase : null;
    switch (event.op) {
      case "tx":
        if (awaiting === null) this.frame(event);
        return;
      case "hello":
        this.greeted(event.rev);
        return;
      case "snapshot-required":
        if (this.isInstalledHead(event.head)) this.phase = LIVE;
        else this.fetch(awaiting ?? NOT_FETCHED);
        return;
      case "retry":
        if (awaiting !== null) this.fetch(awaiting);
        return;
      case "snapshot-failed":
        if (awaiting?.fetching !== true) return;
        this.phase = { ...awaiting, fetching: false, failures: awaiting.failures + 1 };
        this.link()?.retryAfter(Math.min(RETRY_INITIAL_MS * 2 ** awaiting.failures, RETRY_MAX_MS));
        return;
      case "snapshot":
        if (awaiting !== null) this.install(event.snapshot, !awaiting.crossed);
        return;
      case "reconcile":
        if (awaiting === null && !this.asked()) this.ask();
        return;
      // Exhaustive over SyncEvent['op']; switch-exhaustiveness-check guards it
      // no default
    }
  }

  /**
   * A new socket, whose server is at `head`. It is asked `since` whatever the
   * head: it has no question outstanding, and what commits between its hello
   * and its reading `watch-tx` is sent to nobody. At this rev there may be
   * nothing to answer, so no answer is awaited. A snapshot already awaited
   * stays awaited: the fetch of one in flight may be answered by the server
   * before this one.
   * GAP [[01MAMTDBSGFZKFYBA1QNJ4B3SX]] a hello names no store, so another at this rev is taken for this one
   */
  private greeted(head: number): void {
    if (this.phase.tag === "awaiting-snapshot") {
      if (this.phase.fetching) this.phase = { ...this.phase, crossed: true };
      else this.fetch(this.phase);
      return;
    }
    this.ask();
    if (head === this.rev) this.phase = LIVE;
  }

  /**
   * Whether `snapshot-required` at `head` answers the `since` of a snapshot
   * just installed at that head. A server whose log does not cover its store
   * answers so for every rev up to its head until the next commit: another
   * snapshot would be the same one, and asked about again.
   */
  private isInstalledHead(head: number): boolean {
    return this.phase.tag === "catching-up" && this.phase.installed && head === this.rev;
  }

  /** Hold what a local write touched until its push settles. `into` is joined while unsettled. */
  hold(ids: Iterable<string>, into?: Hold): Hold {
    const hold = into !== undefined && into.at === null && this.holds.has(into) ? into : new Hold();
    for (const id of ids) hold.ids.add(id);
    this.holds.add(hold);
    return hold;
  }

  /** The push succeeded: release once `rev` reaches the rev its receipt named. */
  settle(hold: Hold, rev: number): void {
    if (!this.holds.has(hold)) return;
    hold.at = rev;
    // While a snapshot is awaited, its install decides (it may already contain the write).
    if (this.phase.tag !== "awaiting-snapshot" && rev <= this.rev) this.show(this.release([hold]));
    this.flush();
  }

  /** Discard a speculative hold and catch up to the server's graph. */
  drop(hold: Hold): void {
    if (!this.holds.has(hold)) return;
    this.show(this.release([hold]));
    this.receive({ op: "reconcile" });
  }

  private frame(tx: Extract<GraphMessage, { op: "tx" }>): void {
    if (tx.rev <= this.rev) return; // duplicate/stale — already have it
    if (tx.rev !== this.rev + 1) {
      if (!this.asked()) this.ask();
      return;
    }
    for (const id of tx.deletes) this.server.delete(id);
    for (const node of tx.upserts) this.server.set(node.id, node);
    this.moveVirtual(tx);
    this.rev = tx.rev;
    this.phase = LIVE;
    const shown: StoreTx = {
      upserts: tx.upserts.filter((node) => !this.isHeld(node.id)),
      deletes: tx.deletes.filter((id) => !this.isHeld(id)),
    };
    this.show(shown);
    if (shown.upserts.length + shown.deletes.length > 0) this.view.arrived();
    this.show(this.release(this.confirmedBy(this.rev)));
  }

  /** `ofSocket`: the snapshot is this socket's server's, not one's before it. */
  private install(snapshot: GraphSnapshot, ofSocket: boolean): void {
    const known = [...this.server.keys(), ...this.taken.keys()];
    this.server.clear();
    for (const node of snapshot.nodes) this.server.set(node.id, node);
    this.virtual.clear();
    for (const id of snapshot.virtual ?? []) this.virtual.add(id);
    this.virtualMoved = true;
    this.rev = snapshot.rev;
    this.phase = { tag: "catching-up", from: this.rev, installed: ofSocket };
    // Frames were ignored while the snapshot was awaited; ask for any after it.
    this.link()?.since(this.rev);
    // The snapshot is all there is to take: nothing taken before it stands.
    this.taken.clear();
    this.show(this.release(this.confirmedBy(this.rev)));
    this.show({ upserts: snapshot.nodes, deletes: known.filter((id) => !this.server.has(id)) });
    if (this.standing() === null) return;
    const shown = new Map(this.server);
    for (const hold of this.holds) {
      for (const id of hold.ids) {
        const local = this.view.local(id);
        if (local) shown.set(id, local);
        else shown.delete(id);
      }
    }
    this.taken.clear();
    this.shownRev = this.rev;
    this.virtualMoved = false;
    this.view.install(sortWireNodes([...shown.values()]), this.rev, this.virtualNodes());
  }

  /** What `tx` does to the virtual set: a virtual frame is the set's; any other write takes its ids out. */
  private moveVirtual(tx: Extract<GraphMessage, { op: "tx" }>): void {
    if (tx.virtual === true) {
      for (const id of tx.deletes) this.virtual.delete(id);
      for (const node of tx.upserts) this.virtual.add(node.id);
      this.virtualMoved = true;
      return;
    }
    for (const id of [...tx.deletes, ...tx.upserts.map((node) => node.id)])
      if (this.virtual.delete(id)) this.virtualMoved = true;
  }

  /** The virtual set as the server image holds it. */
  private virtualNodes(): KbNode[] {
    return [...this.virtual].flatMap((id) => this.server.get(id) ?? []);
  }

  private fetch(awaiting: Extract<SyncPhase, { tag: "awaiting-snapshot" }>): void {
    if (awaiting.fetching) return;
    this.phase = { ...awaiting, fetching: true, crossed: false };
    this.link()?.fetchSnapshot();
  }

  private asked(): boolean {
    return this.phase.tag === "catching-up" && this.phase.from === this.rev;
  }

  private ask(): void {
    this.phase = { tag: "catching-up", from: this.rev, installed: false };
    this.link()?.since(this.rev);
  }

  private confirmedBy(rev: number): Hold[] {
    return [...this.holds].filter((hold) => hold.at !== null && hold.at <= rev);
  }

  private isHeld(id: string): boolean {
    for (const hold of this.holds) if (hold.ids.has(id)) return true;
    return false;
  }

  /** Forget `done`; each id no other hold still holds goes back to its server image. */
  private release(done: readonly Hold[]): StoreTx {
    for (const hold of done) this.holds.delete(hold);
    const upserts: KbNode[] = [];
    const deletes: string[] = [];
    const freed = new Set(done.flatMap((hold) => [...hold.ids]));
    for (const id of freed) {
      if (this.isHeld(id)) continue;
      const node = this.server.get(id);
      if (node) upserts.push(node);
      else deletes.push(id);
    }
    return { upserts, deletes };
  }

  /** The visible replica takes `tx` — deletes, then upserts — at this entry point's end. */
  private show(tx: StoreTx): void {
    for (const id of tx.deletes) this.taken.set(id, null);
    for (const node of tx.upserts) this.taken.set(node.id, node);
  }

  /**
   * What was taken, as one change to the page, but for what a write holds by
   * now, whose release takes it again. Null while it does not stand with what
   * is held: a row the person moved, and another writer moved too, would be
   * under two parents, and no write over such an outline is taken. With
   * nothing held the page becomes the server image, which stands.
   */
  private standing(): StoreTx | null {
    const upserts: KbNode[] = [];
    const deletes: string[] = [];
    for (const [id, node] of this.taken) {
      if (this.isHeld(id)) continue;
      if (node === null) deletes.push(id);
      else upserts.push(node);
    }
    if (this.holds.size === 0) return { upserts, deletes };
    const stored = upserts.filter((node) => !this.virtual.has(node.id));
    return this.view.stands({ upserts: stored, deletes }) ? { upserts, deletes } : null;
  }

  /** Apply what was taken, once, if it stands; a later take of an id replaces an earlier one. */
  private flush(): void {
    const tx = this.taken.size === 0 ? NOTHING : this.standing();
    if (tx !== null) this.taken.clear();
    const change = tx ?? NOTHING;
    const moved = this.shownRev !== this.rev || this.virtualMoved;
    if (!moved && change.upserts.length + change.deletes.length === 0) return;
    this.shownRev = this.rev;
    const virtual = this.virtualMoved ? this.virtualNodes() : undefined;
    this.virtualMoved = false;
    this.view.apply(change, this.rev, virtual);
  }
}
