/**
 * What the engine asks of the graph it answers over: its facts, each
 * attribute a relation between entities and values. A host implements
 * {@link Facts} over whatever holds them, and nothing else of the host is
 * known here.
 *
 * And the two ways a query names a thing the host did not state so: an
 * attribute from its other end, and an entity by a lookup ref.
 */
import { totalOrder, type Entity, type Value } from "./values.ts";

/**
 * One attribute. A value is a text, a number, a boolean, another entity, or a
 * vector of these, and is listed once per entity, however often the host
 * states it.
 */
interface Holding {
  /** The values `e` holds, in the order the host states them. */
  of(e: Entity): readonly Value[];
  /**
   * Who holds `v`. Entities come in no order, here and below: what is made
   * of them is put in order where it is whole (`rows.ts`, {@link endsIn}).
   */
  holding(v: Value): Iterable<Entity>;
  /** Everyone who holds a value. */
  all(): Iterable<Entity>;
  /** {@link all}, with the values. */
  scan(): Iterable<readonly [Entity, readonly Value[]]>;
  /** About how many entities hold a value: what a plan is chosen by, never what it answers. */
  size(): number;
  /** About how many entities hold one given value. */
  sharing(): number;
}

/** An attribute every entity holds exactly one value of, as its id. */
export interface OneEach extends Holding {
  one(e: Entity): Value;
}

/** Any other attribute. */
export interface AnyEach extends Holding {
  readonly one: null;
  /** Whether an entity holds at most one value: a pull then gives the value, and else a list. */
  readonly single: boolean;
}

export type Relation = OneEach | AnyEach;

export interface Facts {
  /** The attribute that names an entity: every entity holds one value of it, its {@link Entity.id}. */
  readonly id: string;
  /** How many entities there are. */
  readonly size: number;
  /** The relation of `attr`; one nobody holds a value of, where the host knows no such attribute. */
  relation(attr: string): Relation;
  /** Every attribute the graph may hold a fact of, each once: what a query with a variable attribute ranges over. */
  attributes(): readonly string[];
  /** The attributes `e` may hold a fact of: what a pull of everything reads. */
  attributesOf(e: Entity): readonly string[];
}

/** A fact a change added or retracted, or whose place among its entity's values it changed. */
export interface ChangedFact {
  readonly e: Entity;
  readonly v: Value;
}

/** `:a/_b` is `:a/b` from its other end; null for an attribute named as it is stated. */
export function reversed(attr: string): string | null {
  // A name that starts with two of them is the attribute's own.
  const [, space = "", name] = /^(.*\/)_([^_].*)$/.exec(attr) ?? [];
  return name === undefined ? null : space + name;
}

/** An attribute as a query names it: what an entity holds of it, and whether that is at most one value. */
interface End {
  readonly of: (e: Entity) => readonly Value[];
  readonly single: boolean;
}

/** Each attribute of a graph from the end its name says. */
export type Ends = (attr: string) => End;

/** The {@link Ends} of `facts`; from its other end, what an entity holds is who holds it, by id, but for those `leftOut`. */
export function endsIn(facts: Facts, leftOut: ReadonlySet<Entity>): Ends {
  const ends = new Map<string, End>();
  return (attr) => {
    let end = ends.get(attr);
    if (end === undefined) {
      const stated = reversed(attr);
      const relation = facts.relation(stated ?? attr);
      end =
        stated === null
          ? { of: (e) => relation.of(e), single: relation.one !== null || relation.single }
          : {
              of: (e) =>
                Array.from(relation.holding(e))
                  .filter((each) => !leftOut.has(each))
                  .toSorted(totalOrder),
              single: false,
            };
      ends.set(attr, end);
    }
    return end;
  };
}

/** The id a lookup ref, `[:node/id "x"]` where the graph's {@link Facts.id} is `:node/id`, names its entity by; undefined for any other value. */
export function idLookedUp(value: Value, facts: Facts): string | undefined {
  if (!Array.isArray(value) || value.length !== 2 || value[0] !== facts.id) return undefined;
  const id: unknown = value[1];
  return typeof id === "string" ? id : undefined;
}

/**
 * A lookup ref as the entity it names, or nothing when there is none; any
 * other value as it is. It reads the ids as a clause does, so what a run read
 * says when that entity is made or goes (`read-set.ts`).
 */
export function resolved(value: Value, facts: Facts): Value {
  const id = idLookedUp(value, facts);
  return id === undefined ? value : entityOf(id, facts);
}

/** The entity `id` names, if there is one. */
export function entityOf(id: string, facts: Facts): Entity | undefined {
  const [e] = facts.relation(facts.id).holding(id);
  return e;
}
