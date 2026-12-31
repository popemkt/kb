/**
 * Astral schematic's inks (T1): what a solid, a flat figure and a star are drawn with,
 * each with its dark look and its light one in the same shader, chosen by
 * `dark`. The look is a drawing in orthographic projection that moves: line
 * says everything, colour is a few enamels, and nothing is lit but by how
 * the pen would show it.
 *
 * - **Solids** (`solidMaterial`). A face is the page itself, raised a shade
 *   (`tone`, the same sky or paper as behind it), so a part hides what is
 *   behind it and stays a line drawing. Its contour is inked from the
 *   outline it was cut from, a line as wide at any size and turn (`line`,
 *   `weight`); what is cut in it is inked finer. Its walls are the ink,
 *   thinned. Light is engraved: strokes ruled across the page on the side
 *   toward the key by night, away from it on paper.
 * - **Depth is in the line.** Behind the hero's plane ink thins and cools
 *   (`recede`); a hoop's far half may be drawn as a hidden line is, dashed;
 *   a part another covers goes on, dashed and faint (`hiddenMaterial`); and
 *   a line passing under another breaks before it (`haloMaterial`).
 * - **Bodies** are a disc parted by the composition's star: which side of a
 *   planet is day says which side of the star it stands.
 * - **Stars** (`starMaterial`) are engraved, each point split down its
 *   middle, one side lit, as a compass's are; by night with a soft glow
 *   that falls to nothing. No flare, no needles.
 */
import { type Rgb, frameAt, type F, type V2, type V3 } from "../astral-shared/tsl";
import {
  Fn,
  If,
  abs,
  asin,
  atan,
  cameraProjectionMatrix,
  cos,
  dFdx,
  dFdy,
  dot,
  faceDirection,
  float,
  floor,
  fract,
  fwidth,
  instancedBufferAttribute,
  instancedDynamicBufferAttribute,
  length,
  max,
  min,
  mix,
  modelViewMatrix,
  modelWorldMatrix,
  normalGeometry,
  normalViewGeometry,
  normalize,
  positionLocal,
  positionWorld,
  screenCoordinate,
  sin,
  smoothstep,
  sqrt,
  step,
  uv,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import {
  DoubleSide,
  GreaterDepth,
  type InstancedBufferAttribute,
  MeshBasicNodeMaterial,
} from "three/webgpu";
import type { Grounds } from "../gpu/gpu-scene";
import type { Engraving, Metal, Solid, StarTone } from "./schematic";
import { armProfile, wheelLayout, type WheelLayout } from "./schematic-geometry";
import type { PageTone } from "./schematic-sky";
import { CAPRICORN, OBLIQUITY } from "./heavens";
import { bell, edgeInk, fall, past, stroke } from "./ink";
import type { AstralUniforms } from "./uniforms";

/** How a metal is drawn (linear): by night its line and what its face adds to the page; on paper its ink, and the wash its face takes and how much of it. */
interface Ink {
  readonly line: Rgb;
  readonly lift: Rgb;
  readonly ink: Rgb;
  readonly wash: Rgb;
  readonly washed: number;
}
export const INKS: Readonly<Record<Metal, Ink>> = {
  ivory: {
    line: [0.86, 0.79, 0.64],
    lift: [0.0045, 0.0085, 0.021],
    ink: [0.014, 0.026, 0.064],
    wash: [1, 0.985, 0.95],
    washed: 0.55,
  },
  steel: {
    line: [0.27, 0.37, 0.56],
    lift: [0.0025, 0.0055, 0.0145],
    ink: [0.085, 0.12, 0.19],
    wash: [0.83, 0.87, 0.92],
    washed: 0.3,
  },
  gilt: {
    line: [0.93, 0.58, 0.2],
    lift: [0.028, 0.0165, 0.0065],
    ink: [0.33, 0.165, 0.02],
    wash: [0.96, 0.76, 0.4],
    washed: 0.5,
  },
  blued: {
    line: [0.24, 0.5, 1],
    lift: [0.012, 0.046, 0.19],
    ink: [0.012, 0.06, 0.27],
    wash: [0.08, 0.2, 0.55],
    washed: 0.85,
  },
  lapis: {
    line: [0.42, 0.62, 1],
    lift: [0.0045, 0.0215, 0.092],
    ink: [0.01, 0.045, 0.2],
    wash: [0.5, 0.66, 0.92],
    washed: 0.6,
  },
  ruby: {
    line: [1, 0.24, 0.2],
    lift: [0.42, 0.012, 0.028],
    ink: [0.32, 0.008, 0.02],
    wash: [0.72, 0.05, 0.07],
    washed: 1,
  },
  pearl: {
    line: [0.9, 0.93, 1],
    lift: [0.2, 0.24, 0.31],
    ink: [0.05, 0.065, 0.1],
    wash: [0.72, 0.77, 0.84],
    washed: 0.7,
  },
};
/** What a far line cools to by night, and what the hairs of an engraved shade are drawn in. */
const STEEL = vec3(0.1, 0.16, 0.3);

/** A pixel on a part's surface: where it lies, and how far a pixel reaches there each way. */
interface Surface {
  /** In the part's plane. */
  readonly p: V2;
  /** Out from the axis; on a hoop, along it. */
  readonly out: F;
  /** Round the axis (radians), and a radian's length there. */
  readonly round: F;
  readonly arm: F;
  /** A pixel's reach out, in the part's units; round; and along any direction in the part's plane. */
  readonly outward: F;
  readonly about: F;
  readonly reach: (way: V2) => F;
}

/**
 * The surface under a pixel. Its reach is measured along the part's own
 * directions from how its position changes across the page, never from how
 * an angle does, so nothing shows where the angle turns over.
 */
function surfaceOf(shape: Solid): Surface {
  const at = positionLocal;
  const dx = dFdx(at).toVar();
  const dy = dFdy(at).toVar();
  const reach = (way: V3): F =>
    abs(dot(dx, way))
      .add(abs(dot(dy, way)))
      .max(1e-6);
  const r = length(at.xy).max(1e-5).toVar();
  const radial = at.xy.div(r).toVar();
  const about = reach(vec3(radial.y.negate(), radial.x, 0)).toVar();
  const tube = shape.kind === "hoop" || shape.kind === "rod";
  return {
    p: at.xy,
    out: tube ? at.z : r,
    round: atan(at.y, at.x).toVar(),
    arm: r,
    outward: reach(tube ? vec3(0, 0, 1) : vec3(radial, 0)).toVar(),
    about,
    reach: (way) => reach(vec3(way, 0)),
  };
}

/** The ink of one engraving at a pixel, a contour `w` pixels wide. */
function engrave(e: Engraving, s: Surface, w: F): F {
  switch (e.kind) {
    case "rings": {
      let ink: F = float(0);
      for (const radius of e.radii) {
        ink = ink.max(stroke(s.out.sub(radius).div(s.outward), w.mul(0.72)).mul(0.8));
      }
      return ink;
    }
    case "scale": {
      const step1 = (2 * Math.PI) / e.ticks;
      const index = floor(s.round.div(step1).add(0.5));
      const off = s.round.sub(index.mul(step1)).mul(s.arm).div(s.about);
      const major = step(index.sub(floor(index.div(e.major)).mul(e.major)), 0.5);
      const span = Math.abs(e.to - e.from);
      const along = s.out.sub(e.from).div(e.to - e.from);
      const scaled = float(span).div(s.outward);
      const within = past(along.mul(scaled)).mul(
        past(mix(float(0.5), float(1), major).sub(along).mul(scaled)),
      );
      // Ticks closer than a pixel or two are a tint, never a moiré.
      const pitch = float(step1).mul(s.arm).div(s.about);
      const open = smoothstep(1.8, 3.4, pitch);
      const opened = smoothstep(1.8, 3.4, pitch.mul(e.major));
      const small = mix(float(0.16), stroke(off, w.mul(0.62)), open);
      const large = mix(float(0.1), stroke(off, w.mul(0.95)), opened);
      return mix(small, large.max(small.mul(0.4)), major).mul(within);
    }
    case "stripes": {
      const across = vec2(Math.cos(e.angle), Math.sin(e.angle));
      const off = fract(dot(s.p, across).div(e.pitch)).sub(0.5).mul(e.pitch).div(s.reach(across));
      const within = past(float(e.to).sub(s.out).div(s.outward));
      return stroke(off, w.mul(0.55)).mul(within).mul(0.34);
    }
    case "spiral": {
      // Archimedes': the radius rises one pitch a turn, so how far the nearest coil lies repeats.
      const pitch = (e.to - e.from) / e.coils;
      const q = s.out
        .sub(e.from)
        .div(pitch)
        .sub(s.round.div(2 * Math.PI));
      const off = fract(q.add(0.5)).sub(0.5).mul(pitch).div(s.outward);
      const within = past(s.out.sub(e.from).div(s.outward)).mul(
        past(float(e.to).sub(s.out).div(s.outward)),
      );
      return stroke(off, w.mul(0.95)).mul(within);
    }
    case "tympan":
      return tympan(s, e, w).ink;
    default:
      return e satisfies never;
  }
}

/** Degrees between two altitudes drawn on a tympan, and between two azimuths. */
const ALTITUDES = 10;
const AZIMUTHS = 15;

/** Pixels from `value` to the nearest whole `every`, a pixel reaching `reach`. */
const nearest = (value: F, every: number, reach: F): F =>
  fract(value.div(every).add(0.5)).sub(0.5).mul(every).div(reach);

/**
 * An astrolabe's plate, its edge the tropic of Capricorn: a
 * pixel's place is carried back onto the sphere (the projection of
 * `heavens.ts`, undone), its altitude and azimuth read, and the lines of
 * each inked; the equator and Cancer's tropic too. Under the horizon only
 * the line where twilight ends is drawn. `sky` is 1 over the horizon.
 */
function tympan(
  s: Surface,
  { latitude, radius }: Extract<Engraving, { kind: "tympan" }>,
  w: F,
): { readonly ink: F; readonly sky: F } {
  const q = s.p.mul(CAPRICORN / radius);
  const r2 = dot(q, q);
  const x = q.x.mul(2).div(r2.add(1));
  const y = q.y.mul(2).div(r2.add(1));
  const z = r2.oneMinus().div(r2.add(1));
  const [c, k] = [Math.cos(latitude), Math.sin(latitude)];
  const degrees = 180 / Math.PI;
  const altitude = asin(y.mul(c).add(z.mul(k)).clamp(-1, 1))
    .mul(degrees)
    .toVar();
  const north = z.mul(c).sub(y.mul(k)).toVar();
  const azimuth = atan(x, north).mul(degrees).toVar();
  const rise = fwidth(altitude).max(1e-4).toVar();
  // The azimuth's reach from its direction's, which has no seam where the angle turns over.
  const level = length(vec2(x, north)).max(1e-4);
  const turn = length(vec2(fwidth(x.div(level)), fwidth(north.div(level))))
    .mul(degrees)
    .max(1e-4)
    .toVar();
  const sky = past(altitude.div(rise)).toVar();
  const almucantars = stroke(nearest(altitude, ALTITUDES, rise), w.mul(0.62)).mul(0.62);
  const azimuths = stroke(nearest(azimuth, AZIMUTHS, turn), w.mul(0.5))
    .mul(smoothstep(4, 11, float(AZIMUTHS).div(turn)))
    .mul(0.4);
  const horizon = stroke(altitude.div(rise), w.mul(1.5));
  const twilight = stroke(altitude.add(18).div(rise), w.mul(0.7))
    .mul(step(fract(azimuth.div(4)), 0.55))
    .mul(0.6);
  const circle = (share: number) =>
    stroke(s.out.sub(radius * share).div(s.outward), w.mul(0.62)).mul(0.5);
  const cancer = Math.tan((Math.PI / 2 - OBLIQUITY) / 2) / CAPRICORN;
  const ink = almucantars
    .max(azimuths)
    .mul(sky)
    .max(horizon)
    .max(twilight)
    .max(circle(1 / CAPRICORN))
    .max(circle(cancer));
  return { ink, sky };
}

/**
 * Pixels in from a toothed rim: the roots' disc with a tooth standing on it,
 * each side of the tooth measured along its own normal, so its line is as
 * wide on a flank as on its tip. Where teeth are only a few pixels apart
 * their line is finer (`w`, a contour's), so they stay teeth.
 */
function toothEdge({ teeth, tooth, tip, root }: WheelLayout, s: Surface, w: F): F {
  const pitch = (Math.PI * 2) / teeth;
  const middle = floor(s.round.div(pitch)).add(0.5).mul(pitch).toVar();
  const [c, k] = [cos(middle).toVar(), sin(middle).toVar()];
  // The pixel seen from its own tooth, whose middle points along x.
  const at = vec2(dot(s.p, vec2(c, k)), dot(s.p, vec2(k.negate(), c))).toVar();
  const flank = (foot: number, head: number, side: 1 | -1): F => {
    const angle = (part: number) => (part - 0.5) * pitch;
    const [x0, y0] = [root * Math.cos(angle(foot)), root * Math.sin(angle(foot))];
    const [x1, y1] = [tip * Math.cos(angle(head)), tip * Math.sin(angle(head))];
    const size = Math.hypot(x1 - x0, y1 - y0) * side;
    const [nx, ny] = [-(y1 - y0) / size, (x1 - x0) / size];
    const way = vec2(c.mul(nx).sub(k.mul(ny)), k.mul(nx).add(c.mul(ny)));
    return dot(at.sub(vec2(x0, y0)), vec2(nx, ny)).div(s.reach(way));
  };
  const down = (radius: number): F => float(radius).sub(s.out).div(s.outward);
  const standing = min(
    down(tip),
    min(flank(tooth.rise, tooth.tip, 1), flank(tooth.root, tooth.fall, -1)),
  );
  const open = float(pitch).mul(s.arm).div(s.about).div(w.mul(7)).clamp(0.45, 1);
  return max(down(root), standing).div(open);
}

/** Pixels in from a wheel's edges (its teeth or rim, its windows, its bore), a contour `w` pixels wide. */
function wheelEdge(l: WheelLayout, s: Surface, w: F): F {
  const r = s.out;
  let edge: F = l.teeth > 0 ? toothEdge(l, s, w) : float(l.tip).sub(r).div(s.outward);
  if (l.inner > 0) edge = min(edge, r.sub(l.inner).div(s.outward));
  if (l.spokes > 0) {
    const pitch = (Math.PI * 2) / l.spokes;
    const middle = floor(s.round.div(pitch).add(0.5)).mul(pitch).toVar();
    const aside = vec2(sin(middle).negate(), cos(middle));
    const inSpoke = float(l.spoke / 2)
      .sub(abs(dot(s.p, aside)))
      .div(s.reach(aside));
    // A window is the band between hub and rim outside the spokes: the face's edge is the window's.
    const inRim = max(float(l.hub).sub(r), r.sub(l.rim)).div(s.outward);
    edge = min(edge, max(inRim, inSpoke));
  }
  return edge;
}

/** Pixels in from an arm's edges. */
function armEdge(profile: ReturnType<typeof armProfile>, { p, reach }: Surface): F {
  const [first] = profile;
  const last = profile.at(-1);
  if (first === undefined || last === undefined) return float(1e4);
  let half: F = float(first[1]);
  for (let i = 1; i < profile.length; i++) {
    const [x0, y0] = profile[i - 1] ?? first;
    const [x1, y1] = profile[i] ?? last;
    half = half.add(
      p.x
        .sub(x0)
        .div(x1 - x0)
        .clamp(0, 1)
        .mul(y1 - y0),
    );
  }
  // Its sides run all but along it, so a pixel reaches as far toward them as it does across it.
  return min(
    half.sub(abs(p.y)).div(reach(vec2(0, 1))),
    min(p.x.sub(first[0]), float(last[0]).sub(p.x)).div(reach(vec2(1, 0))),
  );
}

/** Pixels in from `shape`'s edges, a contour `w` pixels wide. */
function edgeOf(shape: Exclude<Solid, { kind: "rod" }>, s: Surface, w: F): F {
  switch (shape.kind) {
    case "wheel":
      return wheelEdge(wheelLayout(shape), s, w);
    case "hoop":
      return float(shape.width / 2)
        .sub(abs(s.out))
        .div(s.outward);
    case "arm":
      return armEdge(armProfile(shape), s);
    case "body":
      return float(shape.radius).sub(s.out).div(s.outward);
    default:
      return shape satisfies never;
  }
}

/** Dashes round a ring, about `length` long and as far apart (the part's units). */
function dashes(s: Surface, radius: number, pitch: number): F {
  const n = Math.max(8, Math.round((2 * Math.PI * radius) / pitch));
  const f = abs(fract(s.round.mul(n / (2 * Math.PI))).sub(0.5));
  return past(float(0.3).sub(f).mul(pitch).div(s.about));
}

/** Strokes ruled across the page at a slant, `tone` (0–1) of their spacing inked: an engraver's shade, which stays where the light is as the part turns. */
function ruled(u: AstralUniforms, tone: F): F {
  const spacing = u.ratio.mul(4);
  const at = screenCoordinate.x.add(screenCoordinate.y).mul(Math.SQRT1_2);
  const off = fract(at.div(spacing)).sub(0.5).mul(spacing);
  return stroke(off, tone.mul(u.ratio).mul(1.15));
}

/** How far a pixel lies behind the hero's plane, as its ink thins (`Mechanism.recede`), 0–1. */
function receding(u: AstralUniforms): F {
  const behind = positionWorld.z.negate().div(u.hero.w.max(1e-4)).sub(u.recede.x);
  return behind.div(u.recede.y).clamp(0, 1).mul(u.recede.z);
}

/** A colour's vec3. */
const rgb = (c: Rgb): V3 => vec3(...c);

/** A line's colour by night at a depth: its metal's, cooling to steel. */
export const nightInk = (line: V3, haze: F): V3 =>
  mix(line, STEEL, haze.mul(0.72)).mul(haze.mul(0.55).oneMinus());

/** What a solid is drawn with, decided when its material is made. */
interface Finish {
  readonly shape: Solid;
  /** Its far half is drawn dashed (`Mechanism.farDashed`). */
  readonly farDashed: boolean;
}

/** A solid's ink: its face the page raised a shade, its contour, its cuts and its shade (see the module). */
export function solidMaterial(
  u: AstralUniforms,
  tone: PageTone,
  grounds: Grounds,
  finish: Finish,
): MeshBasicNodeMaterial {
  const { shape } = finish;
  if (shape.kind === "body") return bodyMaterial(u, tone, grounds, shape);
  const material = new MeshBasicNodeMaterial();
  material.side = DoubleSide;
  const metal = INKS[shape.metal];
  material.colorNode = Fn(() => {
    const s = surfaceOf(shape);
    const p = frameAt().toVar();
    const haze = receding(u).toVar();
    // A far part's lines are finer, as well as fainter.
    const w = u.line.mul(haze.mul(0.4).oneMinus()).toVar();
    // Toward the key across the part, 1 at its lit edge: where its shade is ruled.
    const extent = shape.kind === "arm" ? shape.length : shape.kind === "wheel" ? shape.radius : 1;
    const centre = modelWorldMatrix.mul(vec4(0, 0, 0, 1)).xy;
    const lit = dot(positionWorld.xy.sub(centre), normalize(u.key.xy))
      .div(u.hero.w.max(1e-4).mul(extent))
      .toVar();
    // A flat part's face; a hoop is all face, a rod all line.
    const face =
      shape.kind === "rod"
        ? float(0)
        : shape.kind === "hoop"
          ? float(1)
          : step(0.9, abs(normalGeometry.z));
    const ink = float(shape.kind === "rod" ? 0.85 : 0).toVar();
    let raised: F = float(1);
    if (shape.kind !== "rod") {
      const contour = w.mul(shape.weight).toVar();
      ink.assign(edgeInk(edgeOf(shape, s, contour), contour));
    }
    if (shape.kind === "wheel" || shape.kind === "hoop") {
      for (const e of shape.engravings) {
        ink.assign(ink.max(engrave(e, s, w)));
        if (e.kind === "tympan") raised = tympan(s, e, w).sky.mul(0.92).add(0.08);
      }
    }
    if (shape.kind === "arm" && shape.ridged) {
      // A hand's two slopes: one catches the light.
      raised = mix(float(0.25), float(1.5), past(s.p.y.div(s.reach(vec2(0, 1)))));
    }
    if (finish.farDashed && shape.kind !== "rod" && shape.kind !== "arm") {
      const far = step(positionWorld.z, u.hero.w.mul(-0.012));
      ink.mulAssign(mix(float(1), dashes(s, shape.radius, 0.062), far));
    }
    ink.mulAssign(face.max(shape.kind === "rod" ? 1 : 0));
    const turned = dot(normalize(normalViewGeometry).mul(faceDirection), u.key);
    const shown = vec3(0, 0, 0).toVar();
    If(u.dark.greaterThan(0.5), () => {
      const line = nightInk(rgb(metal.line), haze);
      const lamp = bell(p.x.add(p.y.mul(0.35)).sub(u.gleam.x).div(0.16)).mul(u.gleam.y);
      // By night light is what is engraved: strokes on the side toward the key.
      const shade = ruled(u, smoothstep(0.05, 1.05, lit).mul(0.8)).mul(0.13);
      const body = tone
        .night(p)
        .add(rgb(metal.lift).mul(raised).mul(haze.mul(0.8).oneMinus()))
        .add(line.mul(shade).mul(face));
      const wall = tone.night(p).add(line.mul(smoothstep(-0.7, 0.9, turned).mul(0.3).add(0.07)));
      shown.assign(
        mix(mix(wall, body, face), grounds.ground.add(line.mul(lamp.mul(0.9).add(1))), ink),
      );
    }).Else(() => {
      const page = tone.paper(p);
      const drawn = rgb(metal.ink);
      const paper = mix(page, page.mul(rgb(metal.wash)), raised.min(1).mul(metal.washed));
      // On paper the shade is: strokes on the side away from it.
      const shade = ruled(u, smoothstep(0.05, 1.05, lit.negate()).mul(0.85)).mul(0.36);
      const wall = mix(page, drawn, smoothstep(-0.7, 0.9, turned).mul(-0.3).add(0.62));
      const flat = mix(mix(wall, paper, face), drawn, ink.max(shade.mul(face)));
      shown.assign(grounds.paint(mix(flat, page, haze.mul(0.66))));
    });
    return vec4(shown, 1);
  })();
  return material;
}

/** A globe as a disc: its day turned to the composition's star, its night ruled; the line between them is where it stands to the star. */
function bodyMaterial(
  u: AstralUniforms,
  tone: PageTone,
  grounds: Grounds,
  shape: Extract<Solid, { kind: "body" }>,
): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial();
  const metal = INKS[shape.metal];
  material.colorNode = Fn(() => {
    const s = surfaceOf(shape);
    const p = frameAt().toVar();
    const q = s.p.div(shape.radius);
    const centre = modelWorldMatrix.mul(vec4(0, 0, 0, 1)).xyz;
    const toStar = normalize(u.sun.sub(centre).add(vec3(1e-5, 0, 0)));
    const bulge = sqrt(float(1).sub(dot(q, q)).max(0));
    const facing = dot(vec3(q, bulge), toStar).toVar();
    const day = past(facing.div(fwidth(facing).max(1e-5))).toVar();
    const haze = receding(u);
    const contour = u.line.mul(shape.weight);
    const rim = edgeInk(edgeOf(shape, s, contour), contour).toVar();
    const shown = vec3(0, 0, 0).toVar();
    If(u.dark.greaterThan(0.5), () => {
      const line = nightInk(rgb(metal.line), haze);
      const lift = rgb(metal.lift).mul(2.6).add(line.mul(0.16));
      const dusk = tone
        .night(p)
        .add(rgb(metal.lift).mul(0.3))
        .add(line.mul(ruled(u, float(0.4)).mul(0.1)));
      shown.assign(mix(mix(dusk, tone.night(p).add(lift), day), grounds.ground.add(line), rim));
    }).Else(() => {
      const page = tone.paper(p);
      const wash = page.mul(rgb(metal.wash));
      const drawn = rgb(metal.ink);
      const dusk = mix(wash, drawn, ruled(u, float(0.9)).mul(0.5).add(0.42));
      const lit = mix(page, wash, 0.75);
      shown.assign(grounds.paint(mix(mix(mix(dusk, lit, day), drawn, rim), page, haze.mul(0.4))));
    });
    return vec4(shown, 1);
  })();
  return material;
}

/** A solid's halo: the page itself, set `depth` behind the solid (`haloDepth`), so what passes under breaks before it. */
export function haloMaterial(
  u: AstralUniforms,
  tone: PageTone,
  grounds: Grounds,
  depth: number,
): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial();
  material.side = DoubleSide;
  // Away from the eye, whatever way the part is turned: the projection keeps it where it was on the page.
  const back = vec4(0, 0, u.hero.w.mul(-depth), 0);
  material.vertexNode = cameraProjectionMatrix.mul(
    modelViewMatrix.mul(vec4(positionLocal, 1)).add(back),
  );
  material.colorNode = Fn(() => {
    const p = frameAt().toVar();
    return mix(grounds.paint(tone.paper(p)), tone.night(p), u.dark);
  })();
  return material;
}

/** How strongly a hidden line shows against the same line seen. */
const HIDDEN = 0.34;

/**
 * Where nearer parts cover a wheel, its circles go on as hidden lines,
 * dashed: drawn only where something already lies before it. A toothed one
 * is its pitch circle there, as a drawing office draws it.
 */
export function hiddenMaterial(
  u: AstralUniforms,
  grounds: Grounds,
  shape: Extract<Solid, { kind: "wheel" }>,
): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial();
  material.side = DoubleSide;
  material.transparent = true;
  material.depthWrite = false;
  material.depthFunc = GreaterDepth;
  const metal = INKS[shape.metal];
  const { inner, rim, spokes } = wheelLayout(shape);
  material.colorNode = Fn(() => {
    const s = surfaceOf(shape);
    const w = u.line.mul(0.85);
    const circle = (radius: number) => stroke(s.out.sub(radius).div(s.outward), w);
    let ink = circle(shape.radius);
    if (inner > 0) ink = ink.max(circle(inner));
    if (spokes > 0) ink = ink.max(circle(rim));
    // The near face's alone: the far one lies behind the wheel itself.
    const face = step(0.9, normalGeometry.z);
    const alpha = ink
      .mul(dashes(s, shape.radius, 0.1))
      .mul(face)
      .mul(HIDDEN);
    const night = grounds.ground.add(nightInk(rgb(metal.line), float(0.4)));
    return vec4(mix(grounds.paint(rgb(metal.ink)), night, u.dark), alpha);
  })();
  return material;
}

/** Figures engraved on a plate: flat ink. */
export function figureMaterial(
  u: AstralUniforms,
  grounds: Grounds,
  metal: Metal,
): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial();
  material.side = DoubleSide;
  const inks = INKS[metal];
  material.colorNode = Fn(() => {
    const haze = receding(u);
    const night = grounds.ground.add(nightInk(rgb(inks.line), haze));
    const day = grounds.paint(mix(rgb(inks.ink), grounds.page, haze.mul(0.66)));
    return vec4(mix(day, night, u.dark), 1);
  })();
  return material;
}

/** Each tone by night and on paper (linear). */
export const STAR_TONES: readonly StarTone[] = ["ivory", "gilt", "ice"];
const NIGHT_TONES: Readonly<Record<StarTone, Rgb>> = {
  ivory: [1, 0.95, 0.84],
  gilt: [1, 0.68, 0.28],
  ice: [0.55, 0.78, 1],
};
const DAY_TONES: Readonly<Record<StarTone, Rgb>> = {
  ivory: [0.02, 0.035, 0.085],
  gilt: [0.44, 0.23, 0.03],
  ice: [0.014, 0.07, 0.28],
};

/** The tone `index` names (`STAR_TONES`), from `table`. */
function toneOf(index: F, table: Readonly<Record<StarTone, Rgb>>): V3 {
  let colour: V3 = rgb(table.ivory);
  STAR_TONES.forEach((tone, i) => {
    if (i > 0) colour = mix(colour, rgb(table[tone]), step(i - 0.5, index));
  });
  return colour;
}

/** How far a star's quad reaches past its long point: its glow is nothing there. */
export const STAR_REACH = 1.25;
/** Where two of its points meet, against the long one. */
const WAIST = 0.13;

/**
 * An engraved star at `q` (its long point `reach`, the others `across` of
 * it, `px` a pixel there): how much of the pixel it covers, and how much of
 * that is the shaded side of its points. It is two crossed lozenges, every
 * point split down its middle with the shade on its clockwise side.
 */
function engravedStar(q: V2, reach: F, across: F, px: F): { readonly cover: F; readonly shade: F } {
  const at = abs(q);
  const lozenge = (along: F, aside: F, tip: F): F => {
    // The side runs from the tip through the waist, so it meets the axis at `foot`.
    const foot = tip.mul(WAIST).div(tip.sub(WAIST));
    return along
      .div(tip)
      .add(aside.div(foot))
      .sub(1)
      .div(length(vec2(float(1).div(tip), float(1).div(foot))));
  };
  const upright = lozenge(at.y, at.x, reach).toVar();
  const level = lozenge(at.x, at.y, reach.mul(across)).toVar();
  const cover = past(min(upright, level).negate().div(px));
  const clockwise = mix(q.y.negate().mul(q.x.sign()), q.x.mul(q.y.sign()), step(upright, level));
  return { cover, shade: past(clockwise.div(px)) };
}

/**
 * The stars' material: `shape` per star holds its tone, its other points'
 * share, its angle and whether it is the hub; `life` its brightness and its
 * points' reach this frame. The glow is a bell of light alone, whole across
 * the quad and nothing at its edge.
 */
export function starMaterial(
  u: AstralUniforms,
  grounds: Grounds,
  shape: InstancedBufferAttribute,
  life: InstancedBufferAttribute,
): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial();
  material.transparent = true;
  material.depthWrite = false;
  const own = instancedBufferAttribute<"vec4">(shape);
  const now = instancedDynamicBufferAttribute<"vec4">(life, "vec4");
  material.colorNode = Fn(() => {
    const from = uv()
      .sub(0.5)
      .mul(2 * STAR_REACH);
    const [c, s] = [cos(own.z), sin(own.z)];
    const q = vec2(from.x.mul(c).add(from.y.mul(s)), from.y.mul(c).sub(from.x.mul(s))).toVar();
    const px = fwidth(from.x).max(1e-5).toVar();
    const { cover, shade } = engravedStar(q, now.y.min(STAR_REACH * 0.96), own.y, px);
    // Too small to hold two sides, a star is one tone.
    const split = shade.mul(smoothstep(0.02, 0.09, px).oneMinus());
    const hub = own.w;
    const r = length(from);
    const glow = bell(r.div(0.2))
      .mul(0.3)
      .add(bell(r.div(0.48)).mul(mix(float(0.05), float(0.11), hub)))
      .mul(fall(0.7, STAR_REACH, r))
      .mul(u.dark);
    const night = toneOf(own.x, NIGHT_TONES);
    const lit = night.mul(split.mul(0.72).oneMinus());
    const day = mix(toneOf(own.x, DAY_TONES), grounds.page, split.oneMinus().mul(hub).mul(0.6));
    const ink = mix(grounds.paint(day), grounds.ground.add(mix(night, lit, cover)), u.dark);
    return vec4(ink, max(cover, glow).mul(now.x).min(1));
  })();
  return material;
}
