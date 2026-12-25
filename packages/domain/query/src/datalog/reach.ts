/**
 * `(reach ?from <edge> ?to [max])`: the nodes an edge leads to in one or more
 * hops, walked breadth first, so each is met at its fewest hops. An edge is
 * any attribute; a value of it that is no node (a dangling reference, a
 * scalar) is neither followed nor reached. A node reaches itself only by a
 * cycle.
 */
import type { Relation } from "./facts.ts";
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

/** The nodes `from` reaches along `edge` within `hops`. */
export function reached(edge: Relation, from: Entity, hops: number): ReadonlySet<Entity> {
  return walked(from, hops, (e) => edge.of(e));
}

/** The nodes that reach `to` along `edge` within `hops`. */
export function reaching(edge: Relation, to: Entity, hops: number): ReadonlySet<Entity> {
  return walked(to, hops, (e) => edge.holding(e));
}
