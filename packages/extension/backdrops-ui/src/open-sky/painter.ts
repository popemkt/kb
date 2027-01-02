/**
 * How a thing under the open sky is painted: one coat of light over another,
 * each with its ink and how much of it covers what lies beneath, as an
 * animation's background is painted and its shots are composited. In the
 * order they go on:
 *
 * - the shade, which is the thing's own colour with the sky in it, never
 *   black;
 * - the bounce, where it turns from the light: the colour of what stands by
 *   it, hardly any brighter than the shade;
 * - the key, the sun's or the moon's, in two steps;
 * - where the hand draws one, a seam along the edge of that light: a line
 *   of deep blue on the shade's side and a band of rose on the light's;
 * - the sky along every grazing edge, and the whole sky in what is polished;
 * - the far rim, the sky's colour along the side away from the light;
 * - the near rim, where the light is behind: a thin line nearly white, and
 *   inside it a softer, redder one;
 * - the glint;
 * - and where the hand draws one (`hand.ts`), the line round it.
 *
 * Where each ends, softly or cut clean, is the hand's to say.
 *
 * One rule holds wherever a low light gives out (`spent`): its red goes last.
 * So the edge of a shadow, the inside of a rim and the glow about the sun all
 * pass through a richer colour than either side of them; under a high sun
 * they hardly do. Everything is in display values.
 */
import {
  clamp,
  dFdx,
  dFdy,
  float,
  fwidth,
  length,
  max,
  mix,
  pow,
  screenSize,
  smoothstep,
  sqrt,
  vec2,
  vec3,
} from "three/tsl";
import type { TslNode } from "@kb/scene-gpu";
import type { Day } from "./day";
import { turned as softly, type Hand } from "./hand";

type F = TslNode<"float">;
type V3 = TslNode<"vec3">;

export interface Surface {
  /** Its own colour. */
  readonly base: V3;
  /** Which way it faces (unit). */
  readonly normal: V3;
  /** From the eye to it (unit). */
  readonly look: V3;
  /** How much of the key light reaches it past what stands between, 0–1; all of it unless it says. */
  readonly reached?: F;
  /** How much of the sky it sees, 0 (under a roof) to 1; all of it unless it says. */
  readonly open?: F;
  /** How polished it is, 0–1; not at all unless it says. */
  readonly gloss?: F;
  /** The colour of what stands by it, for the bounce; the ground's in this light unless it says. */
  readonly beside?: V3;
  /** Whether it is a band that bends along its length: its light then turns slowly in every hand, or the cut would run across it. */
  readonly bends?: boolean;
  /** How far in from its outline it is, in hundredths of the picture's height; read from how it curves unless it says. */
  readonly inside?: F;
}

/** One light laid over what is there. */
export interface Coat {
  readonly ink: V3;
  /** How much of it covers, by channel. */
  readonly cover: V3;
}

/** What is left of a light as it gives out, `left` from 1 to 0: evenly when it stands high, red last as it comes down (`low`). */
export const spent = (left: F, low: F): V3 =>
  mix(
    vec3(left, left, left),
    vec3(left, left.mul(sqrt(left)), left.mul(left)),
    low.mul(0.8).add(0.2),
  );

const brightness = (ink: V3): F => ink.dot(vec3(0.3, 0.59, 0.11));
/** `ink`'s hue as a stain: what it turns a colour into without making it brighter or darker. */
const stain = (ink: V3, strength: number): V3 =>
  mix(vec3(1, 1, 1), ink.div(max(brightness(ink), 0.05)), strength);

/** The day at one hour, read once for everything painted at a pixel, and the hand that paints it. */
export function lightAt(day: Day, hand: Hand, hour: F) {
  const key = day.key(hour).toVar();
  const night = key.w;
  /** How low the light stands: 1 along the horizon, 0 well up. */
  const low = smoothstep(0.5, 0.06, key.y).mul(night.oneMinus()).toVar();
  return {
    hand,
    towards: key.xyz,
    night,
    low,
    /** How bright the shade is against what is lit: two thirds at noon, a third as the sun goes down. */
    share: mix(mix(0.68, 0.34, low), 0.5, night).toVar(),
    zenith: day.at("zenith", hour).toVar(),
    middle: day.at("middle", hour).toVar(),
    horizon: day.at("horizon", hour).toVar(),
    sunlight: day.at("sunlight", hour).toVar(),
  };
}
export type Light = ReturnType<typeof lightAt>;

/** The sky as something polished sees it along `way`. */
const mirrored = (light: Light, way: V3): V3 =>
  mix(light.horizon, light.zenith, smoothstep(-0.05, 0.55, way.y));

/** How far in from its outline a rounded thing is at this pixel, read from how fast it turns from the eye. */
function insideOf(graze: F): F {
  const turning = length(vec2(dFdx(graze), dFdy(graze)));
  // Where it faces the eye there is no outline, however fast it turns: two parts meet there.
  const facing = smoothstep(0.55, 0.8, graze).mul(99);
  return graze
    .div(max(turning.mul(2), 1e-4))
    .div(screenSize.y.div(100))
    .add(facing);
}

/** The two inks of a seam: the one the shade ends in, and the one the light begins in. */
const SEAM = { deep: [0.16, 0.1, 0.72], rose: [0.93, 0.36, 0.86] } as const;

/**
 * The seam where a light meets its shade: `lit` is how far past the edge a
 * point is on the light's side (0 on it), and the two inks each have their
 * own width of it.
 */
function seamed(
  beneath: V3,
  lit: F,
  { deep, rose }: { readonly deep: number; readonly rose: number },
  much: F,
): V3 {
  const soft = max(fwidth(lit).mul(0.75), 1e-5).toVar();
  const from = (at: number) => smoothstep(soft.negate(), soft, lit.sub(at));
  const inDeep = from(-deep).mul(from(0).oneMinus());
  const inRose = from(0).mul(from(rose).oneMinus());
  return mix(
    mix(beneath, vec3(...SEAM.deep), inDeep.mul(much)),
    vec3(...SEAM.rose),
    inRose.mul(much).mul(0.85),
  );
}

const all = (amount: F): V3 => vec3(amount, amount, amount);

/** Every coat on a surface, in the order they are laid. */
function coats(light: Light, surface: Surface) {
  const { base, normal, look } = surface;
  const reached = surface.reached ?? float(1);
  const open = surface.open ?? float(1);
  const gloss = surface.gloss ?? float(0);
  const { hand, towards, night, low, share, sunlight, zenith, middle, horizon } = light;
  const { turn, line } = hand;
  const seam = hand.seam && surface.bends !== true;
  const bent = surface.bends === true ? softly : turn;

  const lit = base.mul(mix(sunlight, vec3(1, 1, 1), night.oneMinus().mul(0.25))).toVar();
  // The shade has none of the light's own colour, only the sky's: that is what sets the two apart.
  const overhead = mix(middle, zenith, clamp(normal.y, 0, 1).mul(0.4).add(0.45));
  const shade = base
    .mul(brightness(sunlight))
    .mul(share)
    .mul(stain(overhead, 0.34))
    .mul(open.mul(0.3).add(0.7))
    .toVar();
  const depth = shade.add(overhead.mul(0.13).mul(brightness(shade).oneMinus())).toVar();

  const facing = normal.dot(towards).toVar();
  const graze = clamp(look.dot(normal).negate(), 0, 1).toVar();
  const outline = (surface.inside ?? insideOf(graze)).toVar();
  // The rims run inside the line, where there is one.
  const inside = outline.sub(line).toVar();
  // Half a pixel, in the same measure.
  const pixel = float(50).div(screenSize.y);
  // Which side of the thing a point is on, as the eye sees it: 1 toward the light, -1 away.
  const across = towards.sub(look.mul(look.dot(towards))).toVar();
  const straight = smoothstep(0.35, 0.05, length(across)).toVar();
  const side = normal.dot(across.div(max(length(across), 0.05))).toVar();
  const behind = smoothstep(-0.1, 0.55, look.dot(towards)).toVar();

  const beside = surface.beside ?? mix(horizon, sunlight, 0.4);
  const under = bent(0.2, -0.85, normal.y).mul(0.7);
  const turned = turn(4.5, 0.5, inside)
    .mul(smoothstep(0.1, -0.5, side))
    .mul(0.62);

  const wide = surface.bends === true ? 0.35 : 0;
  const step = bent(-0.02 - wide, 0.05 + wide, facing)
    .mul(0.7)
    .add(bent(0.3, 0.38 + wide, facing).mul(0.3))
    .mul(reached);

  // A pale core, and a wider band about it where the light has nearly gone.
  const near = turn(0.75, 0.4, inside)
    .mul(0.55)
    .add(turn(1.9, 0.7, inside).mul(0.45))
    .mul(max(smoothstep(-0.25, 0.25, side), straight))
    .mul(behind)
    .mul(reached.mul(0.35).add(0.65));
  const far = turn(1.5, 0.5, inside)
    .mul(smoothstep(-0.05, -0.45, side))
    .mul(straight.oneMinus());
  const glint = turn(0.25, 0.6, pow(max(look.reflect(normal).dot(towards), 0), 42));

  return {
    shade: { ink: depth, cover: vec3(1, 1, 1) },
    bounce: {
      ink: base
        .mul(0.35)
        .add(0.65)
        .mul(beside)
        .mul(
          brightness(depth)
            .div(max(brightness(beside), 0.1))
            .mul(1.22),
        ),
      cover: all(max(under, turned).mul(open.mul(0.5).add(0.5))),
    },
    key: {
      ink: seam
        ? seamed(lit, facing.sub(0.015), { deep: 0, rose: 0.1 }, night.mul(-0.5).add(0.9))
        : lit,
      cover: spent(step, low),
    },
    sky: {
      ink: mirrored(light, look.reflect(normal)),
      cover: all(
        pow(graze.oneMinus(), 3).mul(gloss.mul(0.6).add(0.1)).add(gloss.mul(0.12)).mul(open),
      ),
    },
    far: {
      ink: mix(middle, zenith, 0.35).mul(1.06),
      cover: all(far.mul(low.mul(0.25).add(0.5)).mul(open)),
    },
    near: {
      ink: mix(sunlight, vec3(1, 1, 1), 0.3).mul(night.mul(-0.3).add(1.08)),
      cover: spent(near.mul(night.mul(-0.35).add(1)), low),
    },
    glint: {
      ink: sunlight.mul(1.3),
      cover: all(glint.mul(gloss).mul(reached).mul(night.mul(-0.4).add(1))),
    },
    ...(line > 0
      ? {
          line: {
            ink: mix(base.mul(0.34), zenith, 0.5).mul(mix(0.5, 0.72, brightness(shade))),
            cover: all(smoothstep(pixel, pixel.negate(), outline.sub(line))),
          },
        }
      : {}),
  } satisfies Record<string, Coat>;
}

/** `beneath` with a coat over it. */
export const coated = (beneath: V3, { ink, cover }: Coat): V3 => mix(beneath, ink, cover);

export const painted = (light: Light, surface: Surface): V3 =>
  Object.values(coats(light, surface)).reduce(coated, vec3(0, 0, 0));

/**
 * The air between, `thick` from 0 to 1: it lifts what is dark and hardly
 * touches what is bright, so far things keep their lights and lose their
 * shadows.
 */
const haze = (light: Light, thick: F): Coat => ({
  ink: mix(light.horizon, light.middle, 0.35),
  cover: vec3(thick, thick, thick),
});

/** The low sun's glow in front of everything toward it, near or far. */
function glare(light: Light, look: V3): Coat {
  const toward = pow(max(look.dot(light.towards), 0), 16);
  return {
    ink: mix(light.sunlight, vec3(1, 1, 1), 0.15),
    cover: spent(toward.mul(light.low.mul(0.55).add(0.05)).mul(light.night.oneMinus()), light.low),
  };
}

/** `shown` with so `thick` an air before it, toward `look`, and over both as much of the low sun's glow as there is before it: all of it, unless it says. */
export function aired(light: Light, shown: V3, look: V3, thick: F, glow: F = float(1)): V3 {
  const { ink, cover } = glare(light, look);
  return coated(coated(shown, haze(light, thick)), { ink, cover: cover.mul(glow) });
}
