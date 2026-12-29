/**
 * What a frame's view toolbar offers, as data: the fields its rows may be
 * filtered, grouped and shown by, the values those hold, its current
 * columns, and the page sizes. Each answer is a function of the graph.
 */
import { declaresOptionSet, pinnedFirst, SYSTEM_IDS } from "@kb/model";
import {
  browserHost,
  frameConfigOf,
  isFieldHidden,
  isReadOffGraph,
  isSysPrefixed,
  providedFrameViews,
  refNameIn,
  resolveTableColumns,
  rowsOfKind,
  type NodeMap,
  type OutlineNode,
  type PickerCandidate,
  type SchemaIndex,
  type TableColumnSpec,
} from "@kb/ui-sdk";
import type { ViewConfig } from "@kb/views";

/** The picker choice that leaves a setting without a field. Never a node id. */
export const NO_FIELD = "\u0000none";

export const groupFieldSetting = {
  choices: (fields: readonly PickerCandidate[]): PickerCandidate[] => [
    { id: NO_FIELD, label: "None" },
    ...fields,
  ],
  write: (frameId: string, fieldId: string): Promise<void> =>
    browserHost().writes.setFrameSetting(
      frameId,
      "groupFieldId",
      fieldId === NO_FIELD ? null : fieldId,
    ),
};

/** The frame's rows: `rowIds`, a query's results, or its children, as `nodes` holds them. */
function frameRowNodes(
  frame: OutlineNode,
  nodes: NodeMap,
  rowIds: readonly string[] = frame.children,
): OutlineNode[] {
  return rowIds.map((id) => nodes.get(id)).filter((n): n is OutlineNode => n !== undefined);
}

/**
 * The columns a frame's rows are shown with now: those its view node names,
 * or, naming none, those the rows' tags template (`resolveTableColumns`).
 */
export function frameColumns(
  frameId: string,
  nodes: NodeMap,
  schema: SchemaIndex,
  config: Pick<ViewConfig, "display">,
  rowIds?: readonly string[],
): TableColumnSpec[] {
  const frame = nodes.get(frameId);
  if (!frame) return [];
  return resolveTableColumns(config, frameRowNodes(frame, nodes, rowIds), schema);
}

/** The fields a frame is shown with while its view node names none: what a frame with no view node of its own shows. */
export function defaultDisplay(frameId: string, schema: SchemaIndex): readonly string[] {
  const views = providedFrameViews().map(({ key }) => key);
  return frameConfigOf({ id: frameId, props: {} }, schema, views).display;
}

/**
 * The fields a frame's rows may be shown by, one list
 * for every setting, in the order a person reaches for them: pinned ones first (`pinnedFirst`), then those its
 * default view names ({@link defaultDisplay}), then those the
 * rows' tags template, then every other field a person made. A field its node hides is offered by none,
 * as it has no row on the page (`isFieldHidden`); a system field is offered
 * only where the default view names it or a row's tag templates it, as the query builder offers fields.
 */
export function frameFieldCandidates(
  frameId: string,
  nodes: NodeMap,
  schema: SchemaIndex,
  rowIds?: readonly string[],
): PickerCandidate[] {
  const frame = nodes.get(frameId);
  if (!frame) return [];
  const rows = frameRowNodes(frame, nodes, rowIds);
  const seen = new Set<string>();
  const nearest = [defaultDisplay(frameId, schema), []]
    .flatMap((display) => resolveTableColumns({ display: [...display] }, rows, schema))
    .flatMap(({ fieldId: id, label }) => {
      if (seen.has(id)) return [];
      seen.add(id);
      return [{ id, label }];
    });
  const others: PickerCandidate[] = [];
  for (const { id } of rowsOfKind(schema, SYSTEM_IDS.field)) {
    if (seen.has(id) || isSysPrefixed(id) || isFieldHidden(id, schema)) continue;
    others.push({ id, label: refNameIn(schema, id) });
  }
  return pinnedFirst(
    [...nearest, ...others.toSorted((a, b) => a.label.localeCompare(b.label))],
    (candidate) => candidate.id,
    (id) => schema.get(id),
  );
}

/**
 * Of those, the fields the rows may be sorted, grouped, dated or filtered by:
 * the ones a row can hold a value of, so none that is read off the graph.
 */
export function heldFieldCandidates(
  ...frame: Parameters<typeof frameFieldCandidates>
): PickerCandidate[] {
  return frameFieldCandidates(...frame).filter(({ id }) => !isReadOffGraph(id));
}

/**
 * What a filter on `fieldId` picks from: the options the field declares, then
 * any other value the frame's rows hold in it, each once and named as it
 * reads. A node is kept by its id, so its name may change under the filter.
 */
export function frameFieldValues(
  fieldId: string,
  nodes: NodeMap,
  schema: SchemaIndex,
  {
    frameId,
    rowIds,
  }: { readonly frameId: string; readonly rowIds?: readonly string[] | undefined },
): PickerCandidate[] {
  const frame = nodes.get(frameId);
  const field = schema.get(fieldId);
  if (!frame) return [];
  const nameOf = (id: string) => refNameIn(schema, id);
  const options = declaresOptionSet(field) ? (field?.children ?? []) : [];
  const values = new Map(options.map((id) => [id, nameOf(id)]));
  const held = frameRowNodes(frame, nodes, rowIds)
    .flatMap((row) => row.props[fieldId] ?? [])
    .map(
      (value) => [String(value.v), value.t === "ref" ? nameOf(value.v) : String(value.v)] as const,
    )
    .toSorted(([, a], [, b]) => a.localeCompare(b));
  for (const [id, label] of held) if (!values.has(id)) values.set(id, label);
  return [...values].map(([id, label]) => ({ id, label }));
}

/** The page sizes offered, with the one a view node holds when it is none of them. */
export function pageSizeOptions(current: number): number[] {
  const offered = [10, 25, 50, 100, 250, 500];
  return offered.includes(current) ? offered : [...offered, current].toSorted((a, b) => a - b);
}
