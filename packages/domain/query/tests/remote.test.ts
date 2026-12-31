/**
 * One contract, every port: a `RemoteIndex` answers what a `GraphIndex`
 * driven by the same mutations answers, whether its engine runs in this
 * thread or in a worker, and a run that overruns its budget answers
 * `over-budget`, never rows. Over a worker the run is also stopped, and the
 * engine started again over the node set the host holds.
 */
import { afterEach, describe, expect, test } from "bun:test";
import fc from "fast-check";
import { SYSTEM_IDS, type KbNode, type StoreTx } from "@kb/model";
import {
  GraphIndex,
  liveNodes,
  derivedWith,
  type EnginePort,
  type FromEngine,
  inThreadPort,
  type QueryAnswer,
  RemoteIndex,
  type Timers,
} from "@kb/query";

const timers: Timers = {
  set: (run, ms) => {
    const handle = setTimeout(run, ms);
    return () => clearTimeout(handle);
  },
};

const PORTS: Record<string, () => EnginePort> = {
  "in thread": () => inThreadPort({ carriers: [] }, () => performance.now(), queueMicrotask),
  worker: () => {
    const worker = new Worker(new URL("./fixtures/engine-worker.ts", import.meta.url).href);
    return {
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a Worker's postMessage takes no origin
      send: (message) => worker.postMessage(message),
      listen: (hear, failed) => {
        worker.addEventListener("message", (event: MessageEvent<FromEngine>) => hear(event.data));
        worker.addEventListener("error", failed);
      },
      terminate: () => worker.terminate(),
    };
  },
};

const open: RemoteIndex[] = [];
afterEach(() => {
  for (const index of open.splice(0)) index.close();
});

function node(id: string, children: string[] = []): KbNode {
  return {
    id,
    text: id,
    props: {},
    children,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

const IDS = "[:find ?id :where [?n :node/id ?id]]";
const OWNERS = "[:find ?id ?o :where [?n :node/owner ?f] [?n :node/id ?id] [?f :node/id ?o]]";
const CHILDREN = "[:find ?p ?c :where [?n :node/child ?k] [?n :node/id ?p] [?k :node/id ?c]]";

function sorted(answer: QueryAnswer): string[] {
  if (answer.kind !== "rows") return [answer.kind];
  return answer.rows.map((row) => row.join(" ")).toSorted();
}

const txArb: fc.Arbitrary<StoreTx> = fc
  .record({
    upserts: fc.uniqueArray(
      fc.record({
        id: fc.constantFrom("a", "b", "c", "d"),
        children: fc.uniqueArray(fc.constantFrom("a", "b", "c", "d"), { maxLength: 2 }),
      }),
      { selector: (n) => n.id, maxLength: 3 },
    ),
    deletes: fc.uniqueArray(fc.constantFrom("a", "b", "c", "d"), { maxLength: 2 }),
  })
  .map(({ upserts, deletes }) => ({
    upserts: upserts.map((n) =>
      node(
        n.id,
        n.children.filter((c) => c !== n.id),
      ),
    ),
    deletes: deletes.filter((id) => !upserts.some((n) => n.id === id)),
  }));

type Op =
  | { readonly kind: "tx"; readonly tx: StoreTx }
  | { readonly kind: "virtual"; readonly nodes: KbNode[] }
  | { readonly kind: "restart" };

const opArb: fc.Arbitrary<Op> = fc.oneof(
  txArb.map((tx): Op => ({ kind: "tx", tx })),
  fc
    .uniqueArray(fc.constantFrom("a", "b", "v", "w"), { maxLength: 3 })
    .map((ids): Op => ({ kind: "virtual", nodes: ids.map((id) => node(id)) })),
  fc.constant<Op>({ kind: "restart" }),
);

for (const [name, spawn] of Object.entries(PORTS)) {
  describe(`RemoteIndex over a port ${name}`, () => {
    test("shown queries, totals and search omit the contents of each declared root and follow moves", async () => {
      const trash = SYSTEM_IDS.trash;
      const nodes = [
        node("archive", ["folder"]),
        node("folder", ["row-hidden"]),
        node("row-hidden"),
        node(trash, ["row-deleted"]),
        node("row-deleted"),
        node("row-visible"),
      ];
      const remote = new RemoteIndex(nodes, { unlisted: ["archive"] }, spawn, timers);
      open.push(remote);
      const query = (edn: string, shown = true) =>
        remote.transport.run({ edn, shown, budgetMs: 10_000 }).then(sorted);
      const total = "[:find (count ?n) :where [?n :node/id ?id]]";
      expect(await query(total)).toEqual(["3"]);
      expect(await query(total, false)).toEqual(["6"]);
      expect(await query(IDS)).toEqual(["archive", "row-visible", trash].toSorted());
      expect(await query(IDS, false)).toContain("row-hidden");
      expect(remote.search("row").map((n) => n.id)).toEqual(["row-visible"]);
      expect(
        remote
          .search("row", 10, true)
          .map((n) => n.id)
          .toSorted(),
      ).toEqual(["row-deleted", "row-visible"]);
      expect(
        liveNodes(remote)
          .map((n) => n.id)
          .toSorted(),
      ).toEqual(["archive", "row-visible", trash].toSorted());
      remote.applyTx({ upserts: [node("folder")], deletes: [] });
      expect(await query(total)).toEqual(["4"]);
      expect(await query(IDS)).toContain("row-hidden");
      expect(
        remote
          .search("row")
          .map((n) => n.id)
          .toSorted(),
      ).toEqual(["row-hidden", "row-visible"]);
    });

    test("answers as an in-process index driven by the same transactions", async () => {
      await fc.assert(
        fc.asyncProperty(fc.array(txArb, { maxLength: 5 }), async (txs) => {
          const remote = new RemoteIndex([], {}, spawn, timers);
          open.push(remote);
          const local = new GraphIndex([], { derived: derivedWith({}) });
          for (const tx of txs) {
            remote.applyTx(tx);
            local.applyTx(tx);
          }
          const answer = await remote.transport.run({ edn: CHILDREN, budgetMs: 10_000 });
          expect(sorted(answer)).toEqual(
            local
              .runDatalog(CHILDREN)
              .map((row) => row.join(" "))
              .toSorted(),
          );
          expect(answer.generation).toBe(remote.generation);
        }),
        { numRuns: name === "worker" ? 10 : 50 },
      );
    });

    test("a seeded node's owner is what the host says, for one that arrives later too", async () => {
      const owners = new Map([
        ["a", "family"],
        ["b", "family"],
      ]);
      const remote = new RemoteIndex(
        [node("family"), node("a"), node("c")],
        { owners },
        spawn,
        timers,
      );
      open.push(remote);
      const ask = async () => sorted(await remote.transport.run({ edn: OWNERS, budgetMs: 10_000 }));
      expect(await ask()).toEqual(["a family"]);
      expect(remote.related("a", ":node/owner")).toEqual(["family"]);
      remote.applyTx({ upserts: [node("b")], deletes: [] });
      expect(await ask()).toEqual(["a family", "b family"]);
    });

    test("a refused query is an error answer naming what the engine threw", async () => {
      const remote = new RemoteIndex([node("a")], {}, spawn, timers);
      open.push(remote);
      const answer = await remote.transport.run({
        edn: "[:find ?x :where [?y :node/id ?z]]",
        budgetMs: 10_000,
      });
      expect(answer.kind === "error" ? answer.name : answer.kind).toBe("DatalogError");
    });

    test("a run that overruns its budget answers over-budget, and the engine answers after", async () => {
      // A chain long enough that walking it all takes longer than no time at all.
      const chain = Array.from({ length: 40 }, (_, i) =>
        node(`n${i}`, i < 39 ? [`n${i + 1}`] : []),
      );
      const remote = new RemoteIndex(chain, {}, spawn, timers);
      open.push(remote);
      const slow = await remote.transport.run({
        edn: "[:find ?a ?b :where [?x :node/id ?a] (reach ?x :node/child ?y) [?y :node/id ?b]]",
        budgetMs: 0,
      });
      expect(slow.kind).toBe("over-budget");
      const after = await remote.transport.run({ edn: IDS, budgetMs: 10_000 });
      expect(sorted(after)).toHaveLength(40);
    });

    test("an engine started again sees what the table does, virtual nodes included", async () => {
      await fc.assert(
        fc.asyncProperty(fc.array(opArb, { maxLength: 8 }), async (ops) => {
          // The port's failure hook, so a test can start the engine again at will.
          const fail: Array<() => void> = [];
          const failing = (): EnginePort => {
            const port = spawn();
            return {
              ...port,
              listen: (hear, failed) => {
                fail.push(failed);
                port.listen(hear, failed);
              },
            };
          };
          const remote = new RemoteIndex([], {}, failing, timers);
          open.push(remote);
          const local = new GraphIndex([], { derived: derivedWith({}) });
          for (const op of ops) {
            if (op.kind === "tx") {
              remote.applyTx(op.tx);
              local.applyTx(op.tx);
            } else if (op.kind === "virtual") {
              remote.withVirtual(op.nodes);
              local.withVirtual(op.nodes);
            } else fail.at(-1)?.();
          }
          const answer = await remote.transport.run({ edn: IDS, budgetMs: 10_000 });
          const expected = local
            .runDatalog(IDS)
            .map((row) => row.join(" "))
            .toSorted();
          expect(sorted(answer)).toEqual(expected);
          expect([...remote.allNodes()].map((n) => n.id).toSorted()).toEqual(expected);
        }),
        { numRuns: name === "worker" ? 10 : 60 },
      );
    });

    test("a virtual node a stored one took, then lost, stays gone after a restart", async () => {
      const fail: Array<() => void> = [];
      const remote = new RemoteIndex(
        [],
        {},
        () => {
          const port = spawn();
          return {
            ...port,
            listen: (hear, failed) => {
              fail.push(failed);
              port.listen(hear, failed);
            },
          };
        },
        timers,
      );
      open.push(remote);
      remote.withVirtual([node("v")]);
      remote.applyTx({ upserts: [node("v")], deletes: [] });
      remote.applyTx({ upserts: [], deletes: ["v"] });
      fail.at(-1)?.();
      expect(remote.getNode("v")).toBeUndefined();
      expect(sorted(await remote.transport.run({ edn: IDS, budgetMs: 10_000 }))).toEqual([]);
    });

    test("a closed index answers every later run that it stopped, at once", async () => {
      const remote = new RemoteIndex([node("a")], {}, spawn, timers);
      remote.close();
      const answer = await remote.transport.run({ edn: IDS, budgetMs: 10_000 });
      expect(answer.kind === "error" ? answer.name : answer.kind).toBe("QueryEngineStopped");
      remote.applyTx({ upserts: [node("b")], deletes: [] });
      expect(remote.getNode("b")).toBeDefined();
    });
  });
}

test("over a worker an overrun is stopped, and the engine is started again", async () => {
  const chain = Array.from({ length: 220 }, (_, i) => node(`n${i}`, i < 219 ? [`n${i + 1}`] : []));
  // The run's clock runs out the moment the engine says the run began: a
  // microtask, so it fires before the engine's answer, a later message, can
  // arrive, however loaded the machine. The engine is stopped mid-walk.
  const clocks: number[] = [];
  const outAtOnce: Timers = {
    set: (run, ms) => {
      clocks.push(ms);
      queueMicrotask(run);
      return () => undefined;
    },
  };
  const remote = new RemoteIndex(
    chain,
    {},
    PORTS.worker ??
      (() => {
        throw new Error("no worker port");
      }),
    outAtOnce,
  );
  open.push(remote);
  const slow = await remote.transport.run({
    edn: "[:find ?a ?b :where [?x :node/id ?a] (reach ?x :node/child ?y) [?y :node/id ?b]]",
    budgetMs: 50,
  });
  expect(slow.kind).toBe("over-budget");
  // The host set the run's clock to its budget, and it was the host that
  // stopped the run: an engine that finished and judged itself over budget
  // answers the same kind but starts nothing again.
  expect(clocks).toEqual([50]);
  expect(remote.restarts).toBe(1);
});
