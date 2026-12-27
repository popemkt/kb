/**
 * What the page shows is an outline whatever arrives while its own writes are
 * unconfirmed (DESIGN-UI.md → Replica sync): two writers move, add, edit and
 * delete rows of one outline, the page's writes reach the server late, and
 * its answers, its frames and a snapshot come in any order the network gives.
 */
import { Effect } from "effect";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { WireNode } from "@kb/contracts";
import { type KbNode, StoreState, type StoreTx } from "@kb/model";
import { BrowserStore } from "./browser-store";
import { BrowserReplica, type GraphMessage, type Hold } from "./replica";

const PAGE = "page";
const ROWS = ["a", "b", "c", "d"] as const;

const node = (id: string, children: string[] = []): WireNode => ({
  id,
  text: id,
  props: {},
  children,
  createdAt: "2026-12-25T00:00:00.000Z",
  updatedAt: "2026-12-25T00:00:00.000Z",
});

/** One write of a person, over whatever outline it meets. */
type Op =
  | { readonly kind: "move"; readonly id: string; readonly under: string }
  | { readonly kind: "add"; readonly id: string; readonly under: string }
  | { readonly kind: "text"; readonly id: string; readonly text: string }
  | { readonly kind: "delete"; readonly id: string };

/** What `op` writes over `held`; null when it means nothing there, as the server refuses it. */
function txOf(held: StoreState, op: Op): StoreTx | null {
  const upserts = new Map<string, KbNode>();
  const of = (id: string) => upserts.get(id) ?? held.get(id);
  const lift = (id: string) => {
    const parent = held.parentsOf(id)[0];
    if (parent !== undefined)
      upserts.set(parent.id, { ...parent, children: parent.children.filter((c) => c !== id) });
  };
  const place = (id: string, under: string) => {
    const parent = of(under);
    if (parent !== undefined) upserts.set(under, { ...parent, children: [...parent.children, id] });
  };
  const above = (id: string | undefined): string[] =>
    id === undefined ? [] : [id, ...above(held.parentOf(id))];
  const target = held.get(op.id);
  if (op.kind === "add") {
    if (target !== undefined || !held.has(op.under)) return null;
    upserts.set(op.id, node(op.id));
    place(op.id, op.under);
    return { upserts: [...upserts.values()], deletes: [] };
  }
  if (target === undefined) return null;
  if (op.kind === "text") return { upserts: [{ ...target, text: op.text }], deletes: [] };
  lift(op.id);
  if (op.kind === "move") {
    if (!held.has(op.under) || above(op.under).includes(op.id)) return null;
    place(op.id, op.under);
    return { upserts: [...upserts.values()], deletes: [] };
  }
  const gone = [op.id];
  for (const id of gone) gone.push(...(held.get(id)?.children ?? []));
  return { upserts: [...upserts.values()], deletes: gone };
}

const row = fc.constantFrom(...ROWS);
const under = fc.constantFrom(PAGE, ...ROWS);
const op: fc.Arbitrary<Op> = fc.oneof(
  { weight: 4, arbitrary: fc.record({ kind: fc.constant("move" as const), id: row, under }) },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant("add" as const),
      id: fc.constantFrom("x", "y"),
      under,
    }),
  },
  {
    arbitrary: fc.record({ kind: fc.constant("text" as const), id: row, text: fc.string() }),
    weight: 1,
  },
  { arbitrary: fc.record({ kind: fc.constant("delete" as const), id: row }), weight: 1 },
);

/** What happens next: a write here or elsewhere, or the network getting on with it. */
type Turn =
  | { readonly here: Op }
  | { readonly elsewhere: Op }
  | { readonly net: "push" | "answer" | "frame" | "snapshot" };
const turn: fc.Arbitrary<Turn> = fc.oneof(
  fc.record({ here: op }),
  fc.record({ elsewhere: op }),
  fc.record({ net: fc.constantFrom("push", "answer", "frame", "snapshot") }),
);

/** A server and one page over it, moved a turn at a time. */
function world() {
  const seed = [node(PAGE, [...ROWS]), ...ROWS.map((id) => node(id))];
  const server = StoreState.of(seed);
  const page = new BrowserStore(seed);
  let head = 0;
  /** What the server committed, which the page has not heard. */
  const frames: GraphMessage[] = [];
  /** The page's writes the server has not, and its answers the page has not. */
  const pushes: { readonly op: Op; readonly hold: Hold }[] = [];
  const answers: (() => void)[] = [];
  const rows = () => Effect.runSync(page.loadEffect);
  const shown = () => new Map(rows().map((held) => [held.id, held]));

  const replica: BrowserReplica = new BrowserReplica(
    seed,
    0,
    {
      stands: (tx) => page.stands(tx),
      apply: (tx) => page.apply(tx),
      install: (nodes) => page.replace(nodes),
      local: (id) => shown().get(id),
      arrived: () => undefined,
    },
    () => ({
      // The history is always there, so what is asked for is what is still to come.
      since: () => undefined,
      fetchSnapshot: () => undefined,
      retryAfter: () => undefined,
    }),
  );

  /** The server takes `write`, or refuses it: the rev it stands at after. */
  const commit = (write: Op): number | null => {
    const tx = txOf(server, write);
    if (tx === null) return null;
    server.apply(tx);
    head += 1;
    frames.push({ op: "tx", rev: head, ...tx });
    return head;
  };

  const net = {
    push: () => {
      const next = pushes.shift();
      if (next === undefined) return;
      const rev = commit(next.op);
      answers.push(() => (rev === null ? replica.drop(next.hold) : replica.settle(next.hold, rev)));
    },
    answer: () => answers.shift()?.(),
    frame: () => {
      const next = frames.shift();
      if (next !== undefined) replica.receive(next);
    },
    snapshot: () => {
      replica.receive({ op: "snapshot-required", head });
      replica.receive({ op: "snapshot", snapshot: { rev: head, nodes: [...server.values()] } });
      frames.length = 0;
    },
  };

  return {
    take(next: Turn): void {
      if ("net" in next) return net[next.net]();
      if ("elsewhere" in next) return void commit(next.elsewhere);
      const tx = txOf(StoreState.of(rows()), next.here);
      if (tx === null) return;
      page.apply(tx);
      const ids = [...tx.upserts.map(({ id }) => id), ...tx.deletes];
      pushes.push({ op: next.here, hold: replica.hold(ids) });
    },
    settle(): void {
      while (pushes.length > 0) net.push();
      while (answers.length > 0) net.answer();
      while (frames.length > 0) net.frame();
    },
    shown,
    server: () => new Map([...server.values()].map((held) => [held.id, held])),
  };
}

describe("what the page shows while its writes are unconfirmed", () => {
  it("is an outline at every turn, and the server's once every write is answered", () => {
    fc.assert(
      fc.property(fc.array(turn, { maxLength: 30 }), (turns) => {
        const at = world();
        for (const next of turns) {
          at.take(next);
          expect(StoreState.of(at.shown().values()).isForest, JSON.stringify(next)).toBe(true);
        }
        at.settle();
        expect(at.shown()).toEqual(at.server());
      }),
      { numRuns: 400 },
    );
  });
});
