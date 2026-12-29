import { Effect, Schema } from "effect";
import {
  type Channel,
  type ChannelPeer,
  type KbContext,
  type Embedding,
  ClientMessageSchema,
  NO_EMBEDDING,
  type ServerMessage,
  VIRTUAL_ORIGIN,
  WIRE_PROTOCOL,
  personOnWire,
  type Person,
} from "@kb/contracts";
import type { KbNode, KbTx } from "@kb/model";
import { bunFileSystemLayer } from "@kb/runtime";
import { keepCapture } from "@kb/workspace-fs";
import { VersionedJson } from "./delivery.ts";
import type { Caller } from "./guard.ts";
import { ScreenHub } from "./screens.ts";

/** Bun.serve websocket attachment (server boundary only). */
export type WsData = {
  /** This connection, and no other. */
  clientId: string;
  /** Whose connection it is, as the request guard found its handshake. */
  caller: Caller;
};

/** A frame could not be handed to the socket: the client has gone. */
export class ClientGone extends Schema.TaggedError<ClientGone>()("Kb/ClientGone", {}) {}

/**
 * Outbound send handle for a live WS client. It fails when the socket did not
 * take the frame; the hub's own frames ignore that, and a screen command
 * reads it as a tab that is gone.
 */
export type ClientSend = (text: string) => Effect.Effect<void, ClientGone>;

interface ClientState {
  /** {@link ClientSend} with the failure ignored: what every hub frame goes through. */
  send: (text: string) => Effect.Effect<void>;
  /** The handle itself, for the screens, which need to know a frame was taken. */
  deliver: ClientSend;
  /** Whose connection it is ({@link WsData.caller}). */
  caller: Caller;
  watchTx: boolean;
  subs: Map<string, RowSubscription>;
}

/**
 * The plugin channels the hub routes `channel` frames to (`channel.ts`): the
 * channels held by the registry and server kernels for the duration of a
 * callback.
 */
export type ChannelDirectory = <A>(
  use: (channels: ReadonlyMap<string, Channel>) => Effect.Effect<A>,
) => Effect.Effect<A>;

const NO_CHANNELS: ChannelDirectory = (use) => use(new Map());

interface RowSubscription {
  readonly id: string;
  readonly query: string;
  readonly send: ClientState["send"];
  lastHash: string;
}

interface HashedAnswer {
  readonly result: ReturnType<KbContext["index"]["answerDatalog"]>;
  readonly hash: string;
}

interface QueryGroup {
  readonly subs: Set<RowSubscription>;
  readonly release: () => void;
  answer?: HashedAnswer;
  /** The hash every subscriber last saw, when they all agree. */
  settled?: string | undefined;
}

type QueryAnswer = { ok: true; answer: HashedAnswer } | { ok: false; message: string };

const byId = (a: KbNode, b: KbNode): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export function rowsHash(rows: unknown[][]): string {
  return String(Bun.hash(JSON.stringify(rows)));
}

/**
 * Live WS graph + query subscription hub for `kb ui`.
 *
 * The hub is a reader of the session's transaction log, not a second producer
 * of deltas. It used to keep a private copy of the node set as clients last
 * saw it and diff `storedNodes()` against it on every commit, which made it
 * the third place a delta was derived and the only one that could disagree
 * with the store. Now it subscribes at construction and forwards what the log
 * says happened.
 *
 * Every frame goes to every watcher, including the client that caused the
 * write. Suppressing the echo was what left an origin's `rev` one behind after
 * each of its own writes, so the next foreign tx read as a gap and cost a full
 * snapshot. The browser lays each frame under its own unconfirmed writes
 * instead of over them (DESIGN-UI.md → Replica sync), so its own echo is just
 * the next rev.
 *
 * Clients are tracked by an opaque clientId with an Effect-valued send
 * handle (acquired from the socket writer at the server boundary). Message
 * processing, publishing and cleanup are Effect programs — every method
 * returns `Effect<void>` and never throws.
 *
 * It knows nothing about the saved-query virtual set any more. It used to be
 * handed those nodes at construction, which made it the one surface where a
 * node reached a client without a transaction; `SavedQuerySet` owns them now
 * and logs their changes, so the hub reads them off the log like everything
 * else.
 *
 * A connection that publishes a screen is a UI tab. The hub owns the
 * connections, so it hands {@link screens} what concerns them — a published
 * record, an answer to a command, a close — and that hub owns the rest.
 *
 * A `channel` frame goes to the plugin that owns that channel, with the
 * connection it came from as its peer, and a close reaches every channel.
 * The hub knows no channel by name.
 */
export class SubscriptionHub {
  private clients = new Map<string, ClientState>();
  private queries = new Map<string, QueryGroup>();
  /** This hub, among every hub a root has had: what keeps a version from naming two graphs. */
  private readonly instance = crypto.randomUUID();
  private kept: VersionedJson | null = null;
  /** How often the manifest moved under this hub ({@link manifestChanged}). */
  private manifests = 0;
  /**
   * Each node's JSON, from when the graph was sent with it. A write replaces
   * a node, so a graph sent after an edit writes out what the edit wrote and
   * joins the rest; {@link publish} forgets the text of a node its writer
   * changed in place.
   */
  private readonly texts = new WeakMap<KbNode, string>();
  private ctx: KbContext;
  private readonly channels: ChannelDirectory;
  /** What an app that frames the page may have, which each connection is told. */
  private readonly embedding: Embedding;
  private readonly unsubscribe: () => void;
  /** The folder of the root's own extensions the server watches, or null ({@link extensionWatch}). */
  private watching: string | null = null;
  /** The screens of the connections that are UI tabs; the pictures they draw kept under the root. */
  readonly screens: ScreenHub;

  constructor(
    ctx: KbContext,
    channels: ChannelDirectory = NO_CHANNELS,
    embedding: Embedding = NO_EMBEDDING,
  ) {
    this.ctx = ctx;
    this.embedding = embedding;
    this.screens = new ScreenHub((name, picture) =>
      keepCapture(ctx.root, name, picture).pipe(Effect.provide(bunFileSystemLayer)),
    );
    this.channels = channels;
    this.unsubscribe = ctx.log.subscribe((tx) => {
      // The log calls back synchronously from inside the commit; the sends it
      // produces are synchronous too, so forking keeps frame order while
      // refusing to let a slow client block the writer.
      Effect.runFork(this.publish(tx));
    });
  }

  /** Detach from the log. The server scope owns this. */
  dispose(): void {
    this.unsubscribe();
    this.clients.clear();
    for (const group of this.queries.values()) group.release();
    this.queries.clear();
    Effect.runFork(this.screens.dispose());
  }

  /**
   * The manifest this server stands at, by name: another one after each
   * {@link manifestChanged}, and in another server process.
   */
  get manifest(): string {
    return `${this.instance}.${this.manifests}`;
  }

  /** Runtime definitions moved without a node delta; answers still follow the index. */
  manifestChanged(): Effect.Effect<void> {
    return Effect.suspend(() => {
      this.manifests += 1;
      return this.broadcast({ op: "manifest-changed", manifest: this.manifest }).pipe(
        Effect.andThen(this.publishRows(this.ctx.log.head)),
      );
    });
  }

  /**
   * Whether the server watches the root's own extensions, and which folder
   * (`null`: it does not): told to every connection now, and to each one
   * greeted later.
   */
  extensionWatch(folder: string | null): Effect.Effect<void> {
    if (folder === this.watching) return Effect.void;
    this.watching = folder;
    return this.broadcast({ op: "extension-watch", folder });
  }

  /** `message` to every connection. */
  private broadcast(message: ServerMessage): Effect.Effect<void> {
    const payload = JSON.stringify(message);
    return Effect.forEach([...this.clients.values()], (client) => client.send(payload), {
      discard: true,
    });
  }

  /** Test hook: number of live clients. */
  get clientCount(): number {
    return this.clients.size;
  }

  /**
   * The graph as `GET /api/graph` sends it (`GraphSnapshot`), at the state of
   * the session: the index's generation (which every change to the node set
   * bumps, virtual nodes included) and the log's head (the `rev` it names).
   * Nothing else moves it, so a reload, a second tab or a resync is answered
   * from what was made for the first. Its version is unique across server
   * processes too (a restart starts generations over).
   *
   * Its nodes are not checked against the wire's schema: a store decodes
   * every node it reads, and the client checks what it is sent.
   */
  get graph(): VersionedJson {
    const version = `${this.instance}.${this.ctx.index.generation}.${this.ctx.log.head}`;
    if (this.kept?.version !== version) {
      this.kept = new VersionedJson(version, () => this.graphText());
    }
    return this.kept;
  }

  private graphText(): string {
    const nodes = [...this.ctx.index.allNodes()].toSorted(byId);
    const texts = nodes.map((node) => this.wireText(node));
    const virtual = nodes.filter(({ id }) => this.ctx.index.isVirtual(id)).map(({ id }) => id);
    return `{"rev":${this.ctx.log.head},"nodes":[${texts.join(",")}],"virtual":${JSON.stringify(virtual)}}`;
  }

  private wireText(node: KbNode): string {
    let text = this.texts.get(node);
    if (text === undefined) {
      text = JSON.stringify(node);
      this.texts.set(node, text);
    }
    return text;
  }

  /**
   * Register `caller`'s client and greet it: `hello`, then who the server
   * takes it to be, then whether it watches the root's own extensions.
   */
  addClient(clientId: string, deliver: ClientSend, caller: Caller): Effect.Effect<void> {
    const send = (text: string) => Effect.ignore(deliver(text));
    this.forgetSubscriptions(clientId);
    this.clients.set(clientId, { send, deliver, caller, watchTx: false, subs: new Map() });
    const greeting: ServerMessage[] = [
      {
        op: "hello",
        rev: this.ctx.log.head,
        protocol: WIRE_PROTOCOL,
        manifest: this.manifest,
      },
      {
        op: "person",
        person: caller.person === null ? null : personOnWire(caller.person),
        ...(this.embedding.origins.length === 0 ? {} : { embedding: this.embedding }),
      },
      { op: "extension-watch", folder: this.watching },
    ];
    return Effect.forEach(greeting, (frame) => send(JSON.stringify(frame)), { discard: true });
  }

  /** Forget a client (socket closed / session interrupted). */
  removeClient(clientId: string): Effect.Effect<void> {
    this.forgetSubscriptions(clientId);
    this.clients.delete(clientId);
    const dropChannels = this.channels((channels) =>
      Effect.forEach(channels.values(), (channel) => channel.drop(clientId), { discard: true }),
    );
    return this.screens.drop(clientId).pipe(Effect.andThen(dropChannels));
  }

  private forgetSubscriptions(clientId: string): void {
    const client = this.clients.get(clientId);
    if (client === undefined) return;
    for (const id of client.subs.keys()) this.unsubscribeRows(client, id);
  }

  private unsubscribeRows(client: ClientState, id: string): void {
    const sub = client.subs.get(id);
    if (sub === undefined) return;
    client.subs.delete(id);
    const group = this.queries.get(sub.query);
    if (group === undefined) return;
    group.subs.delete(sub);
    this.releaseIfEmpty(sub.query, group);
  }

  private releaseIfEmpty(query: string, group: QueryGroup): void {
    if (group.subs.size !== 0) return;
    group.release();
    this.queries.delete(query);
  }

  private subscribeRows(client: ClientState, id: string, query: string): Effect.Effect<void> {
    let group = this.queries.get(query);
    if (group === undefined) {
      group = { subs: new Set(), release: this.ctx.index.retainDatalog(query) };
      this.queries.set(query, group);
    }
    const evaluated = this.evaluate(query, group);
    if (!evaluated.ok) {
      this.releaseIfEmpty(query, group);
      return this.queryError(client.send, id, evaluated.message);
    }

    const { result, hash } = evaluated.answer;
    let sub = client.subs.get(id);
    if (sub?.query === query) {
      sub.lastHash = hash;
    } else {
      this.unsubscribeRows(client, id);
      sub = { id, query, send: client.send, lastHash: hash };
      client.subs.set(id, sub);
      group.subs.add(sub);
    }
    if (group.subs.size === 1) group.settled = hash;
    else if (group.settled !== hash) group.settled = undefined;
    return this.sendRows(sub, this.ctx.log.head, result.rows);
  }

  private sendRows(sub: RowSubscription, rev: number, rows: unknown[][]): Effect.Effect<void> {
    return sub.send(JSON.stringify({ op: "rows", id: sub.id, rev, rows }));
  }

  private queryError(send: ClientState["send"], id: string, message: string): Effect.Effect<void> {
    return send(JSON.stringify({ op: "error", id, code: "query_error", message }));
  }

  /** `clientId` as a peer of the channel `channel`: what it may know of the connection. */
  private peer(
    clientId: string,
    channel: string,
    client: ClientState,
    person: Person,
  ): ChannelPeer {
    return {
      connection: clientId,
      person,
      tab: () => this.screens.tabOf(clientId),
      send: (data) => {
        const frame: ServerMessage = { op: "channel", channel, data };
        return client.send(JSON.stringify(frame));
      },
    };
  }

  /**
   * `clientId` speaks on the plugin channel `id`. A channel's plugin acts
   * for the person (the agent sidebar runs turns on their model, as their
   * agent), so only they speak on one.
   */
  private speak(
    clientId: string,
    client: ClientState,
    id: string,
    data: unknown,
  ): Effect.Effect<void> {
    const { person } = client.caller;
    if (client.caller.kind !== "person" || person === null) {
      return client.send(
        JSON.stringify({
          op: "error",
          id,
          code: "forbidden",
          message:
            "only the person speaks on a plugin channel, and this connection is not authenticated as them",
        }),
      );
    }
    return this.channels((channels) => {
      const channel = channels.get(id);
      if (channel === undefined) {
        return client.send(
          JSON.stringify({
            op: "error",
            id,
            code: "unknown_channel",
            message: `no plugin owns the channel ${id}`,
          }),
        );
      }
      return channel.receive(this.peer(clientId, id, client, person), data);
    });
  }

  /** Process one inbound WS frame. Never throws; failures become `error` frames. */
  handleMessage(clientId: string, raw: string): Effect.Effect<void> {
    const client = this.clients.get(clientId);
    if (!client) return Effect.void;

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return client.send(
        JSON.stringify({
          op: "error",
          code: "invalid_json",
          message: "message is not valid JSON",
        }),
      );
    }

    const result = ClientMessageSchema.safeParse(parsed);
    if (!result.success) {
      return client.send(
        JSON.stringify({
          op: "error",
          code: "invalid_message",
          message: result.error.issues.map((i) => i.message).join("; "),
        }),
      );
    }

    const msg = result.data;
    switch (msg.op) {
      case "ping":
        return client.send(JSON.stringify({ op: "pong" }));
      case "watch-tx":
        client.watchTx = msg.enabled;
        return Effect.void;
      case "unsubscribe":
        this.unsubscribeRows(client, msg.id);
        return Effect.void;
      case "screen":
        return this.screens.publish(
          clientId,
          msg.tab,
          client.deliver,
          msg.state,
          client.caller.person === null ? null : personOnWire(client.caller.person),
        );
      case "screen-ack":
        return this.screens.ack(clientId, msg.id, msg.result);
      case "channel":
        return this.speak(clientId, client, msg.channel, msg.data);
      case "since": {
        // The frames themselves, not a nudge to refetch: a client that missed
        // three edits should receive three edits. Sent regardless of
        // `watchTx`, because asking is the opt-in.
        // GAP [[01MAQ6JC57A5604DSCYP2A238B]]: the rev is a number alone, so
        // over a store that replaced the client's it can answer with frames.
        const caught = this.ctx.log.since(msg.rev);
        if (caught === "snapshot-required") {
          return client.send(JSON.stringify({ op: "snapshot-required", head: this.ctx.log.head }));
        }
        if (caught.length === 0) return Effect.void;
        return Effect.forEach(caught, (tx) => client.send(this.txFrame(tx))).pipe(Effect.asVoid);
      }
      case "subscribe":
        return this.subscribeRows(client, msg.id, msg.query);
      default: {
        // Unreachable: `never` makes the compiler prove the switch is
        // exhaustive over ClientMessage. The clause exists because the switch
        // must produce a value, and it answers with a frame rather than a
        // throw so this method keeps its "never throws" contract.
        const unhandled: never = msg;
        return client.send(
          JSON.stringify({
            op: "error",
            code: "invalid_message",
            message: `unsupported op: ${JSON.stringify(unhandled)}`,
          }),
        );
      }
    }
  }

  /** The `tx` frame for one logged transaction. */
  private txFrame(tx: KbTx): string {
    const frame: ServerMessage = {
      op: "tx",
      rev: tx.rev,
      upserts: tx.ops.upserts,
      deletes: tx.ops.deletes,
      ...(tx.origin === VIRTUAL_ORIGIN ? { virtual: true as const } : {}),
    };
    return JSON.stringify(frame);
  }

  /**
   * Forward one logged transaction: the delta to every watcher, then the rows
   * of every subscription whose answer moved.
   *
   * The hub reads each live query once. A settled group skips fan-out when
   * its hash still holds. The per-subscription hash also accounts for clients
   * that joined after the index moved and already saw the new rows.
   */
  private publish(tx: KbTx): Effect.Effect<void> {
    // A writer may commit the very node the graph holds, changed in place.
    for (const { id } of tx.ops.upserts) {
      const held = this.ctx.index.getNode(id);
      if (held !== undefined) this.texts.delete(held);
    }
    const payload = this.txFrame(tx);
    const sends: Effect.Effect<void>[] = [];

    for (const c of this.clients.values()) {
      if (c.watchTx) sends.push(c.send(payload));
    }

    return Effect.all([...sends, this.publishRows(tx.rev)]).pipe(Effect.asVoid);
  }

  /** Re-evaluate live answers at this revision, independently of a node delta. */
  private publishRows(rev: number): Effect.Effect<void> {
    const sends: Effect.Effect<void>[] = [];
    for (const [query, group] of this.queries) {
      const evaluated = this.evaluate(query, group);
      if (!evaluated.ok) {
        for (const sub of group.subs) {
          sends.push(this.queryError(sub.send, sub.id, evaluated.message));
        }
        continue;
      }

      const { result, hash } = evaluated.answer;
      if (group.settled === hash) continue;
      for (const sub of group.subs) {
        if (hash === sub.lastHash) continue;
        sub.lastHash = hash;
        sends.push(this.sendRows(sub, rev, result.rows));
      }
      group.settled = hash;
    }

    if (sends.length === 0) return Effect.void;
    return Effect.all(sends).pipe(Effect.asVoid);
  }

  /** Run one query against the index; a datalog failure is an answer too. */
  private evaluate(query: string, group: QueryGroup): QueryAnswer {
    try {
      const result = this.ctx.index.answerDatalog({ edn: query });
      if (group.answer?.result === result) return { ok: true, answer: group.answer };
      group.answer = { result, hash: rowsHash(result.rows) };
      return { ok: true, answer: group.answer };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
  }
}
