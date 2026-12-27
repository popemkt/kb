/**
 * `(reach ?from <edge> ?to [max])`: the nodes an edge leads to in one or more
 * hops, walked breadth first, so each is met at its fewest hops. An edge is
 * any attribute; a value of it that is no node (a dangling reference, a
 * scalar) is neither followed nor reached. A node reaches itself only by a
 * cycle.
 */
import type { ChangedFact, Facts } from "./facts.ts";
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

/** A way to walk: along an edge, within so many hops, from one end of it. */
interface Way {
  readonly edge: string;
  readonly hops: number;
  readonly end: End;
}

/** How many walks are kept, the one asked for longest ago forgotten first. */
const KEPT_WALKS = 64;

/** How many nodes they may hold together; the last one asked for is kept whatever it holds. */
const KEPT_NODES = 200_000;

/**
 * The walks runs took from the nodes their queries name, kept for the runs
 * after them. A walk goes on from the node it starts at and from each it
 * meets, so it stands until an edge of one of these changes: whoever keeps
 * them says each change of the graph ({@link follow}).
 */
export class KeptWalks {
  /** Last asked for first. */
  #kept: readonly (Way & { readonly start: Entity; readonly met: ReadonlySet<Entity> })[] = [];

  /** The walks kept of one way, by the node each starts at. */
  along({ edge, hops, end }: Way): Map<Entity, ReadonlySet<Entity>> {
    return new Map(
      this.#kept.flatMap((walk) =>
        walk.edge === edge && walk.hops === hops && walk.end === end
          ? [[walk.start, walk.met] as const]
          : [],
      ),
    );
  }

  /** Keep what a walk met, or keep it for longer. */
  keep(way: Way, start: Entity, met: ReadonlySet<Entity>): void {
    const others = this.#kept.filter((walk) => walk.met !== met).slice(0, KEPT_WALKS - 1);
    let nodes = met.size;
    const kept = others.filter((walk) => {
      nodes += walk.met.size;
      return nodes <= KEPT_NODES;
    });
    this.#kept = [{ ...way, start, met }, ...kept];
  }

  /** Forget each walk that a change of the graph's facts, by attribute, can have led elsewhere. */
  follow(changed: ReadonlyMap<string, readonly ChangedFact[]>): void {
    this.#kept = this.#kept.filter(({ edge, end, start, met }) => {
      const from: ReadonlySet<Value> = met;
      return !(changed.get(edge) ?? []).some((fact) => {
        const at = end === "from" ? fact.e : fact.v;
        return at === start || from.has(at);
      });
    });
  }
}

/** The walks of one run, each made once, whoever asks for it. */
export class Walks {
  readonly #facts: Facts;
  readonly #kept: KeptWalks;
  readonly #made = new Map<string, Walk>();

  constructor(facts: Facts, kept: KeptWalks) {
    this.#facts = facts;
    this.#kept = kept;
  }

  /** The walk along `edge` within `hops` that starts at its `end`. */
  along(edge: string, hops: number, end: End): Walk {
    return held(this.#made, `${edge} ${hops} ${end}`, () => {
      const relation = this.#facts.relation(edge);
      const onward = (e: Entity) => (end === "from" ? relation.of(e) : relation.holding(e));
      const met = this.#kept.along({ edge, hops, end });
      return (start) => held(met, start, () => walked(start, hops, onward));
    });
  }

  /** The nodes met along `edge` within `hops` from `start`, a node the query names, so a later run asks for them again. */
  named(edge: string, hops: number, end: End, start: Entity): ReadonlySet<Entity> {
    const met = this.along(edge, hops, end)(start);
    this.#kept.keep({ edge, hops, end }, start, met);
    return met;
  }
}
