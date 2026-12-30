/**
 * The server a page's test talks to, in memory: the actions the server runs,
 * over a store of its own. What this page sends reaches it through `run`, as
 * another writer's calls do, so a test of two writers has the two graphs they
 * have, and the server's own answers and refusals.
 */
import { Effect, Layer } from "effect";
import { BUNDLED_RULES, BUNDLED_TEXT_FORMATS, bundledDerived } from "@kb/bundled";
import {
  type ActionRequest,
  CaptureTarget,
  type KbContext,
  kbCtxLayer,
  kbStoreLayer,
  onWire,
  PAGE_WIRE,
  topLevelPlan,
  ViewCatalog,
} from "@kb/contracts";
import type { KbNode, StoreTx } from "@kb/model";
import { invokeReceiptWith, isomorphicActionsFor, noteStoreSynced } from "@kb/operations";
import { GraphIndex, type NodeIndex, QueryEngineService, QueryError } from "@kb/query"; // GAP [[01M1RXNP3EMV1ES85BVE9CXMYE]]
import { StoreTxLog } from "@kb/tx-log";
import type { ActionResponse } from "@/api/action";
import { livePageCatalog } from "@/lib/view-catalog";
import { BrowserStore } from "@/session/browser-store";
import { browserReplica } from "@/session/runtime";

const actions = new Map(
  isomorphicActionsFor(BUNDLED_TEXT_FORMATS).map((action) => [action.def.id, action]),
);

export function otherKb(nodes: readonly KbNode[], from = 1) {
  const store = new BrowserStore(nodes);
  const index = new GraphIndex(nodes, { derived: bundledDerived() });
  const ctx: KbContext<NodeIndex> = {
    root: "other",
    store,
    index,
    get rules() {
      return BUNDLED_RULES;
    },
    log: new StoreTxLog(store.txTail),
    get nodes(): KbNode[] {
      return index.storedNodes();
    },
  };
  noteStoreSynced(ctx, Effect.runSync(store.fingerprint));
  const layer = Layer.mergeAll(
    kbCtxLayer(ctx),
    Layer.succeed(QueryEngineService, {
      runDatalog: () => Effect.fail(new QueryError({ cause: new Error("asks no query") })),
    }),
    Layer.succeed(ViewCatalog, livePageCatalog),
    Layer.succeed(CaptureTarget, topLevelPlan),
  );
  const frames: { readonly op: "tx"; readonly rev: number; readonly tx: StoreTx }[] = [];
  let told = 0;
  const run = async (call: ActionRequest): Promise<ActionResponse> => {
    const recording = store.scoped(({ tx }) =>
      frames.push({ op: "tx", rev: from + frames.length + 1, tx }),
    );
    const receipt = await Effect.runPromise(
      invokeReceiptWith(actions, ctx, onWire(PAGE_WIRE, call)).pipe(
        Effect.provide(kbStoreLayer(recording)),
        Effect.provide(layer),
      ),
    );
    return receipt.status === "failed" ? receipt : { ...receipt, rev: from + frames.length };
  };
  return {
    run,
    /** Make one write as another writer does, and expect it to land. */
    write: async (id: string, input: Record<string, unknown>): Promise<void> => {
      const receipt = await run({ id, input });
      if (receipt.status === "failed") throw new Error(receipt.message);
    },
    /** The page's socket is up: it is sent what it was not told yet. */
    tell: (): void => {
      for (const { op, rev, tx } of frames.slice(told))
        browserReplica()?.receive({ op, rev, ...tx });
      told = frames.length;
    },
    text: (id: string): string | undefined => index.getNode(id)?.text,
    children: (id: string): readonly string[] => index.getNode(id)?.children ?? [],
    values: (id: string, field: string) => index.getNode(id)?.props[field],
  };
}
