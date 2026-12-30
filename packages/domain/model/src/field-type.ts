/**
 * What a field node declares: its value type, and — for ref fields — which
 * nodes are allowed as values.
 *
 * A field whose value comes from a fixed list declares that list. The plainest
 * way to declare it is to *parent* the options: a field node's own children are
 * its option set, which is what "in Tana you just add a node" means here. The
 * type slot itself is that pattern — `sys.ft.text` … `sys.ft.ref` are children
 * of `sys.f.fieldType` — so the normal ref editor renders it and a user's own
 * option list behaves the same way, with no supertag minted to mark six values
 * as a group they were already in by being siblings.
 *
 * This is the single source for the mapping. It used to exist three times: an
 * enum in the CLI mapper, a string-literal union in the UI, and the seed's
 * hardcoded prop values. The UI reads it through `@kb/model`.
 *
 * Target-constraint resolution lives here for the same reason, and it moved
 * here from the browser: it is *resolution*, not display. While it sat in the
 * UI it could reach for a display-shaped list (the `#tag` badge array) and
 * did — so `targetTag → sys.tag` resolved to nothing. This module is pure and
 * isomorphic (no DOM, no query engine; the EDN runner is injected, exactly as in
 * `ontology.ts`), and its node shape carries no badges at all, so that class of
 * leak is not expressible here.
 */
import type { DeclaredOptions } from "./declared-option.ts";
import { SYSTEM_IDS, type NodeId, type PropValue } from "./model.ts";
import { refValuesOf, strValueOf, type NodeLike } from "./node-like.ts";
import type { NodeOf } from "./system-write.ts";
import { tagChains } from "./tag-kinds.ts";

/**
 * The field types' kind of declared option (DESIGN.md → Field types): the
 * children of `sys.f.fieldType`. Core seeds the built-in types, and a
 * family declares more under the same field, as it declares a backdrop.
 */
export const FIELD_TYPE_OPTIONS: DeclaredOptions = {
  field: SYSTEM_IDS.fieldTypeField,
  prefix: "sys.ft.",
};

/** Declared type → option node id: each built-in type's option among {@link FIELD_TYPE_OPTIONS}. */
export const FIELD_TYPE_OPTION_IDS = {
  text: SYSTEM_IDS.ftText,
  number: SYSTEM_IDS.ftNumber,
  date: SYSTEM_IDS.ftDate,
  time: SYSTEM_IDS.ftTime,
  instant: SYSTEM_IDS.ftInstant,
  url: SYSTEM_IDS.ftUrl,
  checkbox: SYSTEM_IDS.ftCheckbox,
  ref: SYSTEM_IDS.ftRef,
  secret: SYSTEM_IDS.ftSecret,
} as const;

export type FieldType = keyof typeof FIELD_TYPE_OPTION_IDS;

/**
 * Declared order for CLI help and the seeded option nodes. Written out rather
 * than read back from `Object.keys`, which erases the literal types.
 */
export const FIELD_TYPES: readonly FieldType[] = [
  "text",
  "number",
  "date",
  "time",
  "url",
  "checkbox",
  "ref",
  "secret",
  "instant",
];

/** Option node id → declared type. */
const FIELD_TYPE_BY_OPTION_ID: Record<string, FieldType> = Object.fromEntries(
  FIELD_TYPES.map((type) => [FIELD_TYPE_OPTION_IDS[type], type]),
);

export function isFieldType(value: unknown): value is FieldType {
  // `Object.hasOwn`, not `in`: `in` also matches inherited names like
  // `__proto__`, `toString`, or `constructor`, which are not own keys of
  // FIELD_TYPE_OPTION_IDS but would otherwise pass as a "known" field type.
  return typeof value === "string" && Object.hasOwn(FIELD_TYPE_OPTION_IDS, value);
}

/**
 * Which stored value kinds (`PropValue["t"]`) each declared type accepts.
 *
 * The one statement of how a declared type relates to the values a field may
 * hold. It used to live in the browser as a column of the editor table, where
 * it could only decide whether to hint a mismatch; a value's type is a fact
 * about the graph, not about an editor, so it is stated here and the UI reads
 * it. `url` is a string that happens to be a link, so it shares `str` with
 * `text`.
 */
const FIELD_VALUE_KINDS: Record<FieldType, readonly PropValue["t"][]> = {
  text: ["str"],
  number: ["num"],
  // One carrier, like every other type: a local `YYYY-MM-DD` string. Stores
  // that still hold the legacy `{t:"date"}` are rewritten on open
  // (`migrateDateValues`).
  date: ["str"],
  time: ["str"],
  instant: ["str"],
  url: ["str"],
  checkbox: ["bool"],
  ref: ["ref"],
  // A reference is a string in its own form (`valueFormError`), never the key it names.
  secret: ["str"],
};

/**
 * Whether an error may show a refused value of each type back to whoever
 * wrote it. A secret's refused value may be the key someone pasted, and an
 * error reaches the page, the logs and an agent's tool result, so it is never
 * shown; every other type's is, to say what was wrong with it.
 */
const SHOWS_REFUSED_VALUE: Record<FieldType, boolean> = {
  text: true,
  number: true,
  date: true,
  time: true,
  instant: true,
  url: true,
  checkbox: true,
  ref: true,
  secret: false,
};

/** A refused value as an error about a field of `type` may name it. */
export function shownRefusedValue(type: FieldType, value: unknown): string {
  return SHOWS_REFUSED_VALUE[type] ? JSON.stringify(value) : "a value not shown";
}

/** Whether a value's kind is one a field of `type` may hold. */
export function acceptsValueKind(type: FieldType, value: PropValue): boolean {
  return FIELD_VALUE_KINDS[type].includes(value.t);
}

/** How many values a field holds. */
export type Cardinality = "one" | "many";

/**
 * Types that hold one value by their nature, whatever the field declares: a
 * checkbox is on or off, and two answers to that are no answer.
 */
const SINGLE_VALUED_TYPES: ReadonlySet<FieldType> = new Set(["checkbox"]);

/**
 * How many values a field holds, read off its node's props: one when its type
 * is single-valued (`SINGLE_VALUED_TYPES`) or it declares `cardinality: one`,
 * many otherwise — absence means many. The write check, `node.update`'s set
 * and the UI's add affordance all read this, so a type's cap is enforced on
 * every surface, not special-cased in any one.
 */
export function cardinalityOf(
  props: Record<string, readonly PropValue[]> | undefined,
  nodeOf: NodeOf,
): Cardinality {
  if (SINGLE_VALUED_TYPES.has(fieldTypeOf(props, nodeOf))) return "one";
  const raw = props?.[SYSTEM_IDS.cardinalityField]?.[0];
  return raw?.t === "ref" && raw.v === SYSTEM_IDS.cardinalityOne ? "one" : "many";
}

/** The value written into a field node's cardinality slot. */
export function cardinalityValue(cardinality: Cardinality): PropValue {
  return {
    t: "ref",
    v: cardinality === "one" ? SYSTEM_IDS.cardinalityOne : SYSTEM_IDS.cardinalityMany,
  };
}

/** The value written into a field node's type slot. */
export function fieldTypeValue(type: FieldType): PropValue {
  return { t: "ref", v: FIELD_TYPE_OPTION_IDS[type] };
}

/**
 * The option node a field node's type slot names, or null when it names
 * none. The legacy string form names its built-in type's option, as
 * {@link fieldTypeOf} reads it.
 */
export function fieldTypeOptionOf(
  props: Record<string, readonly PropValue[]> | undefined,
): NodeId | null {
  const raw = props?.[SYSTEM_IDS.fieldTypeField]?.[0];
  if (raw?.t === "ref") return raw.v;
  if (raw?.t === "str" && isFieldType(raw.v)) return FIELD_TYPE_OPTION_IDS[raw.v];
  return null;
}

/** The built-in type whose option is `option`, if it is one. */
function builtInTypeOf(option: NodeId | null): FieldType | undefined {
  return option === null ? undefined : FIELD_TYPE_BY_OPTION_ID[option];
}

/**
 * The type a field node's values are held to, read off its props: the
 * built-in type its type slot names, or, for a type a family declares,
 * the built-in type that type's option chooses (its own `sys.f.fieldType`,
 * `FIELD_TYPE_OPTIONS`): a rating stores as a number, so the write check,
 * the CLI's parse and datalog read it as one. `nodeOf` finds the option.
 * Absent, or naming an option that names no built-in type, or one that is
 * gone ⇒ text. An option outlives its family's declaration (opening never
 * deletes what a fold no longer names), so a removed family's fields keep
 * reading as the type they store as.
 *
 * Stores written before field types became nodes hold `{t:"str", v:"number"}`,
 * so that form still reads — there is no migration to run and no second code
 * path downstream, because both collapse to the same FieldType here.
 */
export function fieldTypeOf(
  props: Record<string, readonly PropValue[]> | undefined,
  nodeOf: NodeOf,
): FieldType {
  const option = fieldTypeOptionOf(props);
  return (
    builtInTypeOf(option) ??
    builtInTypeOf(option === null ? null : fieldTypeOptionOf(nodeOf(option)?.props)) ??
    "text"
  );
}

// ── ref target constraints ─────────────────────────────────────────────────

/** Target tag ids a ref field declares (`sys.f.targetTag`, multi = union). */
export function targetTagsOf(fieldNode: NodeLike | undefined): NodeId[] {
  return refValuesOf(fieldNode, SYSTEM_IDS.targetTagField);
}

/**
 * The EDN constraint a ref field declares (`sys.f.targetQuery`), or null.
 * Present ⇒ it wins over `targetTag`: the query is the general form and the
 * tag is sugar for one shape of it, so honouring both would mean two answers
 * to one question.
 */
export function targetQueryOf(fieldNode: NodeLike | undefined): string | null {
  return strValueOf(fieldNode, SYSTEM_IDS.targetQueryField);
}

/** Whether a field node declares `flag`, a checkbox: absent reads as not. */
function declares(fieldNode: NodeLike | undefined, flag: NodeId): boolean {
  const [value] = fieldNode?.props[flag] ?? [];
  return value?.t === "bool" && value.v;
}

/** Whether a ref field declares that its values never close a cycle (`sys.f.acyclic`). */
export const isAcyclicField = (fieldNode: NodeLike | undefined): boolean =>
  declares(fieldNode, SYSTEM_IDS.acyclicField);

/** Whether a field declares that its values do not keep what they name (`sys.f.weak`). */
export const isWeakField = (fieldNode: NodeLike | undefined): boolean =>
  declares(fieldNode, SYSTEM_IDS.weakField);

/**
 * The option set a field declares by *parenting* it: this field node's own
 * children, in child order.
 *
 * Expressed as EDN, not as a `children` walk in TypeScript, so the resolver
 * below stays one shape — derive a query, run the query — rather than growing
 * a second branch that reads the node graph directly. `:node/child` paired with
 * `:node/child-order` is the ordered-children idiom the query compiler collapses
 * into a single ordered projection, so the picker lists options in the order the
 * outline shows them.
 */
export function childrenTargetQuery(fieldId: NodeId): string {
  return `[:find ?id :where [?p :node/id "${fieldId}"] [?p :node/child ?c] [?p :node/child-order ?o] [?c :node/id ?id]]`;
}

/**
 * The one EDN constraint a ref field declares, or null when it declares none.
 *
 * Exactly one of three carriers applies, in this precedence:
 *
 *   1. `sys.f.targetQuery` — the general form, verbatim.
 *   2. `sys.f.targetTag`   — the tag shape, resolved against the node set
 *                            rather than the query engine (see below).
 *   3. the field node's **children** — the option-set shape: no field, no prop,
 *                            the parent–child edge is the declaration.
 *
 * A field that declares two of them would answer one question twice, so the
 * first present carrier wins and the rest are not consulted.
 */
function declaredTargetQuery(fieldNode: NodeLike | undefined): string | null {
  const edn = targetQueryOf(fieldNode);
  if (typeof edn === "string" && edn !== "") return edn;
  if (fieldNode === undefined || !declaresOptionSet(fieldNode)) return null;
  return childrenTargetQuery(fieldNode.id);
}

/**
 * Whether a field declares its values by parenting them — its children are
 * its option set (the third carrier above, and the one a query or a tag
 * outranks). What such a value *is* is an option: a node chosen from a fixed
 * list, which a surface may show as a chip rather than as a row.
 */
export function declaresOptionSet(fieldNode: NodeLike | undefined): boolean {
  if (fieldNode === undefined || fieldNode.children.length === 0) return false;
  const edn = targetQueryOf(fieldNode);
  return (edn === null || edn === "") && targetTagsOf(fieldNode).length === 0;
}

function runTargetQuery(
  edn: string,
  nodes: ReadonlyMap<NodeId, NodeLike>,
  runQuery: ((edn: string) => unknown[][]) | null | undefined,
): Set<NodeId> {
  if (runQuery === undefined || runQuery === null) return new Set();
  try {
    const ids = new Set<NodeId>();
    for (const row of runQuery(edn)) {
      for (const cell of Array.isArray(row) ? row : [row]) {
        if (typeof cell === "string" && nodes.has(cell)) ids.add(cell);
      }
    }
    return ids;
  } catch {
    return new Set();
  }
}

/**
 * Allowed ref target ids — what the *field node declares*, nothing else.
 *
 *   targetQuery present ⇒ the query's row ids
 *   else targetTag      ⇒ union of nodes whose `sys.f.type` names a listed tag
 *   else children       ⇒ the field node's own children, in child order
 *   else                ⇒ unrestricted (null)
 *
 * `targetTag` is the one carrier that is not routed through the runner: it is
 * a scan of the node set the caller already holds, and keeping it that way is
 * what lets every non-query surface (and every test without an index) resolve
 * a tag constraint with no engine at all. The other two are queries, and the
 * children shape is derived into one — see {@link childrenTargetQuery} — rather
 * than walked here, because a `children` branch beside the query path would be
 * a second answer to "which nodes may this field name".
 *
 * This is data, not display policy. No node is dropped for being seeded or
 * `sys.`-prefixed: `sys.f.fieldType` legitimately parents six `sys.ft.*`
 * options, and `sys.f.onto.include` legitimately targets every supertag,
 * `sys.tag.*` ones included. Which of these a picker chooses to *show* is a
 * separate decision, made once in the UI's `nodeCandidates`, which takes
 * this set as an input.
 *
 * `nodes` is typed as a map of {@link NodeLike} on purpose — a map, so the UI
 * can pass its live node map without copying, and `NodeLike`, so nothing in
 * here can see a rendered badge list even if someone tries.
 *
 * `runQuery` is the injected EDN runner (CLI/MCP: `foundation/query`; browser:
 * `ds/query`). A declared query with no runner, or one that throws, yields the
 * empty set rather than silently widening to "everything is allowed".
 */
export function allowedRefIdsOf(
  fieldNode: NodeLike | undefined,
  nodes: ReadonlyMap<NodeId, NodeLike>,
  runQuery?: ((edn: string) => unknown[][]) | null,
): Set<NodeId> | null {
  const edn = declaredTargetQuery(fieldNode);
  if (edn !== null) return runTargetQuery(edn, nodes, runQuery);

  const tags = targetTagsOf(fieldNode);
  if (tags.length === 0) return null;

  const { isA } = tagChains((id) => nodes.get(id));
  const allowed = new Set<NodeId>();
  for (const node of nodes.values()) {
    if (tags.some((tag) => isA(node, tag))) allowed.add(node.id);
  }
  return allowed;
}

/**
 * Rewrite pre-option-node type values to refs.
 *
 * `fieldTypeOf` reads the old `{t:"str", v:"number"}` form, so nothing is
 * broken without this — but leaving two representations in the store means the
 * ordinary ref editor renders a stored string as *unset*, which looks like data
 * loss. Migrating on open keeps one representation in the store and one editor,
 * rather than teaching the editor a second form it would carry forever.
 */
export function migrateFieldTypeValues<T extends { props: Record<string, PropValue[]> }>(
  nodes: T[],
): { nodes: T[]; changed: boolean } {
  let changed = false;
  const out: T[] = [];
  for (const node of nodes) {
    const values = node.props[SYSTEM_IDS.fieldTypeField];
    if (values === undefined || !values.some((v) => v.t === "str" && isFieldType(v.v))) {
      out.push(node);
      continue;
    }
    const next = values.map((v) => (v.t === "str" && isFieldType(v.v) ? fieldTypeValue(v.v) : v));
    changed = true;
    out.push({
      ...node,
      props: { ...node.props, [SYSTEM_IDS.fieldTypeField]: next },
    });
  }
  return { nodes: changed ? out : nodes, changed };
}
