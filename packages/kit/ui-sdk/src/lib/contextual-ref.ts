/**
 * Contextual references: a node shown at a second place (Tana's reference).
 *
 * A contextual reference is an ordinary node carrying its target on the
 * `sys.f.ref.target` ref field — the same anatomy as a query node
 * (`sys.f.query`). The field is the whole declaration: strip it and the node is
 * not a reference, it is a plain node, so there is no `#ref` supertag to carry
 * the same distinction twice (DESIGN.md → Kinds, roles and options).
 *
 * **The row shows its target; its place is its own.** `shownNode` is the one
 * answer to "which node does this row show", and every content read of a row
 * goes through it: the text, the tag chips, the bullet's paint, the field
 * rows, the children and query results under it, its view, and the page its
 * zoom opens. So a reference row reads exactly like its target as an ordinary
 * row, and every write it makes — typing, a tag removed, a field value, a
 * child created under it — lands on the target, which is Tana's behaviour.
 * What stays on the reference node is its *place*: the parent edge, sibling
 * order, selection, instance key, collapse state, indent, moves and delete —
 * so the one row↔node identity every keymap, optimistic mutation and undo
 * entry is built on is not forked, and deleting the row deletes the
 * reference, never the original. The dashed bullet ring is the only thing
 * that marks the row as a reference.
 *
 * Display is the target's text, verbatim: `rowText` hands the *target's*
 * markdown to the row, so it renders through exactly the path every other row
 * uses. Rendering it as a `[[id|label]]` token instead was tried and looked
 * wrong: a ref label is terminal in the inline grammar, so `**markdown**`
 * showed up literally and the whole row went link-coloured. A ref *prop* also
 * buys what a hand-typed `[[id|label]]` cannot: the label resolves on every
 * render instead of freezing at insert time.
 *
 * Showing the target's children makes the outline a graph walk, not a tree
 * walk — a reference under its own target would expand into itself forever.
 * `showsAncestor` is the stop: a row whose shown node is already shown above
 * it on its instance path renders as a leaf.
 */
import { browserHost } from "../host";
import { instanceAncestorIds } from "./instance-key";
import type { RowSource, SchemaIndex } from "./schema";
import { viewHostsIn } from "./view-hosts";
import type { OutlineNode } from "./types";
import {
  contextualTargetOf,
  goneMention,
  isDocumentOf,
  nodeTitleOf,
  plainWords,
  refName,
  refStateOf,
  type RefState,
  shownNodeOf,
} from "@kb/model";

/**
 * Where a node the index serves from a file (a saved query's `.edn`) is
 * read from, and so where it changes: "read …" in a row's read-only reason
 * and in a refused write's toast (`lib/refusal`).
 */
export const FROM_SOURCE = "from its source file — change it there";

/** How a lock refusal reads to a person: in a toast, or in a row's hover padlock. */
export function keptByReason(by: string): string {
  return `Kept by ${by} — change it in ${by}.`;
}

/**
 * The node a row shows: its target for a contextual reference, itself for
 * every other row. The row's text is this node's text — rendered, edited and
 * zoomed into here — while the row's structure stays the row's own.
 */
export function shownNodeId(node: OutlineNode): string {
  return contextualTargetOf(node) ?? node.id;
}

/** The node a row shows (`shownNodeOf`), read from the schema, the whole graph. */
export function shownNode(node: OutlineNode, schema: SchemaIndex): OutlineNode {
  return shownNodeOf(node, (id) => schema.get(id));
}

/**
 * The row's shown node is already shown by a row above it on its instance
 * path (`tree/a/b/…`, `ref:row:<q>/…`, `ref:open:<row>/…`), so expanding it
 * would repeat that row's rows inside themselves. Such a row is a leaf.
 */
export function showsAncestor(
  instanceKey: string,
  node: OutlineNode,
  schema: SchemaIndex,
): boolean {
  const shownId = shownNodeId(node);
  // A row asks of those above it what they show and no more: they hold it among
  // their children, and every row of a list would follow each one added to it.
  return instanceAncestorIds(instanceKey).some((id) => schema.shownIdOf(id) === shownId);
}

/**
 * The markdown a row renders. Ordinary nodes render their own text; a
 * contextual reference renders its target's, resolved on every render.
 *
 * One function so the outline row and the References list cannot disagree —
 * a reference's own text is empty, and a list that read `node.text` directly
 * would show a blank row.
 */
export function rowText(node: OutlineNode, schema: SchemaIndex): string {
  const shownId = shownNodeId(node);
  // Its target gone, it reads as the reference it is, which every reading draws
  // as it draws any reference to a deleted node (`lib/ref-state.ts`).
  if (shownId !== node.id && schema.get(shownId) === undefined) return goneMention(shownId);
  return shownNode(node, schema).text;
}

/**
 * What a row draws while no one edits it: the title of the node its text
 * belongs to (`nodeTitleOf`, DESIGN-UI.md → Titles from fields), which is
 * {@link rowText} itself unless that node's tag builds one from its fields.
 */
export function rowTitle(node: OutlineNode, schema: SchemaIndex): string {
  const text = rowText(node, schema);
  const shownId = shownNodeId(node);
  if (shownId !== node.id && schema.get(shownId) === undefined) return text;
  return nodeTitleOf(shownId, shownNode(node, schema), (id) => schema.get(id), viewHostsIn(schema));
}

/**
 * Whether the node a row shows is a markdown document (DESIGN.md → Data
 * model → tag behaviours, document): a page reads its text whole, in
 * blocks, while every name of it is its title ({@link rowTitle}).
 */
export function rowIsDocument(node: OutlineNode, schema: SchemaIndex): boolean {
  return isDocumentOf(shownNode(node, schema), (id) => schema.get(id));
}

/**
 * A row's name: what it draws at rest ({@link rowTitle}) in plain words
 * (DESIGN.md → Display text), "" when it has none. Every surface that names
 * a node where only a string fits reads it: a breadcrumb, a pane's title, a
 * list, a picker, a chip, a toast.
 */
// GAP [[01M7HCW0W60M9G3R2QCF8FZJW1]] some naming surfaces still read node.text
export function rowName(node: OutlineNode, schema: SchemaIndex): string {
  return plainWords(rowTitle(node, schema), (id) => schema.get(id));
}

/** The name of the node `id` names in `schema` ({@link rowName}), "" when it holds none. */
export function nameIn(schema: SchemaIndex, id: string): string {
  const node = schema.get(id);
  return node === undefined ? "" : rowName(node, schema);
}

/**
 * What a place that points at `id` calls it, which is never blank: its name
 * ({@link nameIn}), else what `refName` says of a node with none. A value, a
 * field's label, a heading, a condition and a picker all read it.
 */
export function refNameIn(schema: SchemaIndex, id: string): string {
  return nameIn(schema, id) || refName(id, (other) => schema.get(other));
}

/** The state of what a place in `schema` points at, which it draws the name in ({@link refNameIn}). */
export function refStateIn(schema: SchemaIndex, id: string): RefState {
  return refStateOf(id, (other) => schema.get(other), {
    has: (other) => schema.trashRootOf(other) !== undefined,
  });
}

/**
 * The state a row's own text wears: `trashed` for a contextual reference to
 * a node in Trash, whose words the row shows. One to a node that is gone has
 * only a token to show, which wears its state itself ({@link rowText}).
 */
export function rowState(node: OutlineNode, schema: SchemaIndex): RefState {
  const shownId = shownNodeId(node);
  const trashed = shownId !== node.id && schema.trashRootOf(shownId) !== undefined;
  return trashed ? "trashed" : "live";
}

/**
 * A row's text and the node that text belongs to, by row id, from store
 * state — for the steps that act on a row they know only by id (a keymap
 * intent, a selection action). An unknown id reads as its own empty text.
 */
export function rowTextOf(
  state: RowSource,
  nodeId: string,
): { readonly text: string; readonly textNodeId: string } {
  const node = state.nodes.get(nodeId);
  if (!node) return { text: "", textNodeId: nodeId };
  return { text: rowText(node, state.schema), textNodeId: shownNodeId(node) };
}

/**
 * Why a row's text cannot be edited, or null when it can — the single owner
 * of that rule, and of the wording the row shows for it.
 *
 * The rule is about the node whose text is on screen (`shownNodeId`),
 * whether the row is that node or a reference to it. A node the page's
 * index serves from its source file (`isVirtual`: a saved query) is changed
 * there, and a reference whose target is gone has no text to write to.
 * Every other node's text is the person's, a system node's included: a
 * label is theirs, and the commit keeps an edited one.
 */
export function rowTextReadOnlyReason(
  id: string,
  node: OutlineNode | undefined,
  schema: SchemaIndex,
  isVirtual: (id: string) => boolean,
): string | null {
  const shownId = node ? shownNodeId(node) : id;
  if (isVirtual(id) || isVirtual(shownId)) return `Read ${FROM_SOURCE}`;
  if (shownId !== id && schema.get(shownId) === undefined) return "What this points at was deleted";
  const nodeOf = (nodeId: string) => schema.get(nodeId);
  const lock = browserHost().rules.gesture(
    { kind: "text", id: shownId },
    (key) => nodeOf(key) ?? (key === shownId ? node : undefined),
  );
  if (lock !== null) return keptByReason(lock.by);
  return null;
}
