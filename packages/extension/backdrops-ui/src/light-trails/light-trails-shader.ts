/**
 * Light trails' shader (T1): a long exposure. Every strand and veil
 * (`trails.ts`) is drawn onto a plate, where light only ever adds up, and
 * the frame develops the plate for its page.
 *
 * - **Two plates.** The veils are soft, so theirs is drawn at a share of the
 *   frame's pixels, which the frame meter lowers. The strands' plate is the
 *   canvas's own pixels at every quality.
 * - **A strand is a strip along its trail**, wide enough for its profile and
 *   no wider: a gaussian across it, never narrower than the pixel can hold,
 *   whose area is the light it carries. So it is as bright at any angle and
 *   any subpixel place, it dims as it falls out of focus, and moving it a
 *   tenth of a pixel moves it a tenth of a pixel. A line that carries more
 *   light than a pixel can show spreads instead of clipping to a stair, as
 *   film halates.
 * - **Three things move, each by a physics of its own**, and none by
 *   another's: a ray by its own string (`strings.ts`), a mote as a body
 *   (`motes.ts`), and the veils by the air they hang in (`slipstream.ts`),
 *   which carries their developed plate rather than their trails.
 * - **Nothing is painted where the trails burn.** Their strands run together
 *   there, and their light adds up.
 * - **Development.** On a dark page the plate is the light. On a light page
 *   it is the density of ink: each strand leaves what it takes from the
 *   paper, crossings multiply, and where the plate is burnt through the
 *   paper itself shows, white between its colours (`Grounds`).
 */
import {
  Fn,
  attribute,
  cos,
  dFdx,
  dFdy,
  exp,
  float,
  floor,
  fract,
  int,
  ivec2,
  log2,
  max,
  mix,
  positionGeometry,
  screenUV,
  sin,
  smoothstep,
  sqrt,
  texture,
  textureLoad,
  uniform,
  varyingProperty,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import { Matrix3, Vector2, Vector3, type DataTexture } from "three/webgpu";
import type { PictureSampler, TslNode } from "@kb/scene-gpu";
import type { Grounds } from "../gpu/gpu-scene";
import { fbm4, gnoise } from "../gpu/noise";
import type { textScrim } from "../gpu/text-scrim";
import { PER_SECOND, SOURCE, TICKS } from "./echo";
import { FIRST, NODES, SPACING } from "./lanes";
import { STOPS } from "./palettes";
import { CELL, COLUMNS, LINES } from "./slipstream";

type F = TslNode<"float">;
type V2 = TslNode<"vec2">;
type V3 = TslNode<"vec3">;
type V4 = TslNode<"vec4">;

/** The least a line's gaussian spreads (device pixels): crisp, and finer than this it would crawl. */
const FINEST = 0.62;
/** The most light a pixel of one line shows before the line spreads. */
const HOLDS = 0.95;
const ROOT_TAU = Math.sqrt(Math.PI * 2);

/** Everything the CPU sets. Lengths are hero units unless they say otherwise. */
export function trailUniforms() {
  return {
    /** The burn, frame units, and the hero's scale. */
    hero: uniform(new Vector3(0, 0, 1)),
    aspect: uniform(1),
    /** A CSS pixel, and a device pixel. */
    css: uniform(1 / 360),
    device: uniform(1 / 360),
    /** How many texels high the veils' plate is. */
    veilLines: uniform(360),
    /** Where the eye stands off its rest: trails slide by their depth. */
    eye: uniform(new Vector2()),
    time: uniform(0),
    /** How many entries of the writes' echo ago the newest was kept. */
    since: uniform(0),
    dark: uniform(1),
    colours: STOPS.map(() => uniform(new Vector3())),
    turn: uniform(new Matrix3()),
    fan: uniform(1),
    knot: uniform(1),
    veils: uniform(1),
    depth: uniform(1),
    flow: uniform(1),
  };
}
export type TrailUniforms = ReturnType<typeof trailUniforms>;

const spine = attribute<"vec4">("spine", "vec4");
const form = attribute<"vec4">("form", "vec4");
const place = attribute<"vec4">("place", "vec4");
const look = attribute<"vec4">("look", "vec4");
const span = attribute<"vec4">("span", "vec4");
const run = attribute<"vec4">("run", "vec4");
const mote = attribute<"vec4">("mote", "vec4");
const glow = attribute<"vec4">("glow", "vec4");
const body = attribute<"vec4">("body", "vec4");

/** Sample the same exposure for every layer, including the air and the core. */
function ramp(u: TrailUniforms, tone: F): V3 {
  return u.colours.reduce<V3>(
    (colour, stop, i) =>
      i === 0 ? stop : mix(colour, stop, smoothstep(STOPS[i - 1] ?? 0, STOPS[i] ?? 1, tone)),
    vec3(0),
  );
}

/** What a uniform cubic B-spline gives each of the four nodes about a place `t` of the way between the middle two. */
const spline = (t: F): readonly [F, F, F, F] => [
  t.oneMinus().pow(3).div(6),
  t.mul(t).mul(t.mul(3).sub(6)).add(4).div(6),
  t
    .mul(t.mul(t.mul(-3).add(3)).add(3))
    .add(1)
    .div(6),
  t.pow(3).div(6),
];

/** How far a ray is bent at arc length `s`, and the glint passing (`strings.ts`); smooth between nodes. */
function strung(rays: DataTexture, s: F, row: F): V2 {
  const at = s
    .sub(FIRST)
    .div(SPACING)
    .clamp(1, NODES - 3)
    .toVar();
  const i = floor(at).toVar();
  const [a, b, c, d] = spline(at.sub(i).toVar());
  const node = (k: number) => textureLoad(rays, ivec2(int(i.add(k)), int(row))).xy;
  return node(-1).mul(a).add(node(0).mul(b)).add(node(1).mul(c)).add(node(2).mul(d));
}

/** What of the owner's writes is passing `x` now, for light that runs out at `pace` (`echo.ts`). */
function passing(u: TrailUniforms, echo: DataTexture, x: F, pace: number): F {
  const back = x
    .sub(SOURCE)
    .abs()
    .mul(PER_SECOND / pace)
    .add(u.since)
    .clamp(0, TICKS - 2)
    .toVar();
  const whole = floor(back).toVar();
  const entry = (k: number) => textureLoad(echo, ivec2(int(whole.add(k)), int(0))).x;
  return mix(entry(0), entry(1), back.sub(whole));
}

/** One read for two nodes, the first `first` past `from`: between them by their weights. */
const between = (low: F, high: F, from: F, first: number): F =>
  from.add(first + 0.5).add(high.div(low.add(high)));

/** How far the air has carried what is at a place `p` of the frame (`slipstream.ts`): a cubic B-spline of its cells, in four reads. */
function carried(cells: DataTexture, p: V2): V2 {
  const size = vec2(COLUMNS, LINES);
  const at = p.div(CELL).add(size.sub(1).mul(0.5)).toVar();
  const i = floor(at).toVar();
  const t = at.sub(i).toVar();
  const [ax, bx, cx, dx] = spline(t.x);
  const [ay, by, cy, dy] = spline(t.y);
  const picture = texture(cells);
  const [x0, x1] = [between(ax, bx, i.x, -1).toVar(), between(cx, dx, i.x, 1).toVar()];
  const [y0, y1] = [between(ay, by, i.y, -1).toVar(), between(cy, dy, i.y, 1).toVar()];
  const read = (x: F, y: F) => picture.sample(vec2(x, y).div(size)).xy;
  const [wx, wy] = [cx.add(dx).toVar(), cy.add(dy).toVar()];
  return mix(mix(read(x0, y0), read(x1, y0), wx), mix(read(x0, y1), read(x1, y1), wx), wy);
}

/** From hero units to clip space. */
const toClip = (u: TrailUniforms, at: V2): V4 => {
  const p = at.mul(u.hero.z).add(u.hero.xy);
  return vec4(p.x.div(u.aspect).mul(2), p.y.mul(2), 0, 1);
};

/** How far out of focus something `behind` the burn is (CSS pixels). */
const blurOf = (u: TrailUniforms, behind: F): F =>
  behind.abs().pow(1.35).mul(u.depth).mul(4.4).toVar();

/** Toward the head's rows everything dies out at a height of its own, by its `draw`. */
const settledAt = (u: TrailUniforms, at: V2, draw: F): F => {
  const low = fract(draw).mul(0.2).sub(0.47).toVar();
  return smoothstep(low, low.add(0.2), at.y.mul(u.hero.z).add(u.hero.y));
};

/** Where a line lies at a vertex of its trail, `off` its rest there, how far back, and how lit. */
function lineAt(u: TrailUniforms, off: F) {
  const s = positionGeometry.y;
  const angle = place.y.add(form.y).add(u.time.mul(place.z)).toVar();
  const across = place.x.mul(cos(angle)).mul(form.x).mul(u.fan).add(off);
  const behind = place.w.add(sin(angle).mul(place.x).mul(form.x).mul(1.6)).toVar();
  const at = spine.xy.add(spine.zw.mul(across)).add(u.eye.mul(behind.negate())).toVar();
  const exposed = smoothstep(span.x, span.x.add(look.w), s).mul(
    smoothstep(span.y.sub(look.w), span.y, s).oneMinus(),
  );
  const settled = settledAt(u, at, look.z.mul(7.31).add(place.y));
  return { s, at, behind, lit: positionGeometry.z.mul(exposed).mul(settled) };
}

/** The strands' plate: one instance a fibre, the strip along its trail. */
export function strandLines(u: TrailUniforms, rays: DataTexture, echo: DataTexture) {
  const vLine = varyingProperty("vec4", "vLine");
  const vInk = varyingProperty("vec4", "vInk");
  const vHeat = varyingProperty("float", "vHeat");
  const vertex = Fn(() => {
    const string = strung(rays, positionGeometry.y, span.z).toVar();
    // The path itself breathes, slowly, each trail out of step with the next.
    const sway = sin(positionGeometry.y.mul(1.3).sub(u.time.mul(0.16)).add(span.w.mul(2.4)))
      .mul(0.0045)
      .add(sin(positionGeometry.y.mul(0.61).add(u.time.mul(0.093)).add(span.w)).mul(0.006));
    const line = lineAt(u, string.x.add(sway));
    const heat = form.z.mul(u.knot).toVar();
    // Out of focus: wider, never brighter, so its light thins out.
    const blur = blurOf(u, line.behind);
    // A glint is light of its own: as bright on the faintest ray as on the first.
    const glint = string.y.mul(line.lit).toVar();
    const area = look.y
      .mul(line.lit)
      .mul(heat.mul(3.6).add(1))
      .mul(passing(u, echo, line.at.x, 1.9).mul(1.5).add(1))
      .add(glint.mul(0.6))
      .toVar();
    // CSS pixels: the pixel's own filter, the line's width, its blur, what the heat spreads, and what one pixel cannot hold.
    const sigma = sqrt(
      u.device
        .div(u.css)
        .mul(FINEST)
        .pow(2)
        .add(look.x.pow(2))
        .add(blur.pow(2))
        .add(heat.mul(heat).mul(2.1).pow(2))
        .add(area.div(ROOT_TAU * HOLDS).pow(2)),
    ).toVar();
    const skirt = heat.mul(heat).mul(9).add(2.6).toVar();
    const pad = max(sigma.mul(3.4), skirt.mul(3.6))
      .mul(smoothstep(0.0004, 0.004, area))
      .toVar();
    const off = positionGeometry.x.mul(pad);
    vLine.assign(vec4(off, sigma, skirt, line.s));
    const tone = mix(form.w.add(run.w), float(0.5), glint.min(1).mul(0.6));
    vInk.assign(vec4(ramp(u, tone), area));
    vHeat.assign(heat);
    return toClip(u, line.at.add(spine.zw.mul(off.mul(u.css))));
  });
  const fragment = Fn(() => {
    const off = vLine.x;
    const sigma = vLine.y;
    const s = vLine.w;
    const phase = look.z;
    // The light still running: packets with a sharp head and a long tail, moving downstream.
    const apart = run.x;
    const behindHead = fract(u.time.mul(run.y).sub(s).div(apart).add(phase));
    const packet = exp(behindHead.mul(-6.5)).mul(smoothstep(0, 0.035, behindHead));
    const strength = run.z.mul(u.flow);
    const flowing = packet.mul(2.6).sub(0.32).mul(strength).add(1).max(0.05);
    const core = exp(off.div(sigma).pow(2).mul(-0.5)).div(sigma.mul(ROOT_TAU));
    const skirt = exp(off.abs().div(vLine.z).negate()).div(vLine.z).mul(0.045);
    const amount = core.add(skirt).mul(vInk.w).mul(flowing);
    // How burnt the plate is, for a light page: only where the light is broad, so it never flickers along a hairline.
    const burn = vHeat.mul(core).mul(vInk.w);
    return vec4(vInk.xyz.mul(amount), burn);
  });
  return { vertex: vertex(), fragment: fragment() };
}

/** The motes, on the strands' plate: one instance a body, drawn out the way it moves for as long as the shutter saw it. */
export function moteSprites(u: TrailUniforms) {
  const vMote = varyingProperty("vec4", "vMote");
  const vertex = Fn(() => {
    const at = mote.xy.sub(u.eye.mul(glow.x)).toVar();
    const wide = sqrt(
      u.device.div(u.css).mul(FINEST).pow(2).add(body.x.pow(2)).add(blurOf(u, glow.x).pow(2)),
    ).toVar();
    const rests = wide.mul(body.y).toVar();
    const long = rests.add(glow.w.div(u.css).mul(0.42)).toVar();
    // Drawn out, its light is spread along the way it went; not all of it, or a thrown mote would go out.
    const shown = glow.y
      .mul(settledAt(u, at, body.z))
      .mul(mix(float(0.24), float(0.42), u.dark))
      .mul(sqrt(rests.div(long)))
      .div(wide.mul(wide));
    vMote.assign(vec4(ramp(u, glow.z).mul(shown), 0));
    const pad = positionGeometry.xy.mul(3.4).mul(u.css).toVar();
    const way = mote.zw;
    const side = vec2(way.y.negate(), way.x);
    return toClip(u, at.add(way.mul(pad.x.mul(long))).add(side.mul(pad.y.mul(wide))));
  });
  const vPlace = varyingProperty("vec2", "vPlace");
  const placed = Fn(() => {
    vPlace.assign(positionGeometry.xy.mul(3.4));
    return vertex();
  });
  const fragment = Fn(() => vMote.mul(exp(vPlace.dot(vPlace).mul(-0.5))));
  return { vertex: placed(), fragment: fragment() };
}

/** The veils' plate: one instance a sheet, from its edge out to where it has fallen away. */
export function veilSheets(u: TrailUniforms, echo: DataTexture) {
  const vSheet = varyingProperty("vec4", "vSheet");
  const vTint = varyingProperty("vec4", "vTint");
  const SPILL = 0.16;
  const vertex = Fn(() => {
    // It hangs in the air beside its trail, and breathes by itself: slower than the rays, and wider.
    const line = lineAt(
      u,
      sin(positionGeometry.y.mul(0.9).add(u.time.mul(0.11)).add(look.z.mul(23))).mul(0.013),
    );
    // A sheet is drawn in where its trail gathers, and shines the more for it.
    const drawnIn = form.z.mul(-0.25).add(1).mul(form.x.mul(9).add(0.62).min(1.25)).toVar();
    const width = look.x.mul(drawnIn).toVar();
    const t = positionGeometry.x.mul(0.5).add(0.5);
    const v = mix(float(-SPILL), float(1), t).toVar();
    const shine = look.y
      .mul(line.lit)
      .mul(u.veils)
      .div(drawnIn)
      .mul(passing(u, echo, line.at.x, 0.8).mul(0.9).add(1));
    vSheet.assign(vec4(v, line.s, shine, width));
    vTint.assign(vec4(ramp(u, form.w.add(run.w)), 0));
    return toClip(u, line.at.add(spine.zw.mul(v.mul(width).mul(run.x))));
  });
  const fragment = Fn(() => {
    const v = vSheet.x;
    const s = vSheet.y;
    // Brushed: long streaks along the way the light ran, two sizes of them, drifting.
    const q = vec2(v.mul(run.y), s.mul(0.55).sub(u.time.mul(0.035)).add(look.z.mul(40)));
    const streaks = gnoise(q)
      .add(gnoise(vec2(q.x.mul(2.9).add(9.1), q.y.mul(0.8))).mul(0.6))
      .sub(0.8);
    const brushed = streaks.mul(run.z).mul(2.6).add(1).max(0);
    const falls = exp(v.max(0).mul(-3.1)).mul(v.oneMinus().max(0));
    const rise = smoothstep(-SPILL, 0.05, v);
    return vec4(vTint.xyz.mul(vSheet.z).mul(falls).mul(rise.mul(rise)).mul(brushed), 0);
  });
  return { vertex: vertex(), fragment: fragment() };
}

/** A place of the frame, frame heights from its middle, y up. */
const framePlace = (u: TrailUniforms): V2 =>
  vec2(screenUV.x.sub(0.5).mul(u.aspect), float(0.5).sub(screenUV.y));

/** The air the trails light: the veils' plate begins with it. */
export function air(u: TrailUniforms): V4 {
  return Fn(() => {
    const p = framePlace(u).toVar();
    const h = p.sub(u.hero.xy).div(u.hero.z).toVar();
    const smoke = fbm4(
      h.mul(vec2(0.8, 2.1)).add(vec2(u.time.mul(-0.02), u.time.mul(0.008))),
    ).toVar();
    const low = smoothstep(-0.5, 0.16, p.y.add(smoke.sub(0.5).mul(0.3)));
    // The air follows the sweep: near black under it and in the open right of the lance.
    const sweep = h.y.add(h.x.mul(0.27)).add(smoothstep(0, 1.4, h.x).mul(h.x).mul(0.13));
    const lane = exp(sweep.sub(0.03).mul(2.6).pow(2).negate());
    const haze = lane.mul(smoke.mul(1.5).sub(0.2)).mul(low);
    const night = ramp(u, float(0.1)).mul(0.024);
    const day = ramp(u, float(0.26)).mul(0.045);
    return vec4(mix(day, night, u.dark).mul(haze), 0);
  })();
}

/** The glow about the burn, `h` hero units from it: it stays with the light, whatever the air does. */
function burnGlow(u: TrailUniforms, h: V2): V3 {
  // Drawn out along the way the light runs there.
  const q = vec2(h.x.mul(0.965).sub(h.y.mul(0.262)), h.x.mul(0.262).add(h.y.mul(0.965))).toVar();
  const near = exp(sqrt(q.x.mul(0.5).pow(2).add(q.y.mul(1.7).pow(2))).mul(-13)).toVar();
  const wide = exp(q.x.mul(2.3).pow(2).add(q.y.mul(6.4).pow(2)).negate()).toVar();
  const cool = ramp(u, float(0.26)).toVar();
  const night = cool.mul(wide.mul(0.1)).add(ramp(u, float(0.42)).mul(near.mul(0.34)));
  const day = cool.mul(wide.mul(0.2).add(near.mul(0.3)));
  return mix(day, night, u.dark).mul(u.knot);
}

/** The veils' plate at a place, softened to one of its levels. */
export type SoftSampler = (at: V2, level: F) => V4;

/**
 * The veils as the air holds them at `p`: looked up where it carried them
 * from. Light that is carried is spread, so what went far is soft, and what
 * is pulled apart or folded there thins out: a stretched veil never shows its
 * brush, nor a fold a crease.
 */
function veilsIn(plate: SoftSampler, slipstream: DataTexture, u: TrailUniforms, p: V2): V3 {
  const by = carried(slipstream, p).toVar();
  const far = by.length().toVar();
  const pixel = u.device.mul(u.hero.z);
  const pulled = sqrt(
    dFdx(by)
      .dot(dFdx(by))
      .add(dFdy(by).dot(dFdy(by))),
  )
    .div(pixel)
    .toVar();
  const grain = p.sub(by).toVar();
  const frayed = vec2(
    gnoise(grain.mul(vec2(3.1, 5.3)).add(u.time.mul(0.13))).sub(0.5),
    gnoise(grain.mul(vec2(4.3, 3.7)).sub(u.time.mul(0.11)).add(17.3)).sub(0.5),
  );
  // Nothing is brought in from past the frame's edges: there is no picture of it.
  const edge = screenUV.min(screenUV.oneMinus()).mul(vec2(u.aspect, 1));
  const inside = smoothstep(0, 0.1, edge.x.min(edge.y));
  const across = vec2(float(1).div(u.aspect), -1);
  const at = screenUV.sub(by.add(frayed.mul(far).mul(0.4)).mul(inside).mul(across)).toVar();
  const soft = far.mul(0.1).add(pulled.mul(0.035)).toVar();
  const level = log2(soft.mul(u.veilLines).add(1)).toVar();
  // Four reads about the place, as far apart as what they read is soft: no texel of a level shows.
  const read = (x: number, y: number) =>
    plate(at.add(vec2(x, y).mul(across).mul(soft).mul(0.6)), level).rgb;
  const picture = read(0.35, 1)
    .add(read(1, -0.35))
    .add(read(-0.35, -1))
    .add(read(-1, 0.35))
    .mul(0.25);
  return picture.div(pulled.mul(pulled).mul(1.6).add(1));
}

/** The frame, for `scene.backgroundNode`: the two plates, developed for the page. */
export function develop(
  u: TrailUniforms,
  plates: { readonly veils: SoftSampler; readonly strands: PictureSampler },
  slipstream: DataTexture,
  scrim: ReturnType<typeof textScrim>,
  { ground, page, paint }: Grounds,
): V3 {
  return Fn(() => {
    const quiet = scrim.under(vec2(screenUV.x, float(1).sub(screenUV.y))).toVar();
    const strands = plates.strands(screenUV).toVar();
    const p = framePlace(u).toVar();
    const veils = veilsIn(plates.veils, slipstream, u, p)
      .add(burnGlow(u, p.sub(u.hero.xy).div(u.hero.z)))
      .toVar();
    const night = strands.rgb.mul(quiet.mul(-0.86).add(1)).add(veils.mul(quiet.mul(-0.4).add(1)));
    const density = strands.rgb.mul(0.5).add(veils).mul(quiet.mul(-0.86).add(1));
    const bare = smoothstep(0.55, 2.4, strands.a);
    const day = exp(density.mul(bare.oneMinus()).negate());
    const shownDark = ground.add(u.turn.mul(night).max(0));
    const shownLight = paint(page.mul(u.turn.mul(day).clamp(0, 1)));
    return mix(shownLight, shownDark, u.dark);
  })();
}
