/** What a node's kinds say about its title, box and document text. */
import { documentTitle } from "./block.ts";
import { fieldTypeOf } from "./field-type.ts";
import { goneMention, replaceMentions } from "./mention.ts";
import { sameValue, SYSTEM_IDS, type NodeId, type PropValue } from "./model.ts";
import type { NodeLike } from "./node-like.ts";
import { refValuesOf } from "./node-like.ts";
import type { PropEdits } from "./node-write.ts";
import { own } from "./own.ts";
import type { NodeLookup } from "./ref-chain.ts";
import { kindsOf } from "./tag-kinds.ts";
import { viewIdOfOption, viewOptionOf, type ViewHostOf } from "./view-node.ts";

/** The first value `field` holds on the first of `kinds` that holds one, nearest first. */
function nearestSetting(kinds: readonly NodeId[], field: NodeId, nodeOf: NodeLookup) {
  for (const kind of kinds) {
    const value = nodeOf(kind)?.props[field]?.[0];
    if (value !== undefined) return value;
  }
  return undefined;
}

/** What a title reads of a node: its text and its props. */
type Titled = Pick<NodeLike, "text" | "props">;

/**
 * Whether a node is a markdown document (`sys.f.tag.document`): its nearest
 * kind that says either way says it on. A document's text is the whole
 * document, verbatim; a page draws it in blocks, and everything that names
 * the node names it by its title ({@link nodeTitleOf}). Nothing about the
 * text is written by it.
 */
export function isDocumentOf(
  node: Pick<NodeLike, "props"> | undefined,
  nodeOf: NodeLookup,
): boolean {
  const said = nearestSetting(kindsOf(node, nodeOf), SYSTEM_IDS.tagDocumentField, nodeOf);
  return said?.t === "bool" && said.v;
}

/** The words a node's text names it by: a document's title, else the text itself. */
function textTitle(node: Titled, nodeOf: (id: NodeId) => Titled | undefined): string {
  return isDocumentOf(node, nodeOf) ? documentTitle(node.text) : node.text;
}

/**
 * `value` as a title shows it; a ref by its target's title, or, its target
 * deleted, by its token, which each reading then says as it says any such
 * reference (`display-text.ts`).
 */
function valueText(
  value: PropValue,
  nodeOf: (id: NodeId) => Titled | undefined,
  hostOf: ViewHostOf | undefined,
  seen: ReadonlySet<NodeId>,
): string {
  if (value.t !== "ref") return String(value.v);
  const target = nodeOf(value.v);
  if (target === undefined) return goneMention(value.v);
  if (seen.has(value.v)) return target.text;
  return titleWithin(value.v, target, nodeOf, hostOf, seen);
}

/**
 * The words a node holds as its own: its text, or, for a view node with
 * none, its view's name and the node it is a view of, as a reference
 * (`<view> · [[host]]`), or its view's name alone when no host names it or
 * `hostOf` cannot say. Derived on every read: a stored name would go stale
 * when the view or the host changes (DESIGN.md → View nodes).
 */
function ownWords(
  id: NodeId,
  node: Titled,
  nodeOf: (id: NodeId) => Titled | undefined,
  hostOf: ViewHostOf | undefined,
): string {
  if (node.text !== "") return textTitle(node, nodeOf);
  const option = viewOptionOf(node);
  if (option === null) return node.text;
  const named = nodeOf(option)?.text ?? "";
  const view = named !== "" ? named : (viewIdOfOption(option) ?? option);
  const host = hostOf?.(id);
  return host === undefined ? view : `${view} · [[${host}]]`;
}

function titleWithin(
  id: NodeId,
  node: Titled,
  nodeOf: (id: NodeId) => Titled | undefined,
  hostOf: ViewHostOf | undefined,
  seen: ReadonlySet<NodeId>,
): string {
  const words = ownWords(id, node, nodeOf, hostOf);
  const template = nearestSetting(kindsOf(node, nodeOf), SYSTEM_IDS.tagTitleField, nodeOf);
  if (template?.t !== "str") return words;
  const within = new Set([...seen, id]);
  // The fields the template names that the node holds no value of.
  const empty: NodeId[] = [];
  const title = replaceMentions(template.v, (span) => {
    if (span.id === SYSTEM_IDS.nodeTextField) return textTitle(node, nodeOf);
    const values = own(node.props, span.id) ?? [];
    if (values.length === 0) empty.push(span.id);
    return values.map((value) => valueText(value, nodeOf, hostOf, within)).join(", ");
  });
  return empty.length === 0 ? title : words;
}

/**
 * The name a node is shown by (`sys.f.tag.title`): its nearest kind's title
 * template with each field it names replaced by the node's values of it,
 * once every one holds a value; else, and with no template, its own words:
 * its text (a document's title, {@link isDocumentOf}), or a view node's
 * derived name (DESIGN.md → View nodes), which names its host when `hostOf`
 * reads who names it. A display rule: the stored text is never written by
 * it.
 */
export function nodeTitleOf(
  id: NodeId,
  node: Titled,
  nodeOf: (id: NodeId) => Titled | undefined,
  hostOf?: ViewHostOf,
): string {
  return titleWithin(id, node, nodeOf, hostOf, new Set());
}

/**
 * A node's words as a writer writes the node out (an export, an outline
 * copy): a document's whole text, verbatim, since its title only names it;
 * else its title ({@link nodeTitleOf}), as a person reads the node.
 */
export function nodeWrittenTextOf(
  id: NodeId,
  node: Titled,
  nodeOf: (id: NodeId) => Titled | undefined,
  hostOf?: ViewHostOf,
): string {
  return isDocumentOf(node, nodeOf) ? node.text : nodeTitleOf(id, node, nodeOf, hostOf);
}

/**
 * A node's box: the field it is tied to, the value that checks it, and
 * whether the node holds that value. The box holds nothing of its own.
 */
export interface NodeCheck {
  readonly field: NodeId;
  readonly value: PropValue;
  readonly checked: boolean;
}

const CHECKED: PropValue = { t: "bool", v: true };
const UNCHECKED: PropValue = { t: "bool", v: false };

/**
 * The box of a node (`sys.f.tag.check`), or null when none of its kinds
 * names one: the nearest kind that does, its checked value
 * (`sys.f.tag.checkedValue`), else `true` for a checkbox field. A kind
 * that names a field of another type and no checked value draws no box.
 */
export function checkOf(node: Pick<NodeLike, "props">, nodeOf: NodeLookup): NodeCheck | null {
  return checkRuleOf(node, nodeOf)?.(node) ?? null;
}

/** Resolve once for nodes with the same ordered tags. Only the comparison
 * with a node's own values varies from one such node to the next. */
export function checkRuleOf(node: Pick<NodeLike, "props">, nodeOf: NodeLookup) {
  for (const kind of kindsOf(node, nodeOf)) {
    const tag = nodeOf(kind);
    const field = refValuesOf(tag, SYSTEM_IDS.tagCheckField)[0];
    if (field === undefined) continue;
    const named = refValuesOf(tag, SYSTEM_IDS.tagCheckedValueField)[0];
    const checkbox = fieldTypeOf(nodeOf(field)?.props, nodeOf) === "checkbox";
    const value: PropValue | null =
      named !== undefined ? { t: "ref", v: named } : checkbox ? CHECKED : null;
    if (value === null) return null;
    return (row: Pick<NodeLike, "props">): NodeCheck => ({
      field,
      value,
      checked: (own(row.props, field) ?? []).some((held) => sameValue(held, value)),
    });
  }
  return null;
}

/**
 * The state boxes toggled together go to (DESIGN-UI.md → A tag's box): checked
 * while any of them is unchecked, unchecked once every one is. One box goes to
 * its other state, as it would alone.
 */
export function togglesChecked(boxes: readonly NodeCheck[]): boolean {
  return boxes.some((box) => !box.checked);
}

/**
 * The `node.update` edit that leaves the box `box` `checked` (the other
 * state when absent): the checked value set; unchecked, `false` for a
 * checkbox, as its own toggle writes, and the checked value unset for any
 * other field.
 */
export function checkEdits(box: NodeCheck, checked = !box.checked): PropEdits {
  if (checked) return { setProps: [{ field: box.field, value: box.value }] };
  return sameValue(box.value, CHECKED)
    ? { setProps: [{ field: box.field, value: UNCHECKED }] }
    : { unsetProps: [{ field: box.field, value: box.value }] };
}
