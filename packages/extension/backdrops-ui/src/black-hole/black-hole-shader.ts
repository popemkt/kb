/**
 * The Black hole backdrop's shader (T1): Gargantua, after Interstellar.
 *
 * - **Light bends.** Each pixel traces a null geodesic of the Schwarzschild
 *   metric (rs = 1) in the effective-force form a = −3/2 · h² · r̂ / r⁴, with
 *   h = |r × v| conserved, and steps that shrink near the hole. So the far
 *   side of the disk shows over the shadow and under it, a photon ring hugs
 *   the shadow where rays wind round it, and the stars behind are lensed.
 * - **The disk is gas, not a ring.** A slab whose scale height grows outward,
 *   sampled through its thickness: its density streams round the hole
 *   (inner gas laps the outer, so filaments shear; two crossfading copies
 *   keep the shear from winding them into rings), long azimuthal filaments,
 *   wisps that billow above and below the midplane, a fuzzy top and bottom.
 *   Emission and absorption are composited front to back; the gas is hottest
 *   at its inner edge and in the midplane, redder outward and upward,
 *   Doppler-beamed (brighter where it comes toward us) and redshifted near
 *   the hole. A write sets a hot flare orbiting in it.
 * - **Cheap.** It is drawn offscreen (`offscreenPass`) at a resolution the
 *   scene lowers when frames run long; each frame jitters where along its
 *   steps it samples and blends into the frames before it (`history`), so
 *   one sample a step converges to a smooth disk. The gas's noise is read
 *   from a bake, and a ray crosses the flat space past the disk in one
 *   closed-form step (`FAR`).
 * - **Dark** pages see it as light on black; **light** pages as an eclipse
 *   by day: a high-key sky, a charcoal shadow, the disk as threads of amber
 *   lit from the front (`amber`), burnt far out, gilt at its hot inner edge.
 */
import {
  Break,
  Fn,
  If,
  Loop,
  abs,
  asin,
  atan,
  clamp,
  cos,
  cross,
  dot,
  exp,
  float,
  fract,
  int,
  length,
  max,
  min,
  mix,
  normalize,
  pow,
  select,
  sin,
  smoothstep,
  sqrt,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import { Vector2 } from "three/webgpu";
import type { OffscreenInputs, PictureSampler, TslNode } from "@kb/scene-gpu";
import type { Grounds } from "../gpu/gpu-scene";
import { blackbody, fbm4, pnoise } from "../gpu/noise";
import { gargantuaTuning } from "./hole-tuning";
import { starsOf } from "./stars";

type F = TslNode<"float">;
type V3 = TslNode<"vec3">;

const INNER = 2.6;
const OUTER = 13;
/** Within this radius a step through the slab takes at least `RING_SAMPLES` (see `throughSlab`). */
const RING_RADIUS = 4.5;
const RING_SAMPLES = 3;
/** The camera's distance from the hole, in Schwarzschild radii. */
const DISTANCE = 40;
/** A hair of roll: authored, not level. */
const ROLL = -0.06;

export function blackHoleUniforms() {
  const tuned = gargantuaTuning({});
  return {
    time: uniform(0),
    dark: uniform(1),
    /** Where the hole sits, as shares of the frame (x from the left, y from the bottom). */
    center: uniform(new Vector2(0.63, 0.62)),
    /** The lens's focal length: the hole's size in the frame. */
    focal: uniform(2.3),
    inclination: uniform(0.105),
    azimuth: uniform(0),
    /** The most steps a ray takes, and samples per step through the slab. */
    steps: uniform(200, "int"),
    samples: uniform(2, "int"),
    /** A new jitter each frame, and how much of the new frame enters the history. */
    frame: uniform(0),
    blend: uniform(1),
    /** How bright the flare is, 0–1 (`reactions.stir`), and the owner's writes as a whole (`impulse`). */
    flare: uniform(0),
    pulse: uniform(0),
    flarePhase: uniform(0),
    calm: uniform(0),
    // The look's knobs (`gargantuaTuning`).
    /** How much of the Doppler factor's cube the gas's light takes. */
    beaming: uniform(tuned.beaming),
    /** The gas's temperature, scaled. */
    heat: uniform(tuned.heat),
  };
}
export type BlackHoleUniforms = ReturnType<typeof blackHoleUniforms>;

/** The gas's angular speed: the inner edge laps the outer, fast enough that the stream reads. */
const omega = (r: F): F => pow(r, -1.25).mul(2.6);
/**
 * Seconds a copy of the pattern is carried before it fades out: two copies,
 * half a period apart, crossfade, so the shear of differential rotation
 * never winds the gas into fine rings, however long the page is open.
 */
const FLOW = 14;
/** The slab's scale height, growing outward. */
const heightAt = (r: F): F => r.mul(0.022).add(0.05);

/** The radius a baked field covers, from `from` to `to`. */
interface BakedRadii {
  readonly from: number;
  readonly to: number;
}

/**
 * The gas's noise, baked once (`bakedGas` in `gargantua.ts`): each field is a fixed function of
 * where it is round the disk (in turns) and its radius, so the march reads
 * it rather than computing it at every sample. Time only moves where a field
 * is read (the stream carries it round), never the field itself.
 *
 * - **Streams** (r, g): the filaments of the two crossfading copies (the
 *   copies differ by their seed), long and fine: a coarse octave of 14 cells
 *   round and a fine one of 40.
 * - **Billows** (r, g, b): the copies' wisps, which rise into the slab's
 *   thickness (read where a point's height shifts them), and the slab's
 *   billowing top and bottom; all coarse.
 *
 * Each is periodic round the disk, so it is baked periodic across (one
 * turn), and fine enough that a read between its texels is the noise there
 * to a few thousandths.
 */
export const GAS_STREAMS = { width: 640, height: 1280 } as const;
export const GAS_BILLOWS = { width: 256, height: 384 } as const;
/** The streams' radii: the gas's whole extent, outside which it is nothing (`densityFn`'s `radial`). */
const STREAM_RADII: BakedRadii = { from: INNER * 0.9, to: OUTER };
/** The billows' radii: the gas's extent and as far as a wisp's height shifts its read. */
const BILLOW_RADII: BakedRadii = { from: 0, to: 16 };
/** Where the two copies' seeds put them in the noise. */
const COPY_SEEDS = [0, 53] as const;
/** How far a point's height (in scale heights) shifts its wisp's read: round, in turns, and out. */
const WISP_ROUND = 0.35 / 9;
const WISP_OUT = 0.9 / 1.4;

const radiusAt = (at: F, { from, to }: BakedRadii): F => at.mul(to - from).add(from);
const readAt = (turns: F, r: F, { from, to }: BakedRadii): TslNode<"vec2"> =>
  vec2(turns, r.sub(from).div(to - from));

/** One copy's filaments at `turns` round and radius `r`. */
const filaments = (turns: F, r: F, seed: number): F =>
  pnoise(vec2(turns.mul(14), r.mul(5).add(seed)), 14)
    .mul(0.55)
    .add(pnoise(vec2(turns.mul(40), r.mul(15).add(7 + seed)), 40).mul(0.45));

/** The streams' bake: a texel's turns across, its radius up. */
export function gasStreamsFragment(): TslNode<"vec4"> {
  return Fn(() => {
    const at = uv();
    const r = radiusAt(at.y, STREAM_RADII);
    const [a, b] = COPY_SEEDS;
    return vec4(filaments(at.x, r, a), filaments(at.x, r, b), 0, 1);
  })();
}

/** The billows' bake: a texel's turns across, its radius up. */
export function gasBillowsFragment(): TslNode<"vec4"> {
  return Fn(() => {
    const at = uv();
    const r = radiusAt(at.y, BILLOW_RADII);
    const wisps = (seed: number) => pnoise(vec2(at.x.mul(9), r.mul(1.4).add(20 + seed)), 9);
    const [a, b] = COPY_SEEDS;
    const billow = pnoise(vec2(at.x.mul(7), r.mul(1.1).add(40)), 7);
    return vec4(wisps(a), wisps(b), billow, 1);
  })();
}

/** The gas's baked fields, as the march reads them (`gasStreamsFragment`, `gasBillowsFragment`). */
export interface BakedGas {
  readonly streams: PictureSampler;
  readonly billows: PictureSampler;
}

/** The gas at `c` (radius `r`): its density, and how near the midplane it is (1 at it). */
function densityFn(u: BlackHoleUniforms, { streams, billows }: BakedGas) {
  const fn = Fn(([c, r]: readonly [V3, F]) => {
    const angle = atan(c.z, c.x);
    const y = c.y.div(heightAt(r));
    // A copy is its channel of each field: the first copy's the first, the second's the second.
    const copy = (carried: F, channel: "x" | "y") => {
      const turns = angle.sub(omega(r).mul(carried)).div(6.2832);
      const filament = streams(readAt(turns, r, STREAM_RADII))[channel];
      const wisps = billows(
        readAt(turns.add(y.mul(WISP_ROUND)), r.add(y.mul(WISP_OUT)), BILLOW_RADII),
      )[channel];
      return filament.mul(1.35).sub(0.32).add(wisps.sub(0.5).mul(0.6));
    };
    const a = fract(u.time.div(FLOW));
    const b = fract(u.time.div(FLOW).add(0.5));
    const weight = float(1).sub(a.mul(2).sub(1).abs());
    const gas = copy(a.mul(FLOW), "x")
      .mul(weight)
      .add(copy(b.mul(FLOW), "y").mul(float(1).sub(weight)))
      .clamp(0, 1.5);
    // The slab's top and bottom billow on a slow, rigid turn: no shear to wind them.
    const turns = angle.sub(u.time.mul(0.25)).div(6.2832);
    const billow = float(1).add(
      billows(readAt(turns, r, BILLOW_RADII))
        .z.sub(0.5)
        .mul(1.1),
    );
    const vertical = exp(y.mul(y).div(billow.mul(billow).mul(0.9)).negate());
    const radial = smoothstep(INNER * 0.9, INNER * 1.25, r).mul(smoothstep(OUTER, OUTER * 0.5, r));
    return vec2(radial.mul(vertical).mul(pow(gas, 3)).mul(1.8), vertical);
  }).setLayout({
    name: "kbDiskDensity",
    type: "vec2",
    inputs: [
      { name: "c", type: "vec3" },
      { name: "r", type: "float" },
    ],
  });
  return (c: V3, r: F) => fn(c, r);
}

/** The stars behind: two faint layers, fine and finer (`stars.ts`). */
const starsFn = starsOf("kbHoleStars", [
  { cells: 160, sparse: 0.975, gain: 0.7, sharpness: 60, salt: 0 },
  { cells: 380, sparse: 0.955, gain: 0.3, sharpness: 90, salt: 31 },
]);

/** The light page's sky, lensed like the stars: high-key haze with a little structure. */
function daySky(page: V3, d: V3): V3 {
  const sp = vec2(atan(d.z, d.x), asin(clamp(d.y, -1, 1)));
  const haze = fbm4(sp.mul(vec2(3, 6)).add(3));
  return page
    .mul(haze.sub(0.5).mul(0.06).add(1))
    .mul(mix(vec3(1, 1, 1), vec3(1.03, 0.99, 0.93), smoothstep(-0.3, 0.4, sp.y)));
}

/** The gas by day, amber: burnt where it is cool, honey, and gold where it is hottest. */
const BURNT = vec3(0.17, 0.05, 0.011);
const HONEY = vec3(0.5, 0.18, 0.026);
const GILT = vec3(0.95, 0.52, 0.15);

/**
 * The gas's own colour by day, lit from the front: gilt at its hot inner
 * edge, burnt amber far out, and in it the filaments, the dense ones
 * darker, so the stream reads as threads and never as a wash. The side
 * coming toward us is the paler.
 */
const amber = (heat: F, gas: TslNode<"vec2">, beam: F): V3 =>
  mix(mix(BURNT, HONEY, smoothstep(0.18, 0.62, heat)), GILT, smoothstep(0.55, 0.98, heat))
    .mul(mix(1.35, 0.5, smoothstep(0.02, 0.7, gas.x)))
    .mul(gas.y.mul(0.45).add(0.65))
    .mul(clamp(beam.mul(0.42).add(0.66), 0.6, 1.5));

/** What a ray's step through the slab reads and accumulates into. */
interface SlabStep {
  readonly u: BlackHoleUniforms;
  readonly density: (c: V3, r: F) => TslNode<"vec2">;
  readonly from: V3;
  readonly to: V3;
  readonly ray: V3;
  readonly jitter: F;
  readonly sigmaScale: F;
  readonly fade: F;
  readonly light: V3;
  readonly dust: V3;
  readonly through: F;
}

/** One step of a ray through the disk's slab: its samples' emission and dust, and what they absorb. */
function throughSlab({
  u,
  density,
  from: p,
  to: next,
  ray: v,
  jitter,
  sigmaScale,
  fade,
  light,
  dust,
  through,
}: SlabStep): void {
  // Near the inner edge, where the rays that wind round the hole cross the slab
  // and draw the photon ring, a step takes at least RING_SAMPLES samples: one
  // can miss so thin a crossing, and the ring breaks into dashes.
  const mid = p.add(next).mul(0.5);
  const each = float(u.samples);
  const samples = select(
    length(vec2(mid.x, mid.z)).lessThan(RING_RADIUS),
    max(each, RING_SAMPLES),
    each,
  ).toVar();
  const count = int(samples);
  const ds = length(next.sub(p)).div(samples);
  Loop({ start: 0, end: count, type: "int", condition: "<" }, ({ i }) => {
    const c = mix(p, next, float(i).add(jitter).div(samples)).toVar();
    const cr = length(vec2(c.x, c.z));
    const gas = density(c, cr).toVar();
    If(gas.x.greaterThan(0.002), () => {
      // The thin-disk profile, cooler (redder) away from the midplane.
      const x = float(INNER).div(cr);
      const heat = pow(x, 0.75)
        .mul(pow(max(float(1).sub(sqrt(x.mul(0.9))), 0), 0.25))
        .mul(2.1)
        .mul(mix(0.62, 1, gas.y));
      const speed = clamp(sqrt(float(0.5).div(cr.sub(1))), 0, 0.62);
      const velocity = normalize(vec3(c.z.negate(), 0, c.x)).mul(speed);
      const toward = normalize(v).negate();
      const g = sqrt(float(1).sub(dot(velocity, velocity)))
        .div(float(1).sub(dot(velocity, toward)))
        .mul(sqrt(float(1).sub(float(1).div(cr))));
      const beam = mix(1, g.mul(g).mul(g), u.beaming);
      const angle = u.flarePhase.add(omega(float(5)).mul(u.time));
      const toFlare = vec2(c.x, c.z).sub(vec2(cos(angle), sin(angle)).mul(5));
      const flare = vec3(1, 0.85, 0.65)
        .mul(exp(dot(toFlare, toFlare).mul(-1.4)))
        .mul(u.flare)
        .mul(7);
      const emitted = blackbody(heat.mul(g).mul(2.7).add(1.5).mul(u.heat))
        .mul(pow(heat, 3.5).mul(2.1).add(0.05))
        .add(flare)
        .mul(beam)
        .mul(fade);
      const absorbed = float(1).sub(exp(gas.x.mul(sigmaScale).mul(ds).negate()));
      light.addAssign(emitted.mul(through.mul(absorbed)));
      dust.addAssign(
        amber(heat, gas, beam)
          .add(flare.mul(0.12))
          .mul(fade.mul(0.4).add(0.6))
          .mul(through.mul(absorbed)),
      );
      through.mulAssign(float(1).sub(absorbed));
    });
  });
}

/**
 * Beyond this radius space is all but flat and holds no gas (the slab ends
 * at `OUTER`): a ray crosses it in one step, its bend added in closed form,
 * rather than marching. Within it the march runs as ever, so all the disk,
 * its arch, the ring and the shadow are traced in full; marched, half a
 * ray's steps would fall out here.
 */
const FAR = OUTER + 2;
/** A march step where a ray enters `FAR`: the span its entry is jittered over, as the march's start was. */
const FAR_STEP = FAR * 0.04 - 0.02;

/** s − s³/3: how much a straight ray has bent by where it stands, s = sin θ = l / r along it. */
const bent = (s: F): F => s.sub(s.mul(s).mul(s).div(3));

/**
 * The straight line through `p` along the unit `d`: how far along it `p`
 * stands from where it passes nearest the hole (`l`), how near that is
 * (`b`), and the way out from the hole to there (`out`).
 */
function lineOf(p: V3, d: V3) {
  const l = dot(p, d);
  const nearest = p.sub(d.mul(l));
  const b = max(length(nearest), 1e-4);
  return { l, b, nearest, out: nearest.div(b) };
}

/**
 * A ray from `p` along the unit `d`, carried in to radius `to`: where it
 * stands there and its velocity. The bend over the way, to first order
 * (the weak field's), in closed form: the force `−3/2·h²·r̂/r⁴` integrated
 * along the straight line, for both the velocity and the way it drifts.
 */
function flightIn(p: V3, d: V3, to: F) {
  const { l, b, nearest, out } = lineOf(p, d);
  const r1 = length(p);
  const s1 = l.div(r1);
  const l2 = sqrt(max(to.mul(to).sub(b.mul(b)), 0)).negate();
  const s2 = l2.div(to);
  const along = l2.sub(l);
  const b2 = b.mul(b);
  const r1Cubed = r1.mul(r1).mul(r1);
  const kick = out
    .mul(bent(s2).sub(bent(s1)).mul(-1.5).div(b))
    .add(d.mul(b2.mul(0.5).mul(float(1).div(to.mul(to).mul(to)).sub(float(1).div(r1Cubed)))));
  const swept = (r: F): F => r.mul(r).mul(2).sub(b2).div(r.mul(3));
  const drift = out
    .mul(swept(to).sub(swept(r1)).sub(bent(s1).mul(along)).mul(-1.5).div(b))
    .add(d.mul(s2.sub(s1).mul(0.5).sub(b2.mul(0.5).div(r1Cubed).mul(along))));
  return { at: nearest.add(d.mul(l2)).add(drift), velocity: d.add(kick) };
}

/**
 * Where a ray from `p` along the unit `d` is headed once it has left for
 * good: its bend from there to infinity, the weak field's first order and
 * Schwarzschild's second (`15π/16b²` over a whole pass), the share of a
 * whole pass that is still ahead of it.
 */
function flightOut(p: V3, d: V3): V3 {
  const { l, b, out } = lineOf(p, d);
  const r = length(p);
  const ahead = float(2 / 3).sub(bent(l.div(r)));
  const bend = ahead.mul(
    float(1.5)
      .div(b)
      .add(float(((15 * Math.PI) / 16) * 0.75).div(b.mul(b))),
  );
  return d.sub(out.mul(bend)).sub(d.mul(b.mul(b).mul(0.5).div(r.mul(r).mul(r))));
}

/** The camera, on a sphere round the hole, and its ray through this frame's point in the texel at `at`. */
function cameraRay(u: BlackHoleUniforms, at: TslNode<"vec2">, size: TslNode<"vec2">) {
  const aspect = size.x.div(size.y);
  // Each frame's rays leave from a new point inside their texel (an R2 sequence),
  // so the history antialiases what is finer than a texel: the photon ring and the
  // filaments' edges, which a fixed grid draws as dashes and moiré.
  const subpixel = fract(u.frame.mul(vec2(0.7548777, 0.5698403)))
    .sub(0.5)
    .div(size);
  const ray = at.add(subpixel);
  const flat = vec2(ray.x.sub(u.center.x).mul(aspect), ray.y.sub(u.center.y));
  const q = vec2(
    flat.x.mul(Math.cos(ROLL)).sub(flat.y.mul(Math.sin(ROLL))),
    flat.x.mul(Math.sin(ROLL)).add(flat.y.mul(Math.cos(ROLL))),
  );
  // A camera on a sphere round the hole: the pointer tilts and swings it.
  const eye = vec3(
    cos(u.inclination).mul(sin(u.azimuth)),
    sin(u.inclination),
    cos(u.inclination).mul(cos(u.azimuth)).negate(),
  ).mul(DISTANCE);
  const forward = normalize(eye.negate());
  const right = normalize(cross(vec3(0, 1, 0), forward));
  const up = cross(forward, right);
  const v = normalize(forward.mul(u.focal).add(right.mul(q.x)).add(up.mul(q.y))).toVar();
  return { eye, v };
}

/**
 * The offscreen pass: one frame of the hole, blended into the history.
 * Night is light over the stage's ground; day is composed in the page's
 * own terms and painted through the curve (`Grounds`).
 */
export function blackHoleFragment(
  u: BlackHoleUniforms,
  gas: BakedGas,
  { history, size }: OffscreenInputs,
  { ground, page, paint }: Grounds,
): TslNode<"vec4"> {
  const density = densityFn(u, gas);
  return Fn(() => {
    const at = uv();
    const { eye, v } = cameraRay(u, at, size);
    // Interleaved gradient noise, moved each frame: where in each step this frame samples.
    const pixel = at.mul(size).floor();
    const jitter = fract(
      fract(dot(pixel, vec2(0.06711056, 0.00583715)))
        .mul(52.9829189)
        .add(u.frame.mul(0.618034)),
    );
    // The ray flies in to `FAR` and the march starts a jittered part of a step inside
    // it: the steps of a ray that winds round the hole land somewhere new each frame,
    // and the history draws the photon ring whole instead of in dashes. A ray that
    // passes wide of `FAR` never marches: it flies by.
    const enter = jitter.mul(FAR_STEP).add(FAR);
    const passing = lineOf(eye, v);
    const marches = passing.b.lessThan(enter);
    const flown = flightIn(eye, v, enter);
    const p = vec3(flown.at).toVar();
    v.assign(select(marches, flown.velocity, flightOut(eye, v)));
    const angular = cross(p, v);
    const h2 = dot(angular, angular);
    const light = vec3(0, 0, 0).toVar();
    const dust = vec3(0, 0, 0).toVar();
    const through = float(1).toVar();
    const swallowed = float(0).toVar();
    const nearest = select(marches, float(99), passing.b).toVar();
    const sigmaScale = mix(15, 3.2, u.dark);
    // By day the arcs over and under the shadow are the disk seen face on, a thin veil of it: the
    // gas is denser, so they keep their contour on a white page.
    // Typing dims the disk a little and each keystroke breathes into it; a write flares.
    const fade = float(1).sub(u.calm.mul(0.35)).add(u.pulse.mul(0.4));

    const steps = select(marches, u.steps, int(0));
    Loop({ start: 0, end: steps, type: "int", condition: "<" }, () => {
      const r2 = dot(p, p);
      const r = sqrt(r2);
      nearest.assign(min(nearest, r));
      If(r.lessThan(1), () => {
        swallowed.assign(1);
        Break();
      });
      // Out past `FAR` and leaving: the rest of its way is a flight.
      If(r.greaterThan(FAR).and(dot(p, v).greaterThan(0)), () => {
        v.assign(flightOut(p, normalize(v)));
        Break();
      });
      const dt = clamp(r.mul(0.04).sub(0.02), 0.02, 1.2).toVar();
      If(
        abs(p.y)
          .lessThan(heightAt(r).mul(3.5))
          .and(r.lessThan(OUTER + 1)),
        () => {
          dt.assign(min(dt, r.mul(0.025).add(0.12)));
        },
      );
      v.addAssign(p.mul(h2.mul(-1.5).div(r2.mul(r2).mul(r))).mul(dt));
      const next = p.add(v.mul(dt)).toVar();
      const mid = p.add(next).mul(0.5);
      const rm = length(vec2(mid.x, mid.z));
      const inRing = rm.greaterThan(INNER * 0.85).and(rm.lessThan(OUTER));
      const nearSlab = min(abs(p.y), abs(next.y))
        .lessThan(heightAt(rm).mul(3.2))
        .or(p.y.mul(next.y).lessThan(0));
      If(inRing.and(nearSlab), () => {
        throughSlab({
          u,
          density,
          from: p,
          to: next,
          ray: v,
          jitter,
          sigmaScale,
          fade,
          light,
          dust,
          through,
        });
      });
      p.assign(next);
      If(through.lessThan(0.02), () => {
        Break();
      });
    });

    const away = normalize(v);
    // Dark: light on black, the stars lensed behind it.
    const night = mix(ground.add(starsFn(away)), vec3(0, 0, 0), swallowed)
      .mul(through)
      .add(light);
    // Light: an eclipse by day. The sky dims round the hole, as at totality.
    // The shadow's rim eased over the last rays that escape (closest to ~1.5, the
    // photon sphere), so the charcoal disc has an edge, not a staircase.
    const shade = max(swallowed, smoothstep(1.8, 1.5, nearest));
    const sky = mix(daySky(page, away), vec3(0.016, 0.012, 0.011), shade).mul(
      float(1).sub(exp(max(nearest.sub(1.5), 0).mul(-0.45)).mul(0.38)),
    );
    const day = paint(sky.mul(through).add(dust.mul(page)).add(light.mul(0.05)));
    const frame = mix(day, night, u.dark);
    return vec4(mix(history(at).rgb, frame, u.blend), 1);
  })();
}
