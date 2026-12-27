/**
 * A root's saved query files (`.kb/queries/*.edn`) as nodes of the graph a
 * session reads, and never of its store (DESIGN.md → Query layer).
 */
import { Effect } from "effect";
import { SavedQueries, type KbContext, type SavedQuery } from "@kb/contracts";
import { SYSTEM_IDS, type DomainError, type KbNode } from "@kb/model";

/** Stable timestamp keeps virtual nodes out of the content-hash noise. */
const SAVED_QUERY_ISO = "1970-01-01T00:00:00.000Z";

/** Each saved query as a query node, `sys.query.<name>`, under one `sys.queries` root; none for no query. */
export function savedQueryNodes(saved: readonly SavedQuery[]): KbNode[] {
  if (saved.length === 0) return [];
  const mk = (id: string, text: string, props: KbNode["props"]): KbNode => ({
    id,
    text,
    props,
    children: [],
    createdAt: SAVED_QUERY_ISO,
    updatedAt: SAVED_QUERY_ISO,
  });
  const queries = saved.map((q) =>
    mk(`sys.query.${q.name}`, q.name, {
      [SYSTEM_IDS.queryField]: [{ t: "str", v: q.edn.trim() }],
    }),
  );
  const root = mk(SYSTEM_IDS.queriesRoot, "Saved queries", {});
  root.children = queries.map((q) => q.id);
  return [root, ...queries];
}

/** Read the saved query files as they stand into the graph `ctx` answers over, beside its store's nodes. */
// GAP [[01MATZCH56CJG7BFFSXRVY3AAA]]
export const holdSavedQueries = Effect.fn("kb.holdSavedQueries")(function* (
  ctx: KbContext,
): Effect.fn.Return<void, DomainError, SavedQueries> {
  const files = yield* SavedQueries;
  ctx.index.withVirtual(savedQueryNodes(yield* files.list));
});
