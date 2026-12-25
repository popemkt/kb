/**
 * What a match requires (DESIGN.md → Query layer → What a match requires):
 * conditions read the other way, as what a new node must carry to hold them,
 * and what a node made so still does not hold. `node.add`'s `matching` and
 * the page's add row (DESIGN-UI.md → Adding to a frame) make a node that
 * belongs where it was asked for with this, or none, and the query builder
 * opens a query with `readQuery`, the one reading of a query's stored text
 * both start from.
 */
import type { Ir } from "@kb/datalog";
import {
  cardinalityOf,
  fieldTypeOf,
  sameValue,
  SYSTEM_IDS,
  type KbNode,
  type NodeLike,
  type NodeId,
  type PropValue,
} from "@kb/model";
import {
  canonicalConditions,
  isRow,
  labelNumber,
  lift,
  type ConditionOf,
  type ConditionValue,
  type Lifted,
  type NarrowingCondition,
  type PlacementRow,
} from "./conditions.ts";
import { conditionsMatcher, type ConditionGraph } from "./evaluate.ts";
import { parseEdn } from "./kb-dialect.ts";

function readAs(edn: string, read: (ir: Ir) => Lifted): Lifted {
  try {
    return read(parseEdn(edn));
  } catch (error) {
    return { lifted: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * The conditions stored text is, or why it is not any: parsed, then lifted
 * all or nothing (`lift`). Reading never writes.
 */
export const readQuery = (edn: string): Lifted => readAs(edn, lift);

/**
 * The conditions on the nodes stored text answers, or why they cannot be
 * told: {@link readQuery} of a query that shows them alone. A query's rows
 * are the nodes of its first column, whatever its others show of them.
 */
export const readMatch = (edn: string): Lifted =>
  readAs(edn, (ir) => lift(ir.kind === "raw" ? ir : { ...ir, find: ir.find.slice(0, 1) }));

/** What a new node carries to hold a list of conditions. */
export interface Requirements {
  /** Tags it is given, by id. */
  readonly tags: readonly NodeId[];
  /** Values it is given, each a field's id and one value. */
  readonly props: readonly { readonly field: NodeId; readonly value: RequiredValue }[];
  /** The node it goes under, when the conditions name one. */
  readonly parent: NodeId | null;
}

type NodeRead = (id: NodeId) => NodeLike | undefined;

/** A value a requirement writes: what a condition can ask for, never a legacy date value. */
type RequiredValue = Exclude<PropValue, { t: "date" }>;

/** A value a `field-is` asks for, as the field stores it; undefined when no one value is meant. */
function writtenValue(
  field: NodeId,
  value: ConditionValue,
  read: NodeRead,
): RequiredValue | undefined {
  if (value.t === "ref") return read(value.v) === undefined ? undefined : value;
  if (value.t !== "label") return value;
  const label = value.v;
  const fieldNode = read(field);
  const type = fieldTypeOf(fieldNode?.props, read);
  if (type === "ref") {
    const option = fieldNode?.children.find((id) => id === label || read(id)?.text === label);
    const id = option ?? (read(label) === undefined ? undefined : label);
    return id === undefined ? undefined : { t: "ref", v: id };
  }
  if (type === "number") {
    const n = labelNumber(label);
    return n === undefined ? undefined : { t: "num", v: n };
  }
  if (type === "checkbox") {
    return label === "true" || label === "false" ? { t: "bool", v: label === "true" } : undefined;
  }
  return { t: "str", v: label };
}

/** A requirement as it is proposed. */
type Proposed =
  | { readonly kind: "tag"; readonly id: NodeId }
  | { readonly kind: "value"; readonly field: NodeId; readonly value: RequiredValue }
  | { readonly kind: "parent"; readonly id: NodeId };

/** What a top-level condition proposes, if it says one thing a write can do. */
function propose<X extends PlacementRow>(c: ConditionOf<X>, read: NodeRead): Proposed[] {
  if (!isRow(c)) return [];
  if (c.kind === "has-tag") return read(c.tag) === undefined ? [] : [{ kind: "tag", id: c.tag }];
  if (c.kind === "child-of") {
    return read(c.node) === undefined ? [] : [{ kind: "parent", id: c.node }];
  }
  if (c.kind !== "field-is" || c.values.length !== 1) return [];
  const [asked] = c.values;
  const value = asked === undefined ? undefined : writtenValue(c.field, asked, read);
  return value === undefined ? [] : [{ kind: "value", field: c.field, value }];
}

/**
 * What a new node must carry to hold `conditions`, read in their canonical
 * form: each top-level `has-tag`, `field-is` with one value and `child-of`
 * says one thing a write can do. Nothing is proposed for any other
 * condition, nor for rows that disagree: two parents, or two values of a
 * field that holds one. Whether the node made holds them all is asked of the
 * node ({@link unheld}).
 */
export function requirementsOf<X extends PlacementRow = never>(
  conditions: readonly ConditionOf<X>[],
  read: NodeRead,
): Requirements {
  const proposed = canonicalConditions(conditions).flatMap((c) => propose(c, read));
  const parents = new Set(proposed.flatMap((p) => (p.kind === "parent" ? [p.id] : [])));
  const disagrees = (p: Extract<Proposed, { kind: "value" }>): boolean =>
    cardinalityOf(read(p.field)?.props, read) === "one" &&
    proposed.some((q) => q.kind === "value" && q.field === p.field && !sameValue(q.value, p.value));
  const tags = [...new Set(proposed.flatMap((p) => (p.kind === "tag" ? [p.id] : [])))];
  const props: { field: NodeId; value: RequiredValue }[] = [];
  for (const p of proposed) {
    if (p.kind !== "value" || disagrees(p)) continue;
    // A tag the node is given already holds `field-is` on its type.
    if (p.field === SYSTEM_IDS.typeField && p.value.t === "ref" && tags.includes(p.value.v)) {
      continue;
    }
    if (!props.some((q) => q.field === p.field && sameValue(q.value, p.value))) {
      props.push({ field: p.field, value: p.value });
    }
  }
  const [parent, another] = parents;
  return { tags, props, parent: another === undefined ? (parent ?? null) : null };
}

/**
 * The `conditions` a node just made among `nodes` does not hold, in their
 * canonical form: none, and it is a row where they are asked. What a write
 * cannot choose for a person is here (a choice between values, a text it has
 * not got, a parent it was not put under), and what a new node holds as it
 * is, "is not Done" say, is not.
 */
export function unheld(
  conditions: readonly NarrowingCondition[],
  made: KbNode,
  nodes: ConditionGraph,
): NarrowingCondition[] {
  return canonicalConditions(conditions).filter((c) => !conditionsMatcher([c], nodes)(made));
}
