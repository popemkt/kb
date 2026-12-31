/**
 * Astral schematic's instruments as data (DESIGN-UI.md → Page-head backdrops → Astral
 * schematic):
 * what each composition is made of, how it moves, and when the sky's rare
 * events come. Nothing here touches three: `schematic-scene.ts` builds whatever
 * a `Mechanism` lists, by one builder per kind of part, so a composition is
 * only the list. The works' arithmetic, the sky's clock, the owner's tuning
 * and the variant ids are every Astral backdrop's (`astral-shared/`).
 *
 * - **Parts.** A solid (a wheel, a hoop, an arm, a rod), a body (a globe
 *   drawn by its phase), ink (figures engraved flat on a plate), a line (a
 *   centre line, an orbit, a projection to another view), a star, a pen
 *   (what it stands for is recorded, `ephemeris.ts`) and a bare group. Each
 *   stands in its parent's frame (`at`, `tilt`) and turns about its own
 *   axis by its drive.
 * - **Drives.** A train ticks (`trainClock`): eased steps with a little
 *   escapement recoil, then a rest; each wheel on it turns by its ratio, so
 *   meshing wheels (`meshed`) turn by their teeth. A balance swings; a
 *   bearing turns on, slowly.
 * - **Each load is composed anew** (`compositions.ts`), from the load's
 *   variation, within what the composition's picture allows.
 * - **The sky's rare events** (`ambient`): a shooting star, a constellation
 *   drawing itself and fading, a light passing along the lines, each on a
 *   clock of its own, a few a minute between them.
 * - **The owner's tuning** (`astralTuning`): every composition's own size
 *   in the frame, its ink's weight and its sky's stars, by the knobs.
 */
import type { AmbientTable } from "../astral-shared/ambient";
import { STEP, type Vec3 } from "../astral-shared/clockwork";
import type { AstralVariant } from "../astral-shared/variants";
import { TAU } from "../scene/math";

/**
 * What a part is drawn in. Ivory is the drawing's own ink, steel what stands
 * back from it, gilt what moves or is read, blued steel, lapis, ruby and
 * pearl the few enamels. On a dark page each is a light ink on the night;
 * on a light one ink, gilt and a wash on paper (`schematic-shader.ts`).
 */
const METALS = ["ivory", "steel", "gilt", "blued", "lapis", "ruby", "pearl"] as const;
export type Metal = (typeof METALS)[number];

/** A star's colour. */
export type StarTone = "ivory" | "gilt" | "ice";

export type Point = readonly [x: number, y: number];

/** What is cut into a part's face: radii in its own units, or, on a hoop, heights along its axis. */
export type Engraving =
  | { readonly kind: "rings"; readonly radii: readonly number[] }
  /** Ticks standing on `from` and reaching to `to`, every `major`th the whole way. */
  | {
      readonly kind: "scale";
      readonly from: number;
      readonly to: number;
      readonly ticks: number;
      readonly major: number;
    }
  /** Geneva stripes, as a watch's plate is finished: straight lines `pitch` apart over the face out to `to`, turned `angle`. */
  | {
      readonly kind: "stripes";
      readonly to: number;
      readonly pitch: number;
      readonly angle: number;
    }
  /** A flat spring: a spiral of `coils` turns from `from` out to `to`. */
  | { readonly kind: "spiral"; readonly from: number; readonly to: number; readonly coils: number }
  /** An astrolabe's plate for `latitude` (radians), Capricorn's tropic at `radius`: the sky's altitudes and azimuths over the horizon (`heavens.ts`). */
  | { readonly kind: "tympan"; readonly latitude: number; readonly radius: number };

/** What every inked solid has: its metal, and its contour's weight against the drawing's own (1). */
interface Inked {
  readonly metal: Metal;
  readonly weight: number;
}

/** A disc, an annulus or a pierced wheel, toothed or not. */
export interface WheelShape extends Inked {
  readonly kind: "wheel";
  /** Its pitch radius (teeth) or rim. */
  readonly radius: number;
  /** An annulus's inner radius; 0, a solid disc. */
  readonly inner: number;
  readonly teeth: number;
  /** An escape wheel's teeth lean and end in a point. */
  readonly hooked: boolean;
  /** Windows cut between `spokes` spokes, each `spoke` wide, from the hub out to the rim; 0 spokes, a solid web. */
  readonly spokes: number;
  readonly hub: number;
  readonly rim: number;
  readonly spoke: number;
  readonly thickness: number;
  readonly engravings: readonly Engraving[];
}

/** A band about its axis, as a barrel's: `width` along the axis, seen inside and out. */
export interface HoopShape extends Inked {
  readonly kind: "hoop";
  readonly radius: number;
  readonly width: number;
  readonly engravings: readonly Engraving[];
}

/**
 * A rule from its pivot out along +x: `length` ahead, `tail` behind, its
 * tip `tip` of its width. A ridged one (a hand) is split along its middle,
 * one side lit.
 */
export interface ArmShape extends Inked {
  readonly kind: "arm";
  readonly length: number;
  readonly tail: number;
  readonly width: number;
  readonly tip: number;
  readonly ridged: boolean;
  readonly thickness: number;
}

/** A round rod along +z from its foot. */
export interface RodShape extends Inked {
  readonly kind: "rod";
  readonly length: number;
  readonly radius: number;
}

/** A globe, drawn as an engraver draws one: a disc parted by the light of the composition's star. */
interface BodyShape extends Inked {
  readonly kind: "body";
  readonly radius: number;
}

/** Strokes engraved flat on a plate (figures, signs, divisions): each a run of points and its width. */
export interface InkShape {
  readonly kind: "ink";
  readonly metal: Metal;
  readonly strokes: readonly Stroke[];
}
export interface Stroke {
  readonly points: readonly Point[];
  readonly width: number;
}

/** How a line is broken: whole, hidden (dashes), an axis (long and short), or a projection (dots). */
export type LineStyle = "solid" | "dash" | "axis" | "dot";

/**
 * A line as wide on the page at any turn, `weight` against the drawing's
 * own, which joins two points of the drawing (`run`):
 * - `to`: from its own origin to a point in its frame;
 * - `ring`: about its own axis; broken for `clear` on the page either side
 *   of its +x, where what rides it stands;
 * - `across`: from its origin level across the sheet to the instrument's
 *   units `station`, as a drawing carries a point to its other view;
 * - `edge`: that other view, at `station`: a disc of `radius` about its
 *   origin seen edge on, or a rule from its origin to `to`.
 */
export interface LineShape extends Inked {
  readonly kind: "line";
  readonly style: LineStyle;
  readonly alpha: number;
  readonly run:
    | { readonly kind: "to"; readonly to: Vec3 }
    | { readonly kind: "ring"; readonly radius: number; readonly clear?: number }
    | { readonly kind: "across"; readonly station: number }
    | {
        readonly kind: "edge";
        readonly station: number;
        readonly radius: number;
        readonly to?: Vec3;
      };
}

/**
 * A four-point star, engraved as a compass's is: its long points `size`
 * (own units), the others `across` of it, turned `angle` in the picture.
 * The hub is the instrument's light: bodies turn their day to it, and it
 * answers the page.
 */
export interface StarShape {
  readonly kind: "star";
  readonly size: number;
  readonly tone: StarTone;
  readonly across: number;
  readonly angle: number;
  readonly hub?: boolean;
}

/** Its height is written by the ephemeris (`Mechanism.ephemeris`), in this ink. */
export interface PenShape {
  readonly kind: "pen";
  readonly metal: Metal;
  readonly alpha: number;
}

export type Shape =
  | WheelShape
  | HoopShape
  | ArmShape
  | RodShape
  | BodyShape
  | InkShape
  | LineShape
  | StarShape
  | PenShape
  | { readonly kind: "group" };

/** A shape cut as a solid: it has edges to ink, and hides what is behind it. */
export type Solid = WheelShape | HoopShape | ArmShape | RodShape | BodyShape;

export type Drive =
  /** Turns `ratio` steps (`STEP` radians) a tick, moving only on every `every`th. */
  | { readonly kind: "tick"; readonly ratio: number; readonly every: number }
  /** Swings `amplitude` radians either way, once every `period` seconds. */
  | { readonly kind: "swing"; readonly amplitude: number; readonly period: number }
  /** Turns on, `rate` radians a second, and `ratio` of a turn of the hand's shaft (0, not geared to it). */
  | { readonly kind: "turn"; readonly rate: number; readonly ratio: number };

/**
 * How a hand moves a part (`handling.ts`). A spring is wound by any stroke
 * and pays out as ticks. A bearing takes a stroke along it and coasts; one
 * with a `ratio` is geared, so whatever part is caught, the whole train
 * turns. A cradle gives up to `limit` radians and settles back. `kick` is
 * how far a tap sends it (radians), `drag` its decay a second, `gain` how
 * much of a stroke it takes.
 */
export type Bearing =
  | { readonly kind: "wind" }
  | ({ readonly gain: number; readonly kick: number } & (
      | { readonly kind: "coast"; readonly drag: number; readonly ratio?: number }
      | { readonly kind: "cradle"; readonly rate: number; readonly limit: number }
    ));

/** Where a hand can catch a part: its rim, its whole face, or the near side of the ball it is a cage of. It moves the nearest bearing that carries it. */
export interface Grip {
  readonly radius: number;
  readonly on: "rim" | "face" | "ball";
}

export interface Part {
  readonly shape: Shape;
  /** In its parent's frame (the instrument's units: its main circle is about 1). */
  readonly at: Vec3;
  /** Euler angles (XYZ, radians) from its parent's frame. */
  readonly tilt?: Vec3;
  /** Its turn about its own axis at rest (radians). */
  readonly spin?: number;
  readonly drive?: Drive;
  readonly bearing?: Bearing;
  readonly grip?: Grip;
  /** Where nearer parts cover it, its edges carry on as hidden lines. */
  readonly hidden?: boolean;
  /**
   * Where it stands on the arbor with the instrument closed: its place, and
   * a rod's length, along the z its `at` names with it drawn apart (`Stack`).
   */
  readonly closed?: { readonly z: number; readonly length?: number };
  /** It belongs to the rete's sky: bright over the horizon, faint under it (`Mechanism.horizon`). */
  readonly sky?: boolean;
  readonly children?: readonly Part[];
}

/** A composition: its parts, its scale and its own looks. */
export interface Mechanism {
  readonly variant: AstralVariant;
  readonly parts: readonly Part[];
  /** Frame heights per unit of the instrument at its wide scale. */
  readonly unit: number;
  /** Where the hero stands (`framing.ts`): its panel and wide compositions. */
  readonly panel: { readonly x: number; readonly y: number; readonly scale: number };
  readonly wide: { readonly x: number; readonly y: number; readonly scale: number };
  /** How the drawing is projected: the whole's turn before the eye, how far and how slowly it drifts, and how far it leans to the pointer (radians, seconds). */
  readonly lean: Vec3;
  readonly drift: {
    readonly yaw: number;
    readonly pitch: number;
    readonly period: number;
    readonly follow: number;
  };
  /** How the ink thins with depth: from `from` behind the hero's plane, most of the way over `over`, by `by` (0–1). */
  readonly recede: { readonly from: number; readonly over: number; readonly by: number };
  /** Rings beyond the hero's plane are drawn as hidden lines: the far half of a sphere. */
  readonly farDashed?: boolean;
  /** How far the night pools about the hero, across and up (frame heights at its wide scale), and the pool's centre from it. */
  readonly pool: { readonly at: Point; readonly across: number; readonly up: number };
  /** The instrument is drawn apart along its axis, and closes (`stack.ts`). */
  readonly stack?: { readonly part: number; readonly reach: number };
  /** Its pens write on a sheet drawn off to the left from `station`, `length` long (the instrument's units), by a roller of radius `roller` that `drive` turns as it does the pens. */
  readonly ephemeris?: {
    readonly station: number;
    readonly length: number;
    readonly roller: number;
    readonly drive: Drive;
  };
  /** How much of what stands beside the instrument (its other view, its sheet) a panel keeps, 0–1; none by default. */
  readonly beside?: number;
  /** The horizon the rete's sky rises over: a circle in the instrument's plane. */
  readonly horizon?: { readonly at: Point; readonly radius: number };
}

/** A contour of weight 1, in CSS pixels, at the line knob's default: as wide at any size, turn and pixel ratio. */
export const CONTOUR = 1;

/** What a drive reads: its train's ticks, the free oscillators' time, the bearings' and the shaft the hand turns. */
export interface Going {
  /** Where a wheel that moves on every `every`th tick stands, in ticks. */
  readonly ticks: (every: number) => number;
  /** Seconds, for what swings. */
  readonly time: number;
  /** Seconds, for what turns on: it runs ahead a little when the page stirs it. */
  readonly run: number;
  /** How far the hand has turned the shaft every geared part is on (radians). */
  readonly shaft: number;
}

/** The angle a drive stands at. */
export function driveAngle(drive: Drive, { ticks, time, run, shaft }: Going): number {
  switch (drive.kind) {
    case "tick":
      return ticks(drive.every) * drive.ratio * STEP + shaft * drive.ratio;
    case "swing":
      return drive.amplitude * Math.sin((TAU * time) / drive.period);
    case "turn":
      return drive.rate * run + shaft * drive.ratio;
    default:
      return drive satisfies never;
  }
}

/** The rare events of the sky, each on its own clock. */
export type AmbientKind = "shootingStar" | "constellation" | "gleam";

export const AMBIENT: AmbientTable<AmbientKind> = {
  shootingStar: { gap: [28, 75], lasts: 1.3 },
  constellation: { gap: [55, 110], lasts: 21 },
  gleam: { gap: [24, 75], lasts: 5.5 },
};

/**
 * The gleam over its life, 0–1: how far across the instrument its light has
 * passed, and how strong it is. It gathers, crosses and dies away, as a
 * plate turned a little under a lamp shows it, and strikes nothing.
 */
export function gleamAt(life: number): { readonly travel: number; readonly strength: number } {
  const l = Math.min(1, Math.max(0, life));
  return { travel: l * l * (3 - 2 * l), strength: Math.sin(Math.PI * l) ** 2 };
}
