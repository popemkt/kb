/**
 * Light trails, as the CPU holds them. Everything is in the hero's own
 * units (frame heights from the burn, y up, at the hero's scale), so a wider
 * frame shows more of every trail and never a larger one.
 *
 * - **A trail** (`paths.ts`) is a path (a cubic B-spline, so it bends without a
 *   kink), how far its strands stand apart along it (`open`), its colour
 *   temperature along it (`tone`: blue, through white, to gold) and where it
 *   is lit. At a **throat** its strands run together and burn: the light
 *   that was spread over the trail crosses one point.
 * - **A strand** winds about its trail's path on a turning circle, so the
 *   strands of one trail cross, come forward and go behind as they pass a
 *   throat. It is a few **fibres**: a principal line and finer ones beside
 *   it, each exposed over a stretch of its own (`from`, `to`), so lines
 *   begin and end all along the sweep. A few strands are showers instead:
 *   **motes**, bodies with a mass, strewn beside a trail (`motes.ts`).
 * - **A veil** is the sheet of soft light a strand drew sideways: an edge on
 *   the trail, and a falling off to one side of it.
 *
 * Strands are listed in the order they matter, so fewer of them (the owner's
 * strands knob) is the same picture drawn with less.
 *
 * Pure, so the paths and the layout are tested without a GPU.
 */
import { LIGHT_TRAILS } from "@kb/backdrops";
import { knobValue, type KnobValues } from "@kb/model";
import { TAU, smoothstep } from "../scene/math";
import type { Rng } from "../scene/rng";
import type { Variation } from "../scene/seed";
import { TRAILS, type Pairs, type Trail, type TrailName } from "./paths";

/** How many strands a scene lays out: the most the owner's knob shows. */
export const STRANDS = LIGHT_TRAILS.strands.max;

/** `along` at `x`: each value eased into the next, held past either end. */
export function at(along: Pairs, x: number): number {
  let before = along[0];
  if (before === undefined) return 0;
  if (x <= before[0]) return before[1];
  for (const next of along) {
    if (x < next[0]) return before[1] + (next[1] - before[1]) * smoothstep(before[0], next[0], x);
    before = next;
  }
  return before[1];
}

const bell = (x: number): number => Math.exp(-x * x);

/** How far a trail's strands stand from its path at `x`: drawn in at each throat. */
export function openAt(trail: Trail, x: number): number {
  let open = at(trail.open, x);
  for (const { x: from, reach, waist } of trail.throats) {
    // A hyperbola's waist: the strands run straight through, never pinched to a point.
    const u = (x - from) / reach;
    const gathered = Math.sqrt((waist * waist + u * u) / (1 + u * u));
    open *= gathered;
  }
  return open;
}

/** How far a trail's strands have turned about its path at `x`, arc length `s`: half a turn more through each throat. */
export const turnAt = (trail: Trail, x: number, s: number): number =>
  trail.throats.reduce(
    (sum, throat) => sum + 1.1 * Math.tanh((x - throat.x) / (throat.reach * 0.5)),
    trail.twist * s,
  );

/** How hot a trail burns at `x`, 1 at the hero's burn: it gathers fast on the way in and cools slowly on the way out. */
export const heatAt = (trail: Trail, x: number): number =>
  trail.throats.reduce((sum, { x: from, reach, heat }) => {
    const u = (x - from) / reach;
    const struck = bell(u / 0.36);
    return sum + heat * (u < 0 ? struck : struck * 0.5 + bell(u / 0.95) * 0.5);
  }, 0);

/** A trail's path, sampled: what its geometry is made of. */
export interface TrailSample {
  readonly x: number;
  readonly y: number;
  /** The unit normal, to the left of the way the light runs (up, for one that runs right). */
  readonly nx: number;
  readonly ny: number;
  /** Arc length from where the trail passes nearest the burn, or its own first throat. */
  readonly s: number;
}

/** Points sampled between two controls: a chord then turns by a degree or so at most. */
const STEPS = 22;

const basis = (a: number, b: number, c: number, d: number, t: number): number =>
  ((1 - t) ** 3 * a +
    (3 * t ** 3 - 6 * t * t + 4) * b +
    (-3 * t ** 3 + 3 * t * t + 3 * t + 1) * c +
    t ** 3 * d) /
  6;
const slope = (a: number, b: number, c: number, d: number, t: number): number =>
  (-((1 - t) ** 2) * a + (3 * t * t - 4 * t) * b + (-3 * t * t + 2 * t + 1) * c + t * t * d) / 2;

/** `trail`'s path as evenly bending samples, its arc length counted from `x = 0`, or its start where it never gets there. */
export function samplePath(trail: Trail): readonly TrailSample[] {
  const { path } = trail;
  const points: { x: number; y: number; nx: number; ny: number; s: number }[] = [];
  let s = 0;
  let from = 0;
  let nearest = Infinity;
  for (let i = 0; i + 3 < path.length; i++) {
    const [a, b, c, d] = path.slice(i, i + 4);
    if (a === undefined || b === undefined || c === undefined || d === undefined) continue;
    const steps = i + 4 === path.length ? STEPS : STEPS - 1;
    for (let k = 0; k <= steps; k++) {
      const t = k / STEPS;
      const x = basis(a[0], b[0], c[0], d[0], t);
      const y = basis(a[1], b[1], c[1], d[1], t);
      const dx = slope(a[0], b[0], c[0], d[0], t);
      const dy = slope(a[1], b[1], c[1], d[1], t);
      const length = Math.hypot(dx, dy);
      const last = points.at(-1);
      if (last !== undefined) s += Math.hypot(x - last.x, y - last.y);
      const away = Math.abs(x);
      if (away < nearest) {
        nearest = away;
        from = s;
      }
      points.push({ x, y, nx: -dy / length, ny: dx / length, s });
    }
  }
  return points.map((p) => ({ ...p, s: p.s - from }));
}

/** One line of light on a trail. Lengths along it are arc lengths, hero units. */
export interface Fibre {
  readonly trail: TrailName;
  /** Its place on the turning circle: radius (shares of the trail's opening), angle, and how fast it turns (rad/s). */
  readonly rho: number;
  readonly theta: number;
  readonly spin: number;
  readonly depth: number;
  /** Its half width when in focus (CSS pixels), the light it carries, and how far its colour leans off its trail's. */
  readonly width: number;
  readonly light: number;
  readonly tone: number;
  readonly phase: number;
  /** The stretch it was exposed over, and how gradually it begins and ends. */
  readonly from: number;
  readonly to: number;
  readonly fade: number;
  /** The light still running along it: how far apart its packets are, how fast, how strong. */
  readonly packets: readonly [apart: number, speed: number, strength: number];
}

/** A mote of light: a body with a mass, at home beside a trail and carried along with its light. */
export interface Mote {
  readonly trail: TrailName;
  /** Where its home starts along the trail (arc length), and how fast it goes. */
  readonly start: number;
  readonly pace: number;
  readonly rho: number;
  readonly theta: number;
  readonly spin: number;
  readonly depth: number;
  readonly width: number;
  readonly light: number;
  readonly tone: number;
  readonly phase: number;
  /** The light of its file, which it catches when it is thrown. */
  readonly dust: number;
  /** How much longer than it is wide it was drawn. */
  readonly drawn: number;
  readonly mass: number;
}

/** What the owner's strands knob counts: a sheaf of rays, or a shower of motes. */
export interface Strand {
  readonly fibres: readonly Fibre[];
  readonly motes: readonly Mote[];
}

interface StrandPlan {
  readonly trail: TrailName;
  /** Its principal line's light, the radius it winds at, and how many finer fibres it has beside it. */
  readonly light: number;
  readonly rho: number;
  readonly fine: number;
  readonly width?: number;
  /** The stretch it was exposed over; its whole trail where it says nothing. */
  readonly over?: readonly [from: number, to: number];
}

interface ShowerPlan {
  readonly trail: TrailName;
  /** How wide it is strewn (shares of the trail's opening), and in how many files. */
  readonly rho: number;
  readonly files: number;
}

/** The strands, those the picture is built on first. */
const PLAN: readonly (StrandPlan | ShowerPlan)[] = [
  { trail: "main", light: 1.5, rho: 0.1, fine: 4 },
  { trail: "second", light: 1.05, rho: 0.12, fine: 3 },
  { trail: "indigo", light: 0.8, rho: 0.15, fine: 3 },
  { trail: "silver", light: 0.5, rho: 0.3, fine: 2 },
  { trail: "arc", light: 0.5, rho: 0.3, fine: 3 },
  { trail: "main", light: 0.62, rho: 1, fine: 4, over: [-1.4, 1.1] },
  { trail: "main", rho: 5, files: 5 },
  { trail: "lance", light: 0.5, rho: 0.3, fine: 2 },
  { trail: "crown", light: 0.36, rho: 0.4, fine: 2 },
  { trail: "main", light: 0.5, rho: 0.8, fine: 4, over: [-0.5, 1.5] },
  { trail: "second", light: 0.42, rho: 1, fine: 3 },
  { trail: "arch", light: 0.36, rho: 0.4, fine: 2 },
  { trail: "crest", light: 0.3, rho: 0.9, fine: 4 },
  { trail: "indigo", light: 0.4, rho: 1, fine: 3 },
  { trail: "main", light: 0.4, rho: 1.15, fine: 3, over: [-2.6, 0.7] },
  { trail: "second", rho: 5, files: 5 },
  { trail: "second", light: 0.34, rho: 0.8, fine: 3, over: [0.2, 3.2] },
  { trail: "arc", light: 0.3, rho: 1, fine: 2 },
  { trail: "crest", light: 0.24, rho: 1.1, fine: 4, over: [-1.6, 1.2] },
  { trail: "silver", light: 0.24, rho: 1.4, fine: 2 },
  { trail: "main", light: 0.34, rho: 1.3, fine: 3, over: [-0.2, 2.2] },
  { trail: "indigo", light: 0.3, rho: 1.3, fine: 2 },
  { trail: "crown", light: 0.26, rho: 1.1, fine: 2 },
  { trail: "lance", rho: 6, files: 4 },
  { trail: "crest", light: 0.2, rho: 0.6, fine: 3 },
];

/** A trail's whole length, for a line exposed all along it. */
const WHOLE = 20;

/** Half the stretch of a trail its motes are strewn over: past any frame's side. */
export const STREWN = 6.4;

/** Motes strewn along a trail in a few files, as sparks fall: a few bright, most barely there. */
function showerOf({ trail, rho, files }: ShowerPlan, rng: Rng): Strand {
  const { depth } = TRAILS[trail];
  const motes = Array.from({ length: files }, () => {
    const file = {
      rho: rho * rng.range(0.25, 1),
      theta: rng.range(0, TAU),
      depth: depth + rng.range(-0.15, 0.3),
      width: rng.range(0.1, 0.42),
      light: rng.range(0.6, 1.4),
      tone: rng.range(-0.08, 0.16),
    };
    const apart = rng.range(0.06, 0.15);
    return Array.from({ length: Math.floor((2 * STREWN) / apart) }, (_, i): Mote => {
      const bright = rng.next();
      const drawn = rng.next();
      return {
        ...file,
        trail,
        start: -STREWN + (i + rng.range(0.1, 0.9)) * apart,
        pace: rng.range(0.012, 0.05),
        rho: file.rho * rng.range(0.8, 1.2),
        theta: file.theta + rng.range(-0.25, 0.25),
        spin: rng.range(-0.02, 0.02),
        // A few bright and most barely there: they show when something throws them.
        light: file.light * (smoothstep(0.4, 1, bright) ** 3 * 1.6 + 0.05),
        dust: file.light,
        phase: rng.next(),
        drawn: 1 + drawn * drawn * 0.9,
        mass: rng.range(0.55, 1.7),
      };
    });
  });
  return { fibres: [], motes: motes.flat() };
}

function strandOf(plan: StrandPlan, rng: Rng): Strand {
  const { depth } = TRAILS[plan.trail];
  const theta = rng.range(0, TAU);
  const spin = rng.range(0.03, 0.07) * (rng.chance(0.5) ? 1 : -1);
  const [from, to] = plan.over ?? [-WHOLE, WHOLE];
  const packets = (strength: number): Fibre["packets"] => [
    rng.range(2.2, 4.2),
    rng.range(0.34, 0.72),
    strength * rng.range(0.7, 1.2),
  ];
  const principal: Fibre = {
    trail: plan.trail,
    rho: plan.rho,
    theta,
    spin,
    depth,
    width: plan.width ?? 0.35,
    light: plan.light * rng.range(0.9, 1.1),
    tone: rng.range(-0.02, 0.02),
    phase: rng.next(),
    from: from + rng.range(-0.15, 0.15),
    to: to + rng.range(-0.15, 0.15),
    fade: rng.range(0.5, 0.9),
    packets: packets(0.55),
  };
  const fine = Array.from({ length: plan.fine }, (): Fibre => {
    const middle = rng.range(Math.max(-1.7, from), Math.min(2.2, to));
    const reach = rng.range(0.5, 1.5);
    return {
      ...principal,
      rho: Math.max(0.1, plan.rho + rng.range(-0.35, 0.55)),
      theta: theta + rng.range(-0.55, 0.55),
      depth: depth + rng.range(-0.05, 0.12),
      width: rng.range(0.05, 0.3),
      light: Math.max(plan.light, 0.3) * rng.range(0.1, 0.34),
      tone: rng.range(-0.08, 0.08),
      phase: rng.next(),
      from: Math.max(from, middle - reach),
      to: Math.min(to, middle + reach),
      fade: rng.range(0.35, 0.8),
      packets: packets(0.8),
    };
  });
  return { fibres: [principal, ...fine], motes: [] };
}

/** The strands as `rng` draws them, those that matter most first. */
export const layoutStrands = (rng: Rng): readonly Strand[] =>
  PLAN.map((plan) => ("files" in plan ? showerOf(plan, rng) : strandOf(plan, rng)));

/** A sheet of soft light on one side of a trail. */
export interface Veil {
  readonly trail: TrailName;
  /** Where its edge runs, shares of the trail's opening off the path, and which side it falls off to (1 above, -1 below). */
  readonly edge: number;
  readonly side: 1 | -1;
  /** How far it falls off (hero units), and the light it carries. */
  readonly width: number;
  readonly light: number;
  readonly tone: number;
  readonly from: number;
  readonly to: number;
  readonly fade: number;
  /** How finely it is brushed (streaks across it), and how strongly. */
  readonly brushed: readonly [streaks: number, strength: number];
}

const VEILS: readonly Veil[] = [
  // The great blue plume over the second trail, and the wedge that brightens as the silver one closes on it.
  {
    trail: "second",
    edge: 0,
    side: 1,
    width: 0.2,
    light: 0.34,
    tone: -0.04,
    from: -1.6,
    to: 0.95,
    fade: 0.7,
    brushed: [9, 0.75],
  },
  {
    trail: "second",
    edge: 0.4,
    side: -1,
    width: 0.12,
    light: 0.16,
    tone: 0,
    from: -0.6,
    to: 1.2,
    fade: 0.6,
    brushed: [7, 0.6],
  },
  {
    trail: "second",
    edge: 0,
    side: -1,
    width: 0.16,
    light: 0.11,
    tone: 0.08,
    from: 0.75,
    to: 2.4,
    fade: 0.5,
    brushed: [9, 0.7],
  },
  {
    trail: "second",
    edge: 0,
    side: 1,
    width: 0.3,
    light: 0.06,
    tone: 0.06,
    from: 0.8,
    to: 2.6,
    fade: 0.6,
    brushed: [6, 0.6],
  },
  // The hero's own air: cool about the burn, warm where it leaves.
  {
    trail: "main",
    edge: 0,
    side: 1,
    width: 0.1,
    light: 0.12,
    tone: -0.28,
    from: -1,
    to: 0.6,
    fade: 0.7,
    brushed: [8, 0.6],
  },
  {
    trail: "main",
    edge: 0,
    side: -1,
    width: 0.15,
    light: 0.2,
    tone: -0.36,
    from: -1.2,
    to: 0.85,
    fade: 0.95,
    brushed: [10, 0.7],
  },
  {
    trail: "main",
    edge: 0,
    side: 1,
    width: 0.1,
    light: 0.1,
    tone: 0.02,
    from: 0.25,
    to: 1.8,
    fade: 0.5,
    brushed: [8, 0.7],
  },
  // The ultramarine sheet that falls away under the indigo.
  {
    trail: "indigo",
    edge: 0,
    side: -1,
    width: 0.26,
    light: 0.66,
    tone: -0.36,
    from: 0.4,
    to: 1.7,
    fade: 0.55,
    brushed: [7, 0.55],
  },
  {
    trail: "indigo",
    edge: 0,
    side: 1,
    width: 0.1,
    light: 0.12,
    tone: -0.2,
    from: 0.1,
    to: 1.2,
    fade: 0.5,
    brushed: [7, 0.6],
  },
  {
    trail: "arc",
    edge: 0,
    side: 1,
    width: 0.2,
    light: 0.1,
    tone: 0,
    from: -1,
    to: 3,
    fade: 0.8,
    brushed: [8, 0.7],
  },
  {
    trail: "arc",
    edge: 0,
    side: -1,
    width: 0.1,
    light: 0.07,
    tone: 0.02,
    from: 0,
    to: 4,
    fade: 0.8,
    brushed: [6, 0.6],
  },
  {
    trail: "crown",
    edge: 0,
    side: 1,
    width: 0.2,
    light: 0.035,
    tone: -0.1,
    from: 0.3,
    to: 2.4,
    fade: 0.6,
    brushed: [6, 0.6],
  },
  {
    trail: "crest",
    edge: 0,
    side: -1,
    width: 0.19,
    light: 0.07,
    tone: -0.06,
    from: -20,
    to: 0.4,
    fade: 1,
    brushed: [6, 0.7],
  },
  {
    trail: "crest",
    edge: 0,
    side: 1,
    width: 0.3,
    light: 0.04,
    tone: -0.04,
    from: -20,
    to: 3,
    fade: 1,
    brushed: [5, 0.6],
  },
  {
    trail: "arch",
    edge: 0,
    side: -1,
    width: 0.2,
    light: 0.045,
    tone: -0.06,
    from: -0.3,
    to: 1.2,
    fade: 0.5,
    brushed: [6, 0.6],
  },
];

/** The veils, each a little wider or closer as the load draws it. */
export const layoutVeils = (vary: Variation): readonly Veil[] =>
  VEILS.map((veil, i) => ({ ...veil, width: veil.width * vary.range(`veil ${i}`, 0.85, 1.15) }));

/** What the owner's knobs set (DESIGN-UI.md → Page-head backdrops → Knobs). */
export type TrailsLook = {
  readonly [K in keyof typeof LIGHT_TRAILS]: (typeof LIGHT_TRAILS)[K]["default"] extends string
    ? string
    : number;
};

export const trailsLook = (knobs: KnobValues): TrailsLook => ({
  strands: knobValue(knobs, LIGHT_TRAILS.strands),
  fan: knobValue(knobs, LIGHT_TRAILS.fan),
  knot: knobValue(knobs, LIGHT_TRAILS.knot),
  veils: knobValue(knobs, LIGHT_TRAILS.veils),
  depth: knobValue(knobs, LIGHT_TRAILS.depth),
  flow: knobValue(knobs, LIGHT_TRAILS.flow),
  pluck: knobValue(knobs, LIGHT_TRAILS.pluck),
  scatter: knobValue(knobs, LIGHT_TRAILS.scatter),
  slipstream: knobValue(knobs, LIGHT_TRAILS.slipstream),
  palette: knobValue(knobs, LIGHT_TRAILS.palette),
});
