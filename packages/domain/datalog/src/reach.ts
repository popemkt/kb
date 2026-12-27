/**
 * `(reach ?from <edge> ?to [max])`: the nodes an edge leads to in one or more
 * hops, walked breadth first, so each is met at its fewest hops. An edge is
 * any attribute; a value of it that is no node (a dangling reference, a
 * scalar) is neither followed nor reached. A node reaches itself only by a
 * cycle.
 */
import type { Facts } from "./facts.ts";
import { Entity, type Value } from "./values.ts";

function walked(
  start: Entity,
  hops: number,
  onward: (e: Entity) => Iterable<Value>,
): ReadonlySet<Entity> {
  const met = new Set<Entity>();
  let ring: Entity[] = [start];
  for (let hop = 0; hop < hops && ring.length > 0; hop += 1) {
    const next: Entity[] = [];
    for (const e of ring) {
      for (const v of onward(e)) {
        if (!(v instanceof Entity) || met.has(v)) continue;
        met.add(v);
        next.push(v);
      }
    }
    ring = next;
  }
  return met;
}

/** What `map` holds for `key`, or what `make` answers, held from now on. */
function held<K, V>(map: Map<K, V>, key: K, make: () => V): V {
  let value = map.get(key);
  if (value === undefined) map.set(key, (value = make()));
  return value;
}

/** Which end of a clause a walk starts at: what `from` leads to, or what leads to `to`. */
export type End = "from" | "to";

/** The nodes met from the one it starts at. */
type Walk = (start: Entity) => ReadonlySet<Entity>;

/** The walks of one run, each made once, whoever asks for it. */
export class Walks {
  readonly #facts: Facts;
  readonly #made = new Map<string, Walk>();

  constructor(facts: Facts) {
    this.#facts = facts;
  }

  /** The walk along `edge` within `hops` that starts at its `end`. */
  along(edge: string, hops: number, end: End): Walk {
    return held(this.#made, `${edge} ${hops} ${end}`, () => {
      const relation = this.#facts.relation(edge);
      const onward = (e: Entity) => (end === "from" ? relation.of(e) : relation.holding(e));
      const met = new Map<Entity, ReadonlySet<Entity>>();
      return (start) => held(met, start, () => walked(start, hops, onward));
    });
  }
}
