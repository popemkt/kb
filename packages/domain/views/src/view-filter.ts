/**
 * A view's narrowing of its frame's rows is conditions of the one condition
 * model (`@kb/query`'s `NarrowingCondition`, DESIGN.md → Query layer →
 * Conditions), ANDed. Stored, each is one `sys.f.view.filter` text in the
 * syntax views were written in before that model, which spells two rows:
 * `{:field <id> :eq <v>}`, the field is the value labelled `v` (by a node's
 * id or text, or a literal's text), and `{:text "<s>"}`, the node's text or
 * any of its values contains `s`, ignoring case. A `ViewFilter` is a
 * condition in one of those two rows; this module is the one place that
 * reads and writes the syntax. GAP [[01M5E7S398F4GM2490R3RZ3ZPP]]
 */
import { isPlainlyNodeId, SYSTEM_IDS, type NodeId, type PropValue } from "@kb/model";
import { Schema } from "effect";

/** What a stored filter may say. */
export const ViewFilterSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("field-is"),
    field: Schema.NonEmptyString,
    values: Schema.Tuple([Schema.Struct({ t: Schema.Literal("label"), v: Schema.String })]),
  }),
  Schema.Struct({
    kind: Schema.Literal("anywhere-contains"),
    text: Schema.String,
    exactCase: Schema.Literal(false),
  }),
]);

/** A narrowing condition in a row the stored syntax spells (`ViewFilterSchema`). */
export type ViewFilter = typeof ViewFilterSchema.Type;

/** The filter's stored text. */
export function serializeViewFilter(filter: ViewFilter): string {
  if (filter.kind === "anywhere-contains") return `{:text ${JSON.stringify(filter.text)}}`;
  return `{:field ${filter.field} :eq ${JSON.stringify(filter.values[0].v)}}`;
}

const unescape = (text: string) => text.replace(/\\"/g, '"').replace(/\\\\/g, "\\");

/**
 * A stored filter's condition: `{:field <id> :eq <value>}` (the value quoted
 * or bare, a bare keyword without its colon) or `{:text "substr"}`. Text in
 * neither form → null (the caller warns); never throws.
 */
export function parseViewFilterEdn(edn: string): ViewFilter | null {
  const raw = edn.trim();
  if (!raw.startsWith("{") || !raw.endsWith("}")) return null;

  const textValue = raw.match(/^\{:text\s+"((?:\\.|[^"\\])*)"\s*\}$/)?.[1];
  if (textValue !== undefined) {
    return { kind: "anywhere-contains", text: unescape(textValue), exactCase: false };
  }

  const eqMatch = raw.match(/^\{:field\s+(\S+)\s+:eq\s+(?:"((?:\\.|[^"\\])*)"|(\S+))\s*\}$/);
  if (eqMatch) {
    const [, field, quoted, bare] = eqMatch;
    const value = quoted === undefined ? bare?.replace(/^:/, "") : unescape(quoted);
    if (field !== undefined && value !== undefined) {
      return { kind: "field-is", field, values: [{ t: "label", v: value }] };
    }
  }

  return null;
}

/**
 * What a stored filter points at: the field it reads, and the value it asks
 * for where that can only be a node's id. The value is a label, as often an
 * option's words as its id, and words point at no node, "pinned" included;
 * nor does a `{:text …}` filter, which searches.
 */
function filterReferences(value: PropValue): NodeId[] {
  const filter = value.t === "str" ? parseViewFilterEdn(value.v) : null;
  if (filter?.kind !== "field-is") return [];
  const label = filter.values[0].v;
  return isPlainlyNodeId(label) ? [filter.field, label] : [filter.field];
}

/** A view's filters as a carrier of the reference relation: what core declares. */
export const FILTER_CARRIER = { field: SYSTEM_IDS.viewFilterField, refsOf: filterReferences };
