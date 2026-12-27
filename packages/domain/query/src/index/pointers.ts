/** Nothing points here. */
const NONE: ReadonlySet<string> = new Set();

/**
 * Who points at what, kept both ways, so that what a source pointed at can be
 * taken back without asking the graph what it was: a memo's key and the ids
 * its reading looked up, or a node and the keys it asked about.
 */
export class Pointers {
  readonly #targets = new Map<string, Set<string>>();
  readonly #sources = new Map<string, Set<string>>();

  /** `source` points at `target` too. */
  add(source: string, target: string): void {
    put(this.#targets, source, target);
    put(this.#sources, target, source);
  }

  /** `source` points at nothing. Safe while {@link at} is walked: a set gives what is left of it. */
  drop(source: string): void {
    for (const target of this.#targets.get(source) ?? NONE) {
      const sources = this.#sources.get(target);
      sources?.delete(source);
      if (sources?.size === 0) this.#sources.delete(target);
    }
    this.#targets.delete(source);
  }

  /** Who points at `target`. */
  at(target: string): ReadonlySet<string> {
    return this.#sources.get(target) ?? NONE;
  }
}

function put(sets: Map<string, Set<string>>, key: string, value: string): void {
  const held = sets.get(key);
  if (held === undefined) sets.set(key, new Set([value]));
  else held.add(value);
}
