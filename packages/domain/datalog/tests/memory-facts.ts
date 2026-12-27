/**
 * The smallest host: a graph held as the list of its facts, and held again
 * when they change. The engine's own tests answer over it, so they show that
 * it needs nothing else.
 */
import {
  distinct,
  Entity,
  includes,
  sameValue,
  Standing,
  type ChangedFact,
  type Facts,
  type Relation,
  type StatedFact,
  type Value,
} from "@kb/datalog";

/** The attribute that names an entity in these tests. */
export const ID = ":node/id";

/** The entity `id` names, as a value: a lookup ref, as a query writes it. */
export const to = (id: string): readonly [string, string] => [ID, id];

/** What everyone who holds an attribute holds of it. */
type Held = ReadonlyMap<Entity, readonly Value[]>;

const NOBODY: Held = new Map();

export class MemoryFacts implements Facts {
  readonly id = ID;
  readonly #entities = new Map<string, Entity>();
  readonly #standing = new Standing<Entity>([]);
  readonly #single: ReadonlySet<string>;
  #held: ReadonlyMap<string, Held> = new Map();

  /** The facts of a graph, an id for each entity included; no entity holds two values of an attribute that is `single`. */
  constructor(facts: readonly StatedFact[], single: readonly string[] = []) {
    this.#single = new Set([ID, ...single]);
    this.restate(facts);
  }

  get size(): number {
    return this.#entities.size;
  }

  relation(attr: string): Relation {
    const held = this.#held.get(attr) ?? NOBODY;
    const holding = {
      of: (e: Entity) => held.get(e) ?? [],
      holding: (v: Value) => [...held].flatMap(([e, values]) => (includes(values, v) ? [e] : [])),
      all: () => held.keys(),
      scan: () => held,
      size: () => held.size,
      sharing: () => 1,
    };
    const single = this.#single.has(attr);
    return single && held.size === this.size
      ? { ...holding, one: (e: Entity) => held.get(e)?.[0] }
      : { ...holding, one: null, single };
  }

  attributes(): readonly string[] {
    return [...this.#held.keys()];
  }

  attributesOf(e: Entity): readonly string[] {
    return this.attributes().filter((attr) => this.#held.get(attr)?.has(e) === true);
  }

  /**
   * Hold `facts` instead. Answers what that changed, by attribute: each fact
   * added or taken away, and each whose place among its entity's values moved.
   */
  restate(facts: readonly StatedFact[]): ReadonlyMap<string, readonly ChangedFact[]> {
    const ids = new Set(facts.flatMap(([id, attr]) => (attr === ID ? [id] : [])));
    for (const e of [...this.#entities.values()].filter(({ id }) => !ids.has(id))) {
      this.#entities.delete(e.id);
      this.#standing.delete(e);
    }
    for (const id of ids) {
      if (this.#entities.has(id)) continue;
      const e = new Entity(id);
      this.#entities.set(id, e);
      this.#standing.add(e);
    }
    const before = this.#held;
    const now = new Map<string, Map<Entity, readonly Value[]>>();
    for (const [id, attr, value] of facts) {
      const holders = now.get(attr) ?? new Map<Entity, readonly Value[]>();
      const e = this.#named(id);
      now.set(attr, holders.set(e, distinct([...(holders.get(e) ?? []), this.#meant(value)])));
    }
    this.#held = now;
    return new Map(
      [...new Set([...before.keys(), ...now.keys()])].flatMap((attr) => {
        const moved = movedFacts(before.get(attr) ?? NOBODY, now.get(attr) ?? NOBODY);
        return moved.length === 0 ? [] : [[attr, moved] as const];
      }),
    );
  }

  /** `value` with each lookup ref in it the entity it names. */
  #meant(value: Value): Value {
    if (!Array.isArray(value)) return value;
    const [attr, id]: readonly Value[] = value;
    return attr === ID && typeof id === "string"
      ? this.#named(id)
      : value.map((each) => this.#meant(each));
  }

  #named(id: string): Entity {
    const e = this.#entities.get(id);
    if (e === undefined) throw new Error(`a fact names '${id}', which has no fact of ${ID}`);
    return e;
  }
}

function movedFacts(before: Held, now: Held): ChangedFact[] {
  return [...new Set([...before.keys(), ...now.keys()])].flatMap((e) => {
    const [was, is] = [before.get(e) ?? [], now.get(e) ?? []];
    return distinct([...was, ...is])
      .filter((v) => placeIn(was, v) !== placeIn(is, v))
      .map((v) => ({ e, v }));
  });
}

const placeIn = (values: readonly Value[], v: Value): number =>
  values.findIndex((each) => sameValue(each, v));
