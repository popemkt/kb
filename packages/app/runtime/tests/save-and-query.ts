/** Entry measured by the harness. Save, reopen from disk, then ask the index directly. */
import { Effect } from "effect";
import { GraphIndex } from "@kb/query";
import { JsonlStore } from "@kb/store-jsonl";
import { StoreTxLog } from "@kb/tx-log";
import { KbStore, type KbContext, type GraphRules } from "@kb/contracts";
import { noteStoreSynced, persistEffect } from "@kb/operations";
import type { StoreTx } from "@kb/model";

const open = Effect.fn("probe.open")(function* (root: string, rules: GraphRules) {
  const store = new JsonlStore(root);
  const fingerprint = yield* store.fingerprint;
  const index = new GraphIndex([...(yield* store.loadEffect)], { derived: [] });
  const ctx: KbContext = {
    root,
    rules,
    store,
    index,
    log: new StoreTxLog(store.txTail),
    get nodes() {
      return index.storedNodes();
    },
  };
  noteStoreSynced(ctx, fingerprint);
  return ctx;
});

export const saveAndQuery = Effect.fn("probe.saveAndQuery")(function* (
  root: string,
  rules: GraphRules,
  tx: StoreTx,
  query: string,
) {
  const ctx = yield* open(root, rules);
  yield* persistEffect(ctx, tx).pipe(Effect.provideService(KbStore, ctx.store));
  return (yield* open(root, rules)).index.runDatalog(query);
});
