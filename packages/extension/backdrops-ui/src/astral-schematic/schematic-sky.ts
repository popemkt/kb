/**
 * Astral schematic's page (T1): what the instruments are drawn on (`pageTone`, which
 * their faces and halos are painted with too, so a part hides what is
 * behind it and shows nothing of itself but its lines), and the sky on it.
 *
 * - **On a dark page** a night pooled about the instrument and gone before
 *   the frame's edges, so the page's own ground meets it without a line; a
 *   few stars, most of them faint, and four-point glints that lengthen near
 *   the pointer. **On a light one** paper warmed the same way, its fibre,
 *   and the glints printed small in a grey ink.
 * - **The rare events**: a shooting star, and a constellation that draws
 *   itself and fades (`forming`).
 */
import { fromSegment, frameAt, type F, type V2, type V3, type V4 } from "../astral-shared/tsl";
import {
  Fn,
  If,
  abs,
  cos,
  dot,
  exp,
  float,
  floor,
  length,
  max,
  mix,
  pow,
  screenUV,
  sin,
  smoothstep,
  step,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import type { PictureSampler } from "@kb/scene-gpu";
import type { Grounds } from "../gpu/gpu-scene";
import type { textScrim } from "../gpu/text-scrim";
import { fbm4, gnoise, hash, hash2 } from "../gpu/noise";
import { CONSTELLATION_POINTS } from "../astral-shared/ambient";

import { bell, stroke } from "./ink";
import type { AstralUniforms, FormingUniforms } from "./uniforms";

/** The night at its deepest (linear): an ink blue. */
const NIGHT = vec3(0.0042, 0.0118, 0.0345);
/** The star's light on the night about it. */
const GLOW = vec3(0.02, 0.032, 0.062);
/** What the paper's warmth takes from the page's white. */
const PAPER = vec3(0.972, 0.938, 0.868);

/** The page the drawing is on, at `p`: a dark one's light with its ground in it, a light one's colour before `Grounds.paint`. */
export interface PageTone {
  readonly night: (p: V2) => V3;
  readonly paper: (p: V2) => V3;
}

export function pageTone(
  u: AstralUniforms,
  slow: PictureSampler,
  { ground, page }: Grounds,
): PageTone {
  const field = () => slow(vec2(screenUV.x, float(1).sub(screenUV.y)));
  /** The pool: whole about the instrument, nothing at the frame's top and foot. */
  const pooled = (p: V2): F => {
    const q = p.sub(u.pool.xy).div(u.pool.zw);
    return exp(dot(q, q).negate())
      .mul(smoothstep(0, 0.24, float(0.5).sub(p.y)))
      .mul(smoothstep(0, 0.34, float(0.5).add(p.y)));
  };
  return {
    night: (p) => {
      const near = p.sub(u.sun.xy).div(u.hero.z);
      const d2 = dot(near, near);
      const glow = exp(d2.mul(-26)).add(exp(d2.mul(-5)).mul(0.3));
      return ground.add(
        NIGHT.mul(field().x.mul(0.9).add(0.55))
          .add(GLOW.mul(glow).mul(u.flare.mul(0.9).add(1)))
          .mul(pooled(p)),
      );
    },
    paper: (p) => mix(page, page.mul(PAPER).mul(field().y.add(1)), pooled(p)),
  };
}

/**
 * The page's slow fields, drawn offscreen at a share of the frame's pixels a
 * few times a second (`offscreenPass`), since they change over minutes: a
 * cloud in the night (x) and the paper's fibre (y).
 */
export function slowSky(u: AstralUniforms): V4 {
  return Fn(() => {
    const p = frameAt().toVar();
    const cloud = fbm4(p.mul(1.25).add(vec2(u.time.mul(0.003), 4.1)));
    const fibre = gnoise(p.mul(vec2(46, 4)).add(3.3))
      .sub(0.5)
      .mul(0.016)
      .add(fbm4(p.mul(7)).sub(0.5).mul(0.03));
    return vec4(cloud, fibre, 0, 1);
  })();
}

/** A four-point glint `size` long at `off` from its centre: two crossed tapers, a pixel at the least. */
function glint(off: V2, size: F, px: F): F {
  const taper = (along: F, across: F, reach: F): F => {
    const left = float(1).sub(abs(along).div(reach)).max(0);
    return stroke(across.div(px), size.mul(0.12).div(px).mul(left).max(0.75)).mul(left);
  };
  return taper(off.y, off.x, size).max(taper(off.x, off.y, size.mul(0.62)));
}

/** The faint stars: one to a cell at the most, few of them bright, each breathing on its own clock. */
function faintStars(p: V2, u: AstralUniforms): F {
  const cell = 0.052;
  const id = floor(p.div(cell));
  const h = hash2(id.add(3.7));
  const off = p.sub(id.add(h.mul(0.8).add(0.1)).mul(cell));
  const bright = pow(hash(id.add(11.3)), 6)
    .mul(0.95)
    .add(0.07);
  const shown = step(hash(id.add(1.9)), 0.62);
  const breath = sin(u.time.mul(hash(id.add(5.1)).add(0.3)).add(h.x.mul(6.283)))
    .mul(0.22)
    .add(0.78);
  return bell(length(off).div(u.px.mul(u.ratio.mul(0.35).add(0.5))))
    .mul(bright)
    .mul(breath)
    .mul(shown);
}

/** The glints, about one to two broad cells, longer and brighter near the pointer. */
function glints(p: V2, u: AstralUniforms): F {
  const cell = 0.27;
  const drawn = float(0).toVar();
  // A glint reaches less than half a cell, so the four cells nearest the pixel hold every one that reaches it.
  const home = floor(p.div(cell).sub(0.5));
  for (const [i, j] of [
    [0, 0],
    [1, 0],
    [0, 1],
    [1, 1],
  ] as const) {
    const id = home.add(vec2(i, j));
    const g = hash2(id.add(17.1));
    const centre = id.add(g.mul(0.6).add(0.2)).mul(cell);
    const toward = centre.sub(u.pointer.xy);
    const near = exp(dot(toward, toward).mul(-90)).mul(u.pointer.z);
    const size = mix(float(0.008), float(0.022), pow(hash(id.add(41.7)), 2)).mul(near.add(1));
    const own = sin(u.time.mul(g.y.mul(0.35).add(0.15)).add(g.x.mul(6.283)))
      .mul(0.25)
      .add(0.75);
    drawn.addAssign(
      glint(p.sub(centre), size, u.px)
        .mul(step(hash(id.add(29.3)), 0.5))
        .mul(own)
        .mul(near.add(0.5)),
    );
  }
  return drawn;
}

/** A constellation as far as it has drawn itself: its stars, and the lines growing from each to the next. */
function formingAt(f: FormingUniforms, p: V2, px: F): F {
  const drawn = float(0).toVar();
  const box = f.bounds;
  const inside = p.x
    .greaterThan(box.x)
    .and(p.x.lessThan(box.z))
    .and(p.y.greaterThan(box.y))
    .and(p.y.lessThan(box.w));
  If(inside, () => {
    for (let i = 0; i < CONSTELLATION_POINTS; i++) {
      const star = f.starArray.element(i);
      const end = f.endArray.element(i);
      drawn.addAssign(glint(p.sub(star.xy), star.z.max(px), px).mul(star.w));
      drawn.addAssign(
        stroke(fromSegment(p, star.xy, end.xy).div(px), float(0.8)).mul(end.z.mul(0.3)),
      );
    }
  });
  return drawn;
}

/** A shooting star: a fine streak behind its head, in and out over its life. */
function shootingStar(u: AstralUniforms, p: V2): F {
  const heading = vec2(cos(u.shooting.z), sin(u.shooting.z));
  const q = p.sub(u.shooting.xy);
  const ahead = dot(q, heading);
  const aside = dot(q, vec2(heading.y.negate(), heading.x));
  const life = u.shooting.w;
  const tail = exp(ahead.min(0).div(0.07)).mul(step(ahead, 0));
  return bell(aside.div(u.px.mul(u.ratio.mul(0.5).add(0.4))))
    .mul(tail)
    .mul(sin(life.mul(Math.PI)).max(0));
}

/** The page and its sky, behind every part (`screenFill`). */
export function astralSky(
  u: AstralUniforms,
  tone: PageTone,
  scrim: ReturnType<typeof textScrim>,
  { paint }: Grounds,
): V3 {
  return Fn(() => {
    const p = frameAt().toVar();
    const open = float(1).sub(scrim.under(vec2(screenUV.x, float(1).sub(screenUV.y))).mul(0.8));
    // The sky's own light goes out toward the frame's top and foot, as its night does.
    const within = smoothstep(0, 0.12, float(0.5).sub(p.y)).mul(
      smoothstep(0, 0.34, float(0.5).add(p.y)),
    );
    const shown = vec3(0, 0, 0).toVar();
    // The glints are the detail a slow frame gives up first.
    const small = float(0).toVar();
    If(u.detail.greaterThan(0.72), () => {
      small.assign(glints(p, u));
    });
    const forming = formingAt(u.forming, p, u.px).toVar();
    const streak = shootingStar(u, p).toVar();
    If(u.dark.greaterThan(0.5), () => {
      const lights = vec3(0.62, 0.74, 0.95)
        .mul(faintStars(p, u).mul(0.55))
        .add(vec3(0.9, 0.88, 0.8).mul(small.mul(0.7)))
        .mul(u.stars)
        .add(vec3(0.62, 0.7, 0.86).mul(forming.mul(0.7)))
        .add(vec3(0.95, 0.95, 0.9).mul(streak));
      shown.assign(tone.night(p).add(lights.mul(open).mul(within)));
    }).Else(() => {
      const printed = small.mul(u.stars).mul(0.42).add(forming.mul(0.5)).add(streak.mul(0.5));
      shown.assign(
        paint(
          mix(
            tone.paper(p),
            vec3(0.05, 0.075, 0.13),
            max(printed, 0).mul(open).mul(within).min(0.8),
          ),
        ),
      );
    });
    return shown;
  })();
}
