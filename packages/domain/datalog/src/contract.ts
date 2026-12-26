/**
 * What a host promises of the facts it gives the engine (`facts.ts`), checked
 * against the facts it says it holds. Every host's own tests run it: the
 * engine is not to notice which one it answers over.
 */
import { resolved, type Facts } from "./facts.ts";
import { distinct, Entity, includes, sameValue, textOf, type Value } from "./values.ts";

/**
 * A fact, as `[entity, attribute, value]`: the entity by its id, and a value
 * as a query writes it, another entity by a lookup ref, `[":node/id", "x"]`.
 */
export type StatedFact = readonly [id: string, attr: string, value: Value];

/** An attribute no host has. */
const NOBODY_HOLDS = ":no/such";

/** Values no host holds: a text, a number and a vector. */
const HELD_BY_NOBODY: readonly Value[] = ["\u0000 held by nobody", 0.123456789, [[[]]]];

/**
 * Each promise `facts` break, in words; none when they keep them all. `stated`
 * is every fact they hold, those of one entity and attribute in the order the
 * host states them. The identity attribute is stated like any other, so every
 * entity has a fact.
 */
export function brokenPromises(facts: Facts, stated: readonly StatedFact[]): string[] {
  const broken: string[] = [];
  const promise = (kept: boolean, what: string): void => {
    if (!kept) broken.push(what);
  };
  const entities = [...facts.relation(facts.id).all()].toSorted((a, b) => a.standing - b.standing);
  const byId = new Map(entities.map((e) => [e.id, e]));
  const inOrder = [...new Set(stated.map(([id]) => id))].toSorted();
  promise(
    sameValue(
      entities.map((e) => e.id),
      inOrder,
    ) && entities.every((e, i) => e.standing < (entities[i + 1]?.standing ?? Infinity)),
    "every entity is an object of its own, and they stand by id in code unit order",
  );
  promise(facts.size === byId.size, "size is how many entities there are");

  const meant = (value: Value): Value => {
    const each = resolved(value, facts);
    return Array.isArray(each) ? each.map(meant) : each;
  };
  const held = new Map<string, Map<Entity, Value[]>>([[NOBODY_HOLDS, new Map()]]);
  for (const [id, attr, value] of stated) {
    const e = byId.get(id);
    if (e === undefined) continue;
    const holders = held.get(attr) ?? new Map<Entity, Value[]>();
    held.set(attr, holders.set(e, [...(holders.get(e) ?? []), meant(value)]));
  }
  const values = distinct([...entities, ...stated.map(([, , v]) => meant(v)), ...HELD_BY_NOBODY]);
  promise(
    values.every(canBeStated),
    "a value is a text, a number, a boolean, an entity, or a vector of these",
  );
  const ranged = facts.attributes();
  promise(new Set(ranged).size === ranged.length, "attributes names each once");
  for (const [attr, holders] of held) {
    const relation = facts.relation(attr);
    const wrong = (what: string): string => `${attr}: ${what}`;
    const valuesOf = (e: Entity): readonly Value[] => distinct(holders.get(e) ?? []);
    for (const e of entities) {
      promise(
        sameValue(relation.of(e), valuesOf(e)),
        wrong(`of(${e.id}) is each value it states, once, in the order it states them`),
      );
      promise(
        !holders.has(e) || facts.attributesOf(e).includes(attr),
        wrong(`attributesOf(${e.id}) names it`),
      );
    }
    promise(
      isEachOf(relation.all(), [...holders.keys()]),
      wrong("all is everyone who holds a value, once"),
    );
    const scanned = [...relation.scan()];
    promise(
      isEachOf(
        scanned.map(([e]) => e),
        [...holders.keys()],
      ) && scanned.every(([e, each]) => sameValue(each, valuesOf(e))),
      wrong("scan is all, each with its values"),
    );
    for (const v of values) {
      const who = [...holders.keys()].filter((e) => includes(valuesOf(e), v));
      promise(
        isEachOf(relation.holding(v), who),
        wrong(`holding(${textOf(v)}) is everyone who holds it, once`),
      );
    }
    promise(holders.size === 0 || ranged.includes(attr), wrong("attributes names it"));
    for (const [name, about] of [
      ["size", relation.size()],
      ["sharing", relation.sharing()],
    ] as const)
      promise(Number.isFinite(about) && about >= 0, wrong(`${name} is a number to plan by`));
    if (relation.one === null)
      promise(
        !relation.single || entities.every((e) => valuesOf(e).length <= 1),
        wrong("no entity holds two values of an attribute that is single"),
      );
    else
      for (const e of entities)
        promise(
          valuesOf(e).length === 1 && sameValue(relation.one(e), valuesOf(e)[0]),
          wrong(`one(${e.id}) is the one value it holds`),
        );
  }
  return broken;
}

/** Whether a host may state `v`. A set or a map is none: the engine alone makes one, what it holds in order. */
function canBeStated(v: Value): boolean {
  if (Array.isArray(v)) return v.every(canBeStated);
  return v instanceof Entity || ["string", "number", "boolean"].includes(typeof v);
}

/** Whether `found` are `who`, each once, in any order. */
function isEachOf(found: Iterable<Entity>, who: readonly Entity[]): boolean {
  const listed = [...found];
  return listed.length === who.length && who.every((e) => listed.includes(e));
}
