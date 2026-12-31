/**
 * An Astral sky's rare events, each kind on a clock of its own. Which kinds
 * there are, how rarely each comes and how long it lasts are the backdrop's
 * table; the clock is one.
 */
import type { Rng } from "../scene/rng";

/** How many stars a constellation drawing itself has at most: the sky's slots for it. */
export const CONSTELLATION_POINTS = 7;

/** How long between two of a kind (s, drawn in the range) and how long one lasts. */
interface Rarity {
  readonly gap: readonly [number, number];
  readonly lasts: number;
}

export type AmbientTable<K extends string> = Readonly<Record<K, Rarity>>;

/** One event under way: its kind, when it began, how long it lasts, its own draw (0–1) for where and which way. */
export interface Happening<K extends string = string> {
  readonly kind: K;
  readonly at: number;
  readonly lasts: number;
  readonly draw: number;
}

/** Each kind's event under way, if one is. */
export type UnderWay<K extends string> = Readonly<Partial<Record<K, Happening<K>>>>;

/** The sky's clock: each kind's next event drawn from its own stream. */
export interface Ambient<K extends string> {
  /** Advance to `time`; the events under way. */
  readonly at: (time: number) => UnderWay<K>;
}

export function ambient<K extends string>(
  table: AmbientTable<K>,
  stream: (name: string) => Rng,
  start: number,
): Ambient<K> {
  const kinds = Object.keys(table).filter((key): key is K => key in table);
  const streams = new Map(kinds.map((kind) => [kind, stream(`ambient.${kind}`)] as const));
  const gapOf = (kind: K): number => {
    const [low, high] = table[kind].gap;
    return streams.get(kind)?.range(low, high) ?? high;
  };
  // The first of each comes part of a gap in, so a load does not open with all of them at once.
  const next = new Map(
    kinds.map((kind) => [kind, start + gapOf(kind) * (streams.get(kind)?.range(0.15, 0.8) ?? 0.5)]),
  );
  const current = new Map<K, Happening<K>>();
  return {
    at: (time) => {
      const out: Partial<Record<K, Happening<K>>> = {};
      for (const kind of kinds) {
        const due = next.get(kind) ?? Infinity;
        if (time >= due) {
          const { lasts } = table[kind];
          current.set(kind, { kind, at: due, lasts, draw: streams.get(kind)?.next() ?? 0.5 });
          next.set(kind, due + lasts + gapOf(kind));
        }
        const on = current.get(kind);
        if (on !== undefined && time - on.at < on.lasts) out[kind] = on;
        else current.delete(kind);
      }
      return out;
    },
  };
}

/** How far through its life an event is, 0–1. */
export const lifeOf = (happening: Happening, time: number): number =>
  Math.min(1, Math.max(0, (time - happening.at) / happening.lasts));
