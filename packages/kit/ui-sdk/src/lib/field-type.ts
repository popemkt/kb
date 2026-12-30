/**
 * Declared field types (Tana fieldType pattern) — the browser side.
 *
 * What a field node *declares* (its type, and for ref fields its allowed
 * targets) is shared with core through `@kb/model`: restating any of it
 * here is how the CLI mapper, the seed, and this file drifted into three copies
 * of one enum, and how allowed-ref resolution ended up reading the outline's
 * `#tag` badge array — a display artifact — as if it were the graph.
 *
 * What stays local is only what the browser adds: binding the page's answers as the EDN
 * runner core asks for, memoizing the result per snapshot, mismatch hints, and
 * the empty value a typed editor starts from.
 */
import type { FieldContext, SchemaIndex } from "./schema";
import {
  allowedRefIdsOf,
  conformsToType,
  fieldTypeOf,
  targetQueryOf,
  targetTagsOf,
  type FieldType,
} from "@kb/model";
import { hasText } from "./text";
import type { EdnRunner } from "../query";
import type { QueryAnswers } from "./replica-queries";
import type { OutlineNode, PropValue } from "./types";

/**
 * The type `fieldId`'s values are held to (`fieldTypeOf`): its declared
 * type, a family's type read as the built-in one it stores as; default text.
 */
export function resolveFieldTypeById(fieldId: string, schema: SchemaIndex): FieldType {
  return fieldTypeOf(schema.get(fieldId)?.props, (id) => schema.get(id));
}

/**
 * Allowed ref target ids for a field — the browser binding of
 * `@kb/model`'s resolver, with an EDN runner over the replica's query
 * answers (`allowedRefsOf` binds the page's).
 *
 * There is no logic here on purpose. Resolution answers "what does this field
 * node declare", which is a question about the graph, so it is owned by core
 * and shared verbatim with the CLI and MCP. Deciding which of the answers a
 * picker should *show* is the separate, display-side question, and it is
 * answered once in `nodeCandidates` (lib/refs), which takes this set as an
 * input.
 */
export function resolveAllowedRefIds(
  fieldNode: OutlineNode | undefined,
  schema: SchemaIndex,
  run: EdnRunner | null,
): Set<string> | null {
  return allowedRefIdsOf(fieldNode, schema, run);
}

/** Cache keyed by fieldId + constraint fingerprint (EDN / tags), per set of answers and schema. */
const allowedRefCache = new Map<string, Set<string> | null>();
let allowedRefCacheAnswers: { queries: QueryAnswers | null; version: number } | null = null;
let allowedRefCacheSchema: SchemaIndex | null = null;

function constraintFingerprint(fieldNode: OutlineNode | undefined): string {
  const edn = targetQueryOf(fieldNode);
  if (hasText(edn)) return `q:${edn}`;
  const tags = targetTagsOf(fieldNode);
  if (tags.length > 0) return `t:${tags.slice().toSorted().join(",")}`;
  // Third carrier: the field's own children are its option set, so the child
  // list is the constraint and belongs in the key like the other two.
  const children = fieldNode?.children ?? [];
  if (children.length === 0) return "open";
  return `c:${children.join(",")}`;
}

/** Whether a target query's answer is as of the replica now, so a resolution over it may be kept. */
function settledFor(fieldNode: OutlineNode | undefined, queries: QueryAnswers | null): boolean {
  const edn = targetQueryOf(fieldNode);
  return queries === null || !hasText(edn) || queries.read(edn).current;
}

/**
 * Memoized allowed-ref set over the replica's answers. Recomputes only when
 * an answer arrives, the schema moves, or the field's targetQuery/targetTag
 * constraint changes — not per React render/keystroke. A target query not
 * yet answered reads as no targets and is not kept; a reader through a
 * `GraphRead` is renewed when its answer arrives.
 */
export function resolveAllowedRefIdsCached(
  fieldId: string,
  fieldNode: OutlineNode | undefined,
  schema: SchemaIndex,
  queries: QueryAnswers | null,
): Set<string> | null {
  // The answer depends on the schema it was resolved against as much as on
  // the answers it read. A schema is one object per snapshot (`schemaOf`), so
  // this restarts on a new snapshot, never on a collapse or an expand.
  const version = queries?.version ?? 0;
  if (
    allowedRefCacheAnswers?.queries !== queries ||
    allowedRefCacheAnswers.version !== version ||
    allowedRefCacheSchema !== schema
  ) {
    allowedRefCache.clear();
    allowedRefCacheAnswers = { queries, version };
    allowedRefCacheSchema = schema;
  }
  const key = `${fieldId}\0${constraintFingerprint(fieldNode)}`;
  const cached = allowedRefCache.get(key);
  if (cached !== undefined || allowedRefCache.has(key)) return cached ?? null;
  const value = resolveAllowedRefIds(fieldNode, schema, queries?.runner() ?? null);
  if (settledFor(fieldNode, queries)) allowedRefCache.set(key, value);
  return value;
}

/**
 * The targets `fieldId` declares, resolved against a field context: its
 * schema, and the query answers a declared target query is read from. The
 * one call every ref editor makes (`refSearchOf`), so no surface computes
 * the set itself.
 */
export function allowedRefsOf(context: FieldContext, fieldId: string): Set<string> | null {
  const { schema, queries } = context;
  return resolveAllowedRefIdsCached(fieldId, schema.get(fieldId), schema, queries);
}

/** Test helper — drop memo between cases. */
export function clearAllowedRefIdsCache(): void {
  allowedRefCache.clear();
  allowedRefCacheAnswers = null;
}

/**
 * What each declared field type is to an editor, as one table.
 *
 * The value an empty editor starts from was a `switch` statement over the
 * union, kept in step by hand. It is a column of one row now, so a new field
 * type is a row rather than an edit — and the union's exhaustiveness is what fails the build when a row is
 * missing, where a `default:` used to swallow it.
 *
 * Which wire kinds a type *accepts* is not a column here: that is a fact about
 * the graph, owned by `@kb/model` (`acceptsValueKind`), and the mismatch hint
 * below reads it rather than keeping a copy. Neither is the *editor*: it is
 * React, and this module is read by code that has no DOM.
 * `@kb/outline-ui`'s `field-value` keys the editor registry by the same union.
 */
interface FieldTypeSpec {
  /**
   * What a slot that holds no value draws, and its editor starts from:
   * nothing. A type with no empty value of its own (a number) draws an empty
   * string, which its kind reads as blank.
   */
  readonly empty: PropValue;
  /**
   * What Add field writes so the field's row appears, where `empty` is not a
   * value the type stores. Absent: `empty`.
   */
  readonly initial?: PropValue;
}

const FIELD_TYPE_SPEC: Record<FieldType, FieldTypeSpec> = {
  text: { empty: { t: "str", v: "" } },
  // GAP [[01M7YW0HJFHQ08HTGBBW1EWYER]] Add field writes 0 to make a number field's row appear
  number: { empty: { t: "str", v: "" }, initial: { t: "num", v: 0 } },
  instant: { empty: { t: "str", v: "" } },
  time: { empty: { t: "str", v: "" } },
  date: { empty: { t: "str", v: "" } },
  url: { empty: { t: "str", v: "" } },
  checkbox: { empty: { t: "bool", v: false } },
  ref: { empty: { t: "ref", v: "" } },
  secret: { empty: { t: "str", v: "" } },
};

/**
 * A stored value its field's declared type does not accept — the wrong kind,
 * or the right kind out of the type's form (a url that is not a link). The
 * rule is `@kb/model`'s (`conformsToType`), the one the write check applies.
 */
export function isValueMismatch(fieldType: FieldType, value: PropValue): boolean {
  return !conformsToType(fieldType, value);
}

/** What a slot that holds no value draws, and an empty typed editor starts from. */
export function emptyValueForType(fieldType: FieldType): PropValue {
  return { ...FIELD_TYPE_SPEC[fieldType].empty };
}

/** What Add field writes so a field of this type shows its row (`FieldTypeSpec.initial`). */
export function initialValueForType(fieldType: FieldType): PropValue {
  const spec = FIELD_TYPE_SPEC[fieldType];
  return { ...(spec.initial ?? spec.empty) };
}
