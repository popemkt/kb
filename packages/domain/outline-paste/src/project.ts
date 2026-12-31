/**
 * The projection from nodes to the outline tree (DESIGN.md → Outline
 * formats, "The projection"): the one way nodes become the tree an export
 * writes. Pure and isomorphic; it walks the graph, never a screen, so a
 * collapsed row's children are written.
 */
import {
  COMMIT_FIELDS,
  SYSTEM_IDS,
  chipTagsOf,
  fieldShowOf,
  fieldsInOrder,
  goneMention,
  isDocumentOf,
  refName,
  nodeWrittenTextOf,
  selectionRoots,
  shownWalk,
  typeRefsOf,
  valueSource,
  type NodeId,
  type NodeLike,
  type ShownRow,
} from "@kb/model";
import type { OutlineItem } from "./outline.ts";

/** What the projection reads of the graph: a node by id, and its parent. */
export interface OutlineGraph {
  readonly ownFields: readonly NodeId[];
  readonly nodeOf: (id: NodeId) => NodeLike | undefined;
  readonly parentOf: (id: NodeId) => NodeId | null | undefined;
}

export interface ProjectOptions {
  /** Each top row with every node under it, or each row alone. */
  readonly children: boolean;
  /** Tags and fields written, or only text and children. */
  readonly fieldsAndTags: boolean;
  /** What a person reads (`labels`), or each node as stored, everything by id (`ids`). */
  readonly names: "labels" | "ids";
}

/** One item's parts, before its line in tree order is known. */
type Parts = Pick<OutlineItem, "text" | "document" | "tags" | "fields">;

/** The fields a row is written without: kinds written as tags, lock records and commit-written notes. */
const UNWRITTEN: ReadonlySet<NodeId> = new Set([SYSTEM_IDS.typeField, ...COMMIT_FIELDS]);

/** The fields a node holds that a row is written with, in the order fields are listed in. */
function heldFields(
  node: NodeLike,
  { nodeOf, ownFields }: OutlineGraph,
): [NodeId, NodeLike["props"][string]][] {
  return fieldsInOrder(node, nodeOf).flatMap((field) => {
    const values = node.props[field] ?? [];
    return UNWRITTEN.has(field) || ownFields.includes(field) || values.length === 0
      ? []
      : [[field, values]];
  });
}

/** What a person reads of a row: the node it shows, its words as written out, its chips and the fields it draws. */
function reading({ shown }: ShownRow<NodeLike>, nodes: OutlineGraph, withMarks: boolean): Parts {
  const { nodeOf } = nodes;
  const text = nodeWrittenTextOf(shown.id, shown, nodeOf);
  const document = isDocumentOf(shown, nodeOf);
  if (!withMarks) return { text, document, tags: [], fields: [] };
  const isGone = (id: NodeId): boolean => nodeOf(id) === undefined;
  const drawn = heldFields(shown, nodes).filter(
    ([field]) => fieldShowOf(nodeOf(field)?.props) !== "never",
  );
  return {
    text,
    document,
    // The word "deleted" would read back as the name of a tag or a field, so
    // a deleted tag is left out and a deleted field, which holds values, is
    // written by its id.
    tags: chipTagsOf(shown, nodeOf).flatMap((tag) => (isGone(tag) ? [] : [refName(tag, nodeOf)])),
    fields: drawn.map(([field, values]) => ({
      line: 0,
      name: isGone(field) ? field : refName(field, nodeOf),
      values: values.map((value) => ({
        line: 0,
        raw: value.t === "ref" && isGone(value.v) ? goneMention(value.v) : valueSource(value),
      })),
    })),
  };
}

/** A row as stored: its own text, every kind it declares, every field it holds, all by id. */
function source({ row }: ShownRow<NodeLike>, nodes: OutlineGraph, withMarks: boolean): Parts {
  const { nodeOf } = nodes;
  const document = isDocumentOf(row, nodeOf);
  if (!withMarks) return { text: row.text, document, tags: [], fields: [] };
  return {
    text: row.text,
    document,
    tags: typeRefsOf(row),
    fields: heldFields(row, nodes).map(([field, values]) => ({
      line: 0,
      name: field,
      values: values.map((value) => ({ line: 0, raw: valueSource(value) })),
    })),
  };
}

/**
 * The tree `rows` make. With children, the top rows (`selectionRoots`), each
 * with every row under it as `shownWalk` meets them; without, each row
 * alone, in order. Each item is the row's reading (`labels`) or its source
 * (`ids`); its line is its place in tree order, from 1.
 */
export function outlineOfNodes(
  rows: readonly NodeId[],
  nodes: OutlineGraph,
  options: ProjectOptions,
): OutlineItem[] {
  const walked = options.children
    ? shownWalk(selectionRoots(rows, nodes.parentOf), nodes.nodeOf)
    : rows.flatMap((id) =>
        shownWalk([id], (at) => {
          const node = nodes.nodeOf(at);
          return node === undefined || at !== id ? node : { ...node, children: [] };
        }),
      );
  let line = 0;
  const toItem = (row: ShownRow<NodeLike>): OutlineItem => {
    line += 1;
    const at = line;
    const parts =
      options.names === "ids"
        ? source(row, nodes, options.fieldsAndTags)
        : reading(row, nodes, options.fieldsAndTags);
    return {
      line: at,
      ...parts,
      fields: parts.fields.map((field) => ({
        ...field,
        line: at,
        values: field.values.map((value) => ({ ...value, line: at })),
      })),
      children: row.children.map(toItem),
    };
  };
  return walked.map(toItem);
}
