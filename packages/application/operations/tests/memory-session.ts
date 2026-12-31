import { GraphIndex } from "@kb/query";
import { rankTx, StoreState, type KbNode } from "@kb/model";
import { BUNDLED_RULES } from "@kb/bundled";
import type { KbContext } from "@kb/contracts";
import { Effect } from "effect";
import { noteStoreSynced } from "../src/index.ts";

export function makeMemorySession(initial: readonly KbNode[], rules = BUNDLED_RULES): KbContext {
  const nodes = new Map(initial.map((n) => [n.id, n]));
  let rev = 1;
  const txTail: KbContext["store"]["txTail"] = {
    head: () => rev,
    isCurrent: () => true,
    entries: () => [],
    committedSince: () => null,
    holdsCall: () => false,
    since: () => [],
    append: () => Effect.die("unused"),
  };
  const store: KbContext["store"] = {
    path: "memory",
    closeEffect: Effect.void,
    changes: null as never,
    loadEffect: Effect.sync(() => [...nodes.values()]),
    fingerprint: Effect.sync(() => String(rev)),
    txTail,
    commitEffect: (tx, _record, _expected, validate) =>
      Effect.suspend(() => {
        const stored = StoreState.of([...nodes.values()]);
        const applied = rankTx(stored, tx);
        const refused = validate?.(applied, stored) ?? null;
        if (refused !== null) return Effect.fail(refused);
        const base = String(rev);
        for (const id of applied.deletes) nodes.delete(id);
        for (const node of applied.upserts) nodes.set(node.id, node);
        rev += 1;
        return Effect.succeed({
          base,
          fingerprint: String(rev),
          tx: applied,
          record: null,
          writes: [],
        });
      }),
  };
  const index = new GraphIndex([...initial], { derived: [] });
  const ctx: KbContext = {
    root: "/tmp/memory-lock-gate",
    rules,
    store,
    index,
    log: {
      refresh: () => {},
      head: () => 0,
      entries: () => [],
      subscribe: () => () => {},
    } as never,
    get nodes() {
      return index.storedNodes();
    },
  };
  noteStoreSynced(ctx, String(rev));
  return ctx;
}
