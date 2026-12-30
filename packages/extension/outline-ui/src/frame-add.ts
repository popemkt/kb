/**
 * What a row made where a view asks something of its rows is (DESIGN-UI.md →
 * Adding to a frame): the values, tags and place that make it one of the
 * rows the view shows, or why no row can be. It is decided before anything
 * is written, by code the page has already, so it is decided while kb is away.
 */
import { Effect } from "effect";
import {
  clockSampler,
  fieldTypeOf,
  IndexedNodes,
  nowIso,
  type KbNode,
  planNodeAdd,
  queryDefOf,
  queryTextOf,
  type StoredGraph,
} from "@kb/model";
import {
  conditionGraph,
  derivedWith,
  readMatch,
  requirementsOf,
  unheld,
  type NarrowingCondition,
} from "@kb/query";
import {
  browserHost,
  refNameIn,
  schemaOf,
  toast,
  type FrameSubject,
  type HeldFromStart,
  type MatchingAdd,
  resultNodeIds,
  type RowCondition,
  WORKSPACE_ROOT_ID,
} from "@kb/ui-sdk";
import { outlineNodes } from "./outline.store";
import { operandKindOf } from "./query-builder/model";
import { conditionWords } from "./query-builder/words";

/** Where a row is asked for: the frame, and what the view asks of its rows there. */
export interface AskedRow {
  readonly frame: Pick<FrameSubject, "frameId" | "isQuerySource">;
  readonly where: readonly RowCondition[];
}

/** Why no row can be made there that the frame would show. */
type Refusal =
  /** The query's conditions cannot be read. */
  | { readonly kind: "unread" }
  /** What a new row would not hold of what is asked. */
  | { readonly kind: "unheld"; readonly conditions: readonly NarrowingCondition[] }
  /** The query shows its first results only, and has as many. */
  | { readonly kind: "full"; readonly limit: number };

/** The id a row is tried under, which no node has: only ever read, never written. */
const TRIED = "new row";

/** A row to make: its text, and the parent it goes under (undefined: `node.add`'s to choose). */
interface NewRow {
  readonly text: string;
  readonly parent: string | undefined;
}

/**
 * The `conditions` that `row`, holding `required`, would not hold (`unheld`):
 * it is tried in the page's `graph` as `node.add` would make it.
 */
function missingOf(
  conditions: readonly RowCondition[],
  { tags, props }: HeldFromStart,
  row: NewRow,
  graph: StoredGraph,
): readonly NarrowingCondition[] {
  const nodes = IndexedNodes.over(graph);
  const { node } = planNodeAdd(
    nodes,
    { ...row, tags, props },
    TRIED,
    nowIso(),
    browserHost().rules,
  );
  const clock = Effect.runSync(clockSampler)();
  return unheld(conditions, node, conditionGraph(nodes, derivedWith({}), clock));
}

/** What a row holds from the start where nothing is asked of it. */
const NOTHING_HELD: HeldFromStart = { tags: [], props: [] };

/**
 * What a row with `text` made under `parentId` holds from the start, to be
 * one the view there shows: what its `conditions` ask (`requirementsOf`).
 * Null, with a toast that says why, when it would not hold them all.
 */
export function heldUnder(
  parentId: string,
  conditions: readonly RowCondition[],
  text: string,
): HeldFromStart | null {
  const { index } = browserHost().graph.state();
  if (conditions.length === 0 || index === null) return NOTHING_HELD;
  const { tags, props } = requirementsOf(conditions, (id) => index.stored.get(id));
  const parent = parentId === WORKSPACE_ROOT_ID ? undefined : parentId;
  const missing = missingOf(conditions, { tags, props }, { text, parent }, index.stored);
  if (missing.length === 0) return { tags, props };
  tellNotAdded({ kind: "unheld", conditions: missing });
  return null;
}

/** How many results `query` shows, when it shows its first ones only and has that many. */
async function fullAt(query: KbNode | undefined): Promise<number | null> {
  const def = queryDefOf(query);
  const { queries } = browserHost().graph.state();
  if (query === undefined || def === null || def.limit === null || queries === null) return null;
  const { edn, limit } = def;
  const shown = await queries.settle((run) =>
    resultNodeIds(run(edn), outlineNodes(), { limit, excludeId: query.id }),
  );
  return shown.length < limit ? null : limit;
}

/**
 * The row `asked` for, empty: what the frame's query asks of its rows and
 * what the view asks there, together, are what it carries
 * (`requirementsOf`), and it is one only when it then holds them all
 * (`missingOf`) and the query has room for it (`fullAt`). Null when it is
 * not, which a toast says, and while the page has no graph.
 */
export async function planFrameRow({ frame, where }: AskedRow): Promise<MatchingAdd | null> {
  const { index } = browserHost().graph.state();
  if (index === null) return null;
  const { stored } = index;
  const queryNode = frame.isQuerySource ? index.getNode(frame.frameId) : undefined;
  const query = frame.isQuerySource ? readMatch(queryTextOf(queryNode) ?? "") : null;
  if (query !== null && !query.lifted) return tellNotAdded({ kind: "unread" });
  const conditions: RowCondition[] = [...(query?.conditions ?? []), ...where];
  const required = requirementsOf(conditions, (id) => stored.get(id));
  const parent = required.parent ?? (query === null ? frame.frameId : undefined);
  const { tags, props } = required;
  const missing = missingOf(conditions, { tags, props }, { text: "", parent }, stored);
  if (missing.length > 0) return tellNotAdded({ kind: "unheld", conditions: missing });
  const limit = await fullAt(queryNode);
  if (limit !== null) return tellNotAdded({ kind: "full", limit });
  return { tags, props, ...(parent === undefined ? {} : { parent }) };
}

/** Say why no row was added. */
function tellNotAdded(refused: Refusal): null {
  toast(whyNotAdded(refused));
  return null;
}

/** Why no row was added, a condition in the words of the query builder. */
function whyNotAdded(refused: Refusal): string {
  if (refused.kind === "unread")
    return "Not added: kb can't tell from how this query is written what a new row must hold";
  if (refused.kind === "full") {
    const { limit } = refused;
    const shown = limit === 1 ? "first result" : `first ${limit} results`;
    return `Not added: this query shows only its ${shown}, and a new row may not be among them`;
  }
  const schema = schemaOf(browserHost().graph.state());
  const words = refused.conditions.map((condition) =>
    conditionWords(condition, {
      nameOf: (id) => refNameIn(schema, id),
      kindOf: (field) =>
        operandKindOf(fieldTypeOf(schema.get(field)?.props, (id) => schema.get(id))),
    }),
  );
  return `Not added: a new row can't be made to match “${words.join(" and ")}”, which this view asks for`;
}
