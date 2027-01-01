/**
 * The hand a picture is drawn by. What is lit, and by what, is the picture's
 * own; the hand decides how a light ends, and what the inks are mixed from.
 * A painter lets a light turn slowly and lays washes; a cel artist cuts it
 * clean, keeps to a light tone and a strong one, draws a line round things
 * and a thin bright seam where the two tones meet; a pixel artist cuts it
 * too, and leaves the washes to be broken into dots of the colours there are
 * (`pixels.ts`). Every picture of the family asks its hand wherever a light
 * falls off, so one scene is drawn three ways and lit once.
 */
import { floor, fwidth, max, smoothstep } from "three/tsl";
import { DRAWN_VARIANTS } from "@kb/backdrops";
import type { TslNode } from "@kb/scene-gpu";
import type { Ink } from "./day";
import { hueToward, inkThat, looksOf, type XYZ } from "./ink";

type F = TslNode<"float">;

export interface Hand {
  /** From none at `low` to whole at `high` (which may be the lesser of the two): turned softly, or cut halfway. */
  readonly turn: (low: number, high: number, at: F) => F;
  /** A slow change from 0 to 1: a wash, or that many steps of flat tone. */
  readonly wash: (at: F, steps: number) => F;
  /** How wide the line round a thing is, in hundredths of the picture's height; 0, none. */
  readonly line: number;
  /** How much of a thing's small shapes its light is drawn from, against its whole: a cel keeps to the large ones. */
  readonly small: number;
  /** Whether a seam of colour runs where the light meets the shade. */
  readonly seam: boolean;
  /** How a bright light is drawn: with rays, as a lens spreads it, or as a star of four points. */
  readonly star: "rays" | "points";
  /** The day's ink as this hand mixes it. */
  readonly mixed: (name: Ink, ink: XYZ) => XYZ;
}

const edge = (at: F): F => max(fwidth(at).mul(0.75), 1e-5);

/** A clean edge where `at` passes halfway from `low` to `high`, one pixel soft. */
function cut(low: number, high: number, at: F): F {
  const here = at.toVar();
  const soft = edge(here).toVar();
  const on = smoothstep(soft.negate(), soft, here.sub((low + high) / 2));
  return low < high ? on : on.oneMinus();
}

/** So many equal steps, each edge one pixel soft. */
function stepped(at: F, steps: number): F {
  const scaled = at.mul(steps).toVar();
  const soft = edge(scaled).min(0.5).toVar();
  const under = floor(scaled).toVar();
  return under.add(smoothstep(soft.negate(), soft, scaled.sub(under).sub(0.5))).div(steps);
}

/** A soft turn, whoever draws it. */
export const turned = (low: number, high: number, at: F): F =>
  low < high ? smoothstep(low, high, at) : smoothstep(high, low, at).oneMinus();

/** Where a cel's two families of hue are drawn to (degrees): its blues toward ultramarine, its warm ones toward rose. */
const ULTRAMARINE = 277;
const ROSE = 352;

/** What a cel does to each of the day's inks: how light it goes, how much stronger, and how far its hue is drawn. */
const CEL: Record<
  Ink,
  { readonly light: (v: number) => number; readonly strong: number; readonly drawn: number }
> = {
  zenith: { light: (v) => v * 0.8, strong: 1.3, drawn: 0.6 },
  middle: { light: (v) => v * 0.93, strong: 1.3, drawn: 0.45 },
  horizon: { light: (v) => v * 0.99, strong: 1.25, drawn: 0.4 },
  sunlight: { light: (v) => v + (1 - v) * 0.4, strong: 0.8, drawn: 0.1 },
  lit: { light: (v) => v + (1 - v) * 0.55, strong: 0.75, drawn: 0.3 },
  body: { light: (v) => v * 0.9, strong: 1.7, drawn: 0.6 },
  shade: { light: (v) => v * 0.78, strong: 1.7, drawn: 0.75 },
  edge: { light: (v) => v + (1 - v) * 0.7, strong: 0.8, drawn: 0.2 },
};

function celInk(name: Ink, ink: XYZ): XYZ {
  const { light, strong, hue } = looksOf(ink);
  const how = CEL[name];
  const warm = hue < 110 || hue > 320;
  return inkThat({
    light: how.light(light),
    strong: strong * how.strong,
    hue: hueToward(hue, warm ? ROSE : ULTRAMARINE, how.drawn * (warm ? 0.75 : 1)),
  });
}

const asIs = (_: Ink, ink: XYZ): XYZ => ink;

/** How a picture may be drawn: what a backdrop drawn by every hand declares as its variants. */
export type Medium = (typeof DRAWN_VARIANTS)[number]["id"];

export const HANDS = {
  /** Washes and soft turns, as a film's backgrounds are painted. */
  painted: {
    turn: turned,
    wash: (at) => at,
    line: 0,
    small: 1,
    seam: false,
    star: "rays",
    mixed: asIs,
  },
  /** Flat tones with clean edges, and a line round everything that stands in front. */
  cel: {
    turn: cut,
    wash: stepped,
    line: 0.26,
    small: 0.3,
    seam: true,
    star: "points",
    mixed: celInk,
  },
  /** Clean edges; its washes are left whole for the dots to break. */
  pixel: {
    turn: cut,
    wash: (at) => at,
    line: 0,
    small: 0.7,
    seam: false,
    star: "rays",
    mixed: asIs,
  },
} as const satisfies Record<Medium, Hand>;

/** The hand the page drew for this load; painted where it says none. */
export const mediumOf = (variant: string | null): Medium =>
  DRAWN_VARIANTS.find(({ id }) => id === variant)?.id ?? "painted";
