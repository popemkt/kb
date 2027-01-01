/**
 * Live results under an expanded query node (DESIGN-REFINE §2 W4), below
 * its builder (`QueryPanel`: the Conditions and EDN tabs and the count)
 * while that is open; the results are the node's content, and the builder
 * is tucked behind the node's view control (`query-builder/open.ts`).
 * The list view → NodeBlock refs, continuing the list. Any other view → the
 * frame's view in a slot, over the results, with query-result instance keys
 * (W7.1 / W8e).
 *
 * The results and the count are one read of one answer (`useQueryRows`):
 * the count is how many distinct result nodes the answer names, before the
 * node's limit, and a run over its budget is counted as nothing. An answer
 * whose rows name no node is its rows (`QueryValues`), counted as rows. The
 * builder can be opened on every query node, one whose EDN is empty (a
 * query being written) included; only a definition (`queryDefOf`) runs.
 */
import type { ReactNode } from "react";
import { backdropClassAt } from "@kb/appearance-kit";
import {
  frameRows,
  hasText,
  indentStyle,
  LazyPart,
  lazy,
  type NodeMap,
  projectedRowKey,
  resultNodeIds,
  useFrameView,
  useGraphRead,
  useQueryRows,
  useRowTab,
} from "@kb/ui-sdk";
import { queryDefOf, queryTextOf } from "@kb/model";
import { projectsRows, type FrameViewKey } from "@kb/views";
import { addFrameRow } from "./editing-writes";
import { useOutlineNode, useOutlineNodes } from "./outline.store";
import { FrameViewSlot } from "./frame-view-slot";
import { GhostRow } from "./ghost-row";
import { FAILED_ACTION, FailedLine, StatusLine } from "./status-line";
import { RowTree } from "./row-tree";
import { ViewToolbar } from "./view-toolbar";
import { QueryValues } from "./query-values";
import { setQueryBuilderOpen, useQueryBuilderOpen } from "./query-builder/open";
import type { QueryCount } from "./query-builder/count-chip";

/** The builder, loaded when the first is opened. */
const QueryPanel = lazy(() =>
  import("./query-builder/query-panel").then((module) => ({ default: module.QueryPanel })),
);

/** What a query node with no EDN yet answers: nothing runs. */
const EMPTY_QUERY = "The query is empty: there is nothing to run.";

interface QueryResultItem {
  nodeId: string;
  instanceKey: string;
  depth: number;
  /** The row's class from its place among the results (`backdropClassAt`). */
  className: string | undefined;
}

interface QueryResultsSectionProps {
  nodeId: string;
  depth: number;
  /** The view the query node shows its results in; null while none is provided. */
  view: FrameViewKey | null;
  frameInstanceKey?: string;
  /** On the query's own page, the name of the tree its rows are; a row's results are in the tree around it. */
  treeLabel?: string;
  /** How to render one result node. Inverted from QueryResultsSection so the
   * recursive node <-> query-results pair is not a static import cycle. */
  renderNode: (item: QueryResultItem) => ReactNode;
}

/**
 * The ghost row at the end of a query's results: it adds a node the query
 * answers, not a child of the query (DESIGN-UI.md → Adding to a frame). A
 * projected view with rows draws its own, where its rows are.
 */
function AddResult({
  queryId,
  depth,
  atRest,
}: {
  queryId: string;
  depth: number;
  atRest: boolean;
}) {
  return (
    <GhostRow
      depth={depth}
      label="Add a result"
      atRest={atRest}
      data-add-row={queryId}
      onAdd={() =>
        void addFrameRow(
          {
            frameId: queryId,
            isQuerySource: true,
            // As the list draws a result, below.
            rowKey: (id) => projectedRowKey(queryId, id),
          },
          [],
        )
      }
    />
  );
}

/**
 * Why a query has no results to show. A query that fails is the one most in
 * need of its editor, so while the builder is tucked away the error is the
 * way to it.
 */
function QueryError({
  nodeId,
  depth,
  error,
  open,
}: {
  nodeId: string;
  depth: number;
  error: string;
  open: boolean;
}) {
  const tab = useRowTab();
  return (
    <FailedLine
      depth={depth}
      message={error}
      action={
        !open && (
          <button
            type="button"
            tabIndex={tab}
            className={FAILED_ACTION}
            data-query-edit-from-error={nodeId}
            onClick={(e) => {
              e.stopPropagation();
              setQueryBuilderOpen(nodeId, true);
            }}
          >
            Edit query
          </button>
        )
      }
    />
  );
}

/**
 * The rows of an answer whose rows name no node: values, to read as they
 * are. An answer that names a node which is not a result (the query itself)
 * is not one.
 */
function valuesOf(rows: unknown[][] | null, nodes: NodeMap): unknown[][] | null {
  if (rows === null || rows.length === 0) return null;
  return resultNodeIds(rows, nodes, { limit: 1 }).length === 0 ? rows : null;
}

/** How much the answer holds: its rows when they are values, else the nodes they name. */
function countOf(
  values: unknown[][] | null,
  ids: readonly string[] | null,
  overBudget: boolean,
  error: string | null,
): QueryCount {
  if (values !== null) return { t: "rows", n: values.length };
  if (ids !== null) return { t: "nodes", n: ids.length };
  if (overBudget) return { t: "over-budget" };
  return { t: hasText(error) ? "failed" : "pending" };
}

/** The rows in a tree named `label`, or as they are where a tree is around them already. */
function InTree({
  label,
  empty,
  children,
}: {
  readonly label: string | undefined;
  readonly empty: boolean;
  readonly children: ReactNode;
}) {
  if (label === undefined) return children;
  return (
    <RowTree label={label} empty={empty}>
      {children}
    </RowTree>
  );
}

/** The results as a list, laid out as every frame view lays its rows: by what the view says. */
function QueryList({
  nodeId,
  ids,
  depth,
  treeLabel,
  renderNode,
}: Pick<QueryResultsSectionProps, "nodeId" | "depth" | "treeLabel" | "renderNode"> & {
  readonly ids: readonly string[];
}) {
  const nodes = useOutlineNodes();
  const { schema } = useGraphRead();
  const view = useFrameView(useOutlineNode(nodeId));
  const listed =
    view === null
      ? ids
      : frameRows({ frameId: nodeId, nodes, schema, view, rowIds: ids }).rendered.map((r) => r.id);
  return (
    <InTree label={treeLabel} empty={listed.length === 0}>
      {listed.length === 0 ? (
        <StatusLine depth={depth} className="text-faint-foreground">
          No results
        </StatusLine>
      ) : (
        listed.map((id, at) =>
          renderNode({
            nodeId: id,
            instanceKey: projectedRowKey(nodeId, id),
            depth,
            className: backdropClassAt(at),
          }),
        )
      )}
      <AddResult queryId={nodeId} depth={depth} atRest={listed.length === 0} />
    </InTree>
  );
}

export function QueryResultsSection({
  nodeId,
  depth,
  view,
  frameInstanceKey,
  treeLabel,
  renderNode,
}: QueryResultsSectionProps) {
  const node = useOutlineNode(nodeId);
  const nodes = useOutlineNodes();
  const read = useGraphRead();
  // The builder is the node's query field's, whatever it holds; only a
  // definition runs, so a query emptied keeps the editor that writes it.
  const text = queryTextOf(node);
  const def = queryDefOf(node);
  const answer = useQueryRows(def?.edn ?? null);
  const open = useQueryBuilderOpen(nodeId, text);

  if (text === null) return null;

  const { rows, overBudget } = answer;
  const error = def === null ? EMPTY_QUERY : answer.error;

  const all = rows === null ? null : resultNodeIds(rows, nodes, { excludeId: nodeId });
  const ids = all === null ? [] : all.slice(0, def?.limit ?? undefined);
  const values = valuesOf(rows, nodes);
  const count = countOf(values, all, overBudget, error);

  const indent = indentStyle(depth + 1);
  // What is asked for, then how it is shown, over the results.
  const panel = (
    <>
      {open && (
        <LazyPart onAway={() => setQueryBuilderOpen(nodeId, false)}>
          <QueryPanel nodeId={nodeId} edn={text} count={count} depth={depth} read={read} />
        </LazyPart>
      )}
      <ViewToolbar frameId={nodeId} rowIds={ids} depth={depth + 1} />
    </>
  );

  if (hasText(error)) {
    return (
      <div className="query-results" data-query-results-for={nodeId}>
        {panel}
        <QueryError nodeId={nodeId} depth={depth + 1} error={error} open={open} />
      </div>
    );
  }

  if (rows === null) {
    return (
      <div className="query-results" data-query-results-for={nodeId} aria-busy="true">
        {panel}
        <StatusLine depth={depth + 1} className="text-faint-foreground" aria-live="polite">
          Loading results…
        </StatusLine>
      </div>
    );
  }

  if (values !== null && def !== null) {
    return (
      <div className="query-results" data-query-results-for={nodeId}>
        {panel}
        <QueryValues
          edn={def.edn}
          rows={values.slice(0, def.limit ?? undefined)}
          depth={depth + 1}
        />
      </div>
    );
  }

  if (projectsRows(view)) {
    return (
      <div className="query-results" data-query-results-for={nodeId}>
        {panel}
        {ids.length === 0 ? (
          <>
            <StatusLine depth={depth + 1} className="text-faint-foreground">
              No results yet
            </StatusLine>
            <AddResult queryId={nodeId} depth={depth + 1} atRest />
          </>
        ) : (
          <div style={indent}>
            <FrameViewSlot
              frameId={nodeId}
              instanceKey={frameInstanceKey}
              rowIds={ids}
              isQuerySource
              depth={depth + 1}
            />
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="query-results" data-query-results-for={nodeId}>
      {panel}
      <QueryList
        nodeId={nodeId}
        ids={ids}
        depth={depth + 1}
        treeLabel={treeLabel}
        renderNode={renderNode}
      />
    </div>
  );
}
