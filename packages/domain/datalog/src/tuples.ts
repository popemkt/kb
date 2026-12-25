/**
 * Tuples of values, told apart by what they hold: two tuples of the same
 * scalars, the same nodes and collections of the same values are one. What
 * makes an answer a set, and what a plan remembers a binding by.
 */
import { isCollection, itemsOf, kindOf, type Value } from "./values.ts";

/** Above any count of distinct values a run can hold, so a pair of ids is one safe integer. */
const RADIX = 2 ** 26;

/** A number for each distinct tuple met. */
class TupleIds {
  readonly #values = new Map<Value, number>();
  readonly #collections = new Map<string, number>();
  readonly #pairs = new Map<number, number>();
  #next = 1;

  /** The number of the tuple of `frame`'s `slots`. */
  of(frame: readonly Value[], slots: readonly number[]): number {
    let key = 0;
    for (const slot of slots) {
      const id = this.#idOf(frame[slot]);
      key = key === 0 ? id : this.#idIn(this.#pairs, key * RADIX + id);
    }
    return key;
  }

  clear(): void {
    this.#values.clear();
    this.#collections.clear();
    this.#pairs.clear();
    this.#next = 1;
  }

  #idOf(value: Value): number {
    if (!isCollection(value)) return this.#idIn(this.#values, value);
    const items = itemsOf(value).map((item) => this.#idOf(item));
    return this.#idIn(this.#collections, `${kindOf(value)} ${items.join(" ")}`);
  }

  #idIn<K>(ids: Map<K, number>, key: K): number {
    let id = ids.get(key);
    if (id === undefined) {
      id = this.#next;
      this.#next += 1;
      ids.set(key, id);
    }
    return id;
  }
}

/** The tuples met so far. */
export class TupleSet {
  readonly #ids = new TupleIds();
  readonly #met = new Set<number>();

  /** Whether the tuple of `frame`'s `slots` is met for the first time. */
  add(frame: readonly Value[], slots: readonly number[]): boolean {
    const had = this.#met.size;
    this.#met.add(this.#ids.of(frame, slots));
    return this.#met.size > had;
  }

  clear(): void {
    if (this.#met.size === 0) return;
    this.#ids.clear();
    this.#met.clear();
  }
}

/** Something held for each tuple. */
export class TupleMap<T> {
  readonly #ids = new TupleIds();
  readonly #held = new Map<number, T>();

  /** What is held for the tuple of `frame`'s `slots`, or what `make` answers, held from now on. */
  get(frame: readonly Value[], slots: readonly number[], make: () => T): T {
    const key = this.#ids.of(frame, slots);
    const held = this.#held.get(key);
    if (held !== undefined) return held;
    const made = make();
    this.#held.set(key, made);
    return made;
  }

  clear(): void {
    if (this.#held.size === 0) return;
    this.#ids.clear();
    this.#held.clear();
  }
}
