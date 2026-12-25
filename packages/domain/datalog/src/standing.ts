/**
 * The order of a host's entities: each numbered by where its id stands among
 * them all (`Entity.standing`), kept as they come and go. Two entities are
 * then put in order without reading their ids, which would be most of what an
 * answer's order costs.
 */
import { sorted, type Entity } from "./values.ts";

/** The numbers left between two neighbours: new ids mostly come one after another, in one place. */
const ROOM = 2 ** 12;

const byId = (a: Entity, b: Entity): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Iterates its entities by id. */
export class Standing<E extends Entity> {
  readonly #entities: E[];

  constructor(entities: Iterable<E>) {
    this.#entities = sorted([...entities], byId);
    this.#number();
  }

  [Symbol.iterator](): Iterator<E> {
    return this.#entities.values();
  }

  /** `e` takes a number between its neighbours'; all are numbered again when there is none left there. */
  add(e: E): void {
    const at = this.#at(e.id);
    const before = this.#entities[at - 1]?.standing ?? 0;
    const after = this.#entities[at]?.standing ?? Infinity;
    e.standing = before + Math.min(1, (after - before) / 2);
    this.#entities.splice(at, 0, e);
    if (e.standing <= before || e.standing >= after) this.#number();
  }

  delete(e: E): void {
    this.#entities.splice(this.#at(e.id), 1);
  }

  #number(): void {
    for (const [i, e] of this.#entities.entries()) e.standing = (i + 1) * ROOM;
  }

  /** How many ids come before `id`. */
  #at(id: string): number {
    let [from, to] = [0, this.#entities.length];
    while (from < to) {
      const at = (from + to) >> 1;
      const e = this.#entities[at];
      if (e !== undefined && e.id < id) from = at + 1;
      else to = at;
    }
    return from;
  }
}
