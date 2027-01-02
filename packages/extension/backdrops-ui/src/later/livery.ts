/**
 * What is painted on the train, and how it is lit: cream with a red band, its
 * seams, doors and numbers, and its glass. The glass shows what it faces, the
 * sky, the water and the rings as they slide by, and after dark that a light
 * is on behind it; nobody is ever seen in there. It is drawn to be passed an
 * arm's length away: every edge is as sharp as the frame, at any distance.
 */
import {
  Discard,
  Fn,
  If,
  Loop,
  abs,
  float,
  floor,
  fract,
  fwidth,
  int,
  length,
  max,
  min,
  mix,
  mod,
  pow,
  reflect,
  select,
  sin,
  smoothstep,
  step,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import { hash } from "../gpu/noise";
import type { OpenSky } from "../open-sky/open-sky";
import { COUNT, type F, type Later, type V2, type V3, type V4 } from "./air";
import type { Stuff } from "./mould";
import { LINE } from "./plan";
import { meetingLight } from "./seam";
import { isKind, on, shines, type Paint, type Spot } from "./solid";
import { DOORS, TRAIN } from "./timetable";

/** What is drawn on its faces. */
export const ON = { side: 1, front: 2, roof: 3, end: 4, entry: 5, light: 6, fold: 7 } as const;

export const CREAM: Stuff = { ink: "f7f1ec" };
const RED = vec3(0.79, 0.16, 0.22);
const DARK = vec3(0.15, 0.14, 0.25);
const STEEL = vec3(0.86, 0.87, 0.92);

/** How long a car is, and the nose, and the blank side behind it where the driver sits. */
export const CAR = TRAIN.long / TRAIN.cars;
export const NOSE = 1.9;
const CAB = 2.45;
/** Half a car's width, and its sill and shoulder over the water. */
export const WIDE = 1.42;
export const SILL = 1.42;
export const SHOULDER = 3.72;
/** How wide a door is from its middle, and where it reaches from and to. */
const DOOR = { half: 0.7, foot: 1.42, head: 3.58 } as const;
/** The red band's middle on the side. */
const BAND = 1.86;
/** How far apart the folds between two cars are. */
const PLEAT = 0.095;
/** How far it goes, at its fastest, in the time an eye takes to see (metres). */
const SMEAR = 0.055;

/** How far inside a box with rounded corners a point is: less than 0, outside. */
const within = (p: V2, [w, h, r]: readonly [F, number, number]): F => {
  const d = abs(p)
    .sub(vec2(w.sub(r), h - r))
    .toVar();
  return length(max(d, vec2(0, 0)))
    .add(min(max(d.x, d.y), 0))
    .sub(r)
    .negate();
};

/**
 * The side's windows and doors about a point so far along and so high: how
 * far inside the nearest pane it is, which pane, how near a door's edge, and
 * whether it is out through the first door, `open` so far.
 */
function panes(s: F, y: F, open: F) {
  const cell = floor(s.div(DOORS)).toVar();
  const x = s.sub(cell.add(0.5).mul(DOORS)).toVar();
  const off = abs(x).toVar();
  const gap = open
    .mul(DOOR.half - 0.06)
    .mul(step(s, DOORS))
    .toVar();
  const out = step(off, gap).mul(step(DOOR.foot, y)).mul(step(y, DOOR.head));
  // A door's two leaves slide apart, and what is drawn on them goes with them.
  const near = select(off.lessThan(DOOR.half), off.sub(gap), off).toVar();
  const side = step(0, x).toVar();
  const carriage = floor(cell.div(3)).toVar();
  const nth = cell.sub(carriage.mul(3)).toVar();
  // At a car's ends the window is a short one.
  const last = max(step(nth, 0.5).mul(side.oneMinus()), step(1.5, nth).mul(side)).toVar();
  const half = mix(float(0.95), 0.6, last).toVar();
  const wide = within(vec2(near.sub(1).sub(half), y.sub(2.86)), [half, 0.5, 0.14]);
  const shut = within(vec2(near.sub(0.36), y.sub(2.78)), [float(0.24), 0.58, 0.1]);
  // Where a driver sits there is only the side.
  const cab = step(min(s, float(TRAIN.long).sub(s)), CAB).toVar();
  return {
    x,
    cell,
    pane: mix(max(wide, shut), float(-1), cab).toVar(),
    which: cell.mul(4).add(side.mul(2)).add(step(off, 0.8)).toVar(),
    out,
    door: abs(max(off.sub(DOOR.half), abs(y.sub(2.5)).sub(1.08))).add(cab),
    leaf: near.add(cab),
  };
}

/** How much of the light is on in there at an hour of the clock. */
export const lightsOn = (clock: F): F =>
  smoothstep(16.4, 18, clock)
    .mul(step(clock, 21.5))
    .add(step(21.5, clock))
    .add(step(clock, 5))
    .min(1);

/** Letters and numbers as a board of lamps has them: three across and five down, its rows one after another. */
const GLYPHS = {
  "0": 0b111_101_101_101_111,
  "1": 0b010_110_010_010_111,
  "2": 0b111_001_111_100_111,
  "3": 0b111_001_111_001_111,
  L: 0b100_100_100_100_111,
  A: 0b010_101_111_101_101,
  T: 0b111_010_010_010_010,
  E: 0b111_100_110_100_111,
  R: 0b110_101_110_101_101,
} as const;
type Glyph = keyof typeof GLYPHS;

/** Whether a point is on a word: `p` in its own squares from its top left, each glyph four of them wide. */
function written(p: V2, word: readonly (Glyph | F)[]): F {
  const at = floor(p).toVar();
  const nth = floor(at.x.div(4)).toVar();
  let bits: F = float(0);
  for (const [i, glyph] of word.entries()) {
    const own = typeof glyph === "string" ? float(GLYPHS[glyph]) : glyph;
    bits = bits.add(own.mul(step(abs(nth.sub(i)), 0.5)));
  }
  const column = at.x.sub(nth.mul(4));
  const bit = float(14).sub(at.y.mul(3)).sub(column);
  return mod(floor(bits.div(pow(float(2), bit))), 2)
    .mul(step(column, 2.5))
    .mul(step(0, at.y))
    .mul(step(at.y, 4.5))
    .mul(step(0, at.x))
    .mul(step(at.x, word.length * 4));
}

/** What a sight that leaves `from` along `way` meets of the rings: how much of one's band it is on, how that faces the light, how many hours the rings it goes through add, and how far it is to the first of those. */
const ringsAlong = (u: Later, from: V3, way: V3, towards: V3): V4 =>
  Fn(() => {
    const met = vec4(0, 0, 0, 1e5).toVar();
    const nearest = float(1e5).toVar();
    Loop({ start: int(0), end: COUNT, type: "int", condition: "<" }, ({ i }) => {
      const middle = u.middle.element(i).toVar();
      const face = u.face.element(i).toVar();
      const along = way.dot(face.xyz).toVar();
      const far = middle.xyz.sub(from).dot(face.xyz).div(along).toVar();
      If(far.greaterThan(0.01).and(abs(along).greaterThan(0.001)), () => {
        const off = length(from.add(way.mul(far)).sub(middle.xyz))
          .sub(middle.w)
          .toVar();
        met.z.addAssign(step(off, 0).mul(step(along, 0).mul(2).sub(1)).mul(u.across.element(i).x));
        met.w.assign(select(off.lessThan(0), min(met.w, far), met.w));
        const half = face.w.mul(0.5);
        const soft = far.mul(0.004).add(0.02);
        const band = smoothstep(half.add(soft), half.sub(soft), abs(off.sub(half))).toVar();
        If(band.greaterThan(0.02).and(far.lessThan(nearest)), () => {
          nearest.assign(far);
          const lit = from
            .add(way.mul(far))
            .sub(middle.xyz)
            .normalize()
            .dot(towards)
            .mul(0.5)
            .add(0.5);
          met.xy.assign(vec2(band, lit));
        });
      });
    });
    return met;
  })();

/** What lies behind a pane: the warm inside, as deep as it is. Only its lamps along the ceiling and the glass of the other side are to be made out. */
function inside(
  { own, look, light, far }: Pick<Spot, "own" | "look" | "light" | "far">,
  lit: F,
): V3 {
  // The far side, the ceiling or what hides the seats: whichever the sight meets first.
  const across = float(2 * WIDE - 0.1).div(max(abs(look.x), 0.02));
  const level = abs(look.y).lessThan(0.002);
  const up = select(
    level,
    float(1e3),
    select(look.y.greaterThan(0), float(3.62), float(2.16))
      .sub(own.y)
      .div(select(level, float(1), look.y)),
  );
  const gone = min(across, max(up, 0)).toVar();
  const at = own.add(look.mul(gone)).toVar();
  const wall = step(across, up).toVar();
  const roof = step(0, look.y).mul(wall.oneMinus()).toVar();
  const blur = far.mul(0.004).add(0.02).toVar();
  const beyond = panes(at.z.negate(), at.y, float(0)).pane;
  const glass = smoothstep(blur.negate(), blur, beyond).mul(wall).toVar();
  const warm = mix(vec3(1, 0.56, 0.3), vec3(1.36, 1.02, 0.64), smoothstep(2.1, 3.6, at.y));
  const lined = mix(light.zenith.mul(0.34), DARK, 0.4);
  const room = mix(mix(lined, light.middle.mul(0.5), 0.35), warm, lit).toVar();
  // Deeper in it is dimmer.
  room.mulAssign(smoothstep(1, 9, gone).mul(-0.34).add(1));
  const out = mix(light.horizon, light.middle, smoothstep(2.6, 3.3, at.y).mul(0.7));
  room.assign(mix(room, out.mul(lit.mul(-0.38).add(0.96)), glass.mul(0.9)));
  // Two rows of lamps overhead.
  const row = abs(abs(at.x).sub(0.52));
  const dash = abs(fract(at.z.div(1.9)).sub(0.5)).mul(1.9);
  const lamp = smoothstep(blur.add(0.07), 0.05, row).mul(smoothstep(blur.add(0.62), 0.6, dash));
  return mix(room, vec3(1.9, 1.7, 1.3), lamp.mul(roof).mul(lit.mul(0.9).add(0.06)));
}

/** What a pane shows: the sky, the water and the rings it faces, strongest along it, over what lies `behind`. */
function glazed(
  u: Later,
  sky: OpenSky,
  { at, look, hour, light }: Pick<Spot, "at" | "look" | "hour" | "light">,
  { normal, behind, lit }: { readonly normal: V3; readonly behind: V3; readonly lit: F },
): V3 {
  const way = reflect(look, normal).toVar();
  const under = smoothstep(0.004, -0.004, way.y).toVar();
  const mirrored = vec3(way.x, abs(way.y).max(0.03), way.z).normalize().toVar();
  const met = ringsAlong(u, at, way, light.towards).toVar();
  const seen = sky.toward(mirrored, hour.add(met.z), u.pixel, float(0)).toVar();
  const ring = mix(light.middle.mul(0.7), light.sunlight.mul(1.05), met.y);
  seen.assign(mix(seen, mix(ring, vec3(1, 0.95, 0.86), light.night.mul(0.3)), met.x));
  // Under the horizon it is the water it faces: the same again, deeper.
  seen.assign(mix(seen, seen.mul(vec3(0.66, 0.73, 0.88)), under));
  // And a gleam lies slantwise over it.
  const slant = mirrored.y.mul(1.5).add(way.x.mul(0.55)).toVar();
  const gleam = smoothstep(0.5, 0.52, slant)
    .mul(smoothstep(0.64, 0.62, slant))
    .add(smoothstep(0.66, 0.67, slant).mul(smoothstep(0.69, 0.68, slant)));
  seen.addAssign(
    mix(light.horizon, vec3(1, 1, 1), 0.5)
      .mul(gleam)
      .mul(0.16),
  );
  const along = pow(abs(look.dot(normal)).oneMinus().clamp(0, 1), 2.2);
  return mix(behind, seen, mix(along.mul(0.36).add(0.6), along.mul(0.5).add(0.27), lit));
}

/** A crease pressed in a panel, `off` metres from it: its shade, and the light its lower lip takes. */
function creased(ink: V3, off: F, soft: F): void {
  ink.mulAssign(smoothstep(soft.add(0.011), 0.003, abs(off)).mul(-0.4).add(1));
  ink.addAssign(smoothstep(soft.add(0.008), 0.002, abs(off.sub(0.017))).mul(0.1));
}

/** Its side: cream with a red band, pressed seams, doors and numbers, and the glass. */
function sided(u: Later, sky: OpenSky, spot: Spot, paint: Paint) {
  const { own, normal, look, light, far, clock, nth } = spot;
  const pixel = u.pixel.mul(far).toVar();
  const { open, speed } = u.almanac.lineAt(nth);
  // What goes by too fast to be seen is drawn out along its way.
  const smear = speed.mul(SMEAR).toVar();
  const run = max(pixel.div(max(abs(look.x), 0.05)), smear).toVar();
  const soft = max(run, pixel).mul(0.7).toVar();
  const fine = pixel.mul(0.7).toVar();
  const [s, y] = [own.z.negate().toVar(), own.y.toVar()];
  const shown = open.mul(step(0, own.x)).toVar();
  const { x, cell, pane, which, door, leaf, out } = panes(s, y, shown);
  Discard(out.greaterThan(0.5));
  const ink = paint.ink;
  ink.assign(livery(ink, y, float(BAND), pixel));
  // The car's number on the band, and the line its panels are joined along.
  const along = s.sub(floor(s.div(CAR)).mul(CAR)).toVar();
  const carriage = floor(s.div(CAR)).toVar();
  const last = mix(
    mix(float(GLYPHS["1"]), GLYPHS["2"], step(0.5, carriage)),
    GLYPHS["3"],
    step(1.5, carriage),
  );
  const digit = 0.042;
  const word = written(
    vec2(
      along.sub(8).mul(own.x.sign()).div(digit),
      float(BAND + 0.1)
        .sub(y)
        .div(digit),
    ),
    ["2", "0", last],
  );
  ink.assign(mix(ink, vec3(1, 0.96, 0.9), word.mul(smoothstep(0.05, 0.012, soft))));
  creased(ink, y.sub(2.235), fine);
  creased(ink, y.sub(3.46), fine);
  creased(
    ink,
    abs(x)
      .sub(DOORS / 2)
      .add(0.02),
    soft,
  );
  ink.mulAssign(smoothstep(soft.add(0.014), 0.006, door).mul(-0.42).add(1));
  ink.mulAssign(smoothstep(soft.add(0.01), 0.004, leaf).mul(step(y, 3.5)).mul(-0.34).add(1));
  // Shade under the lip of the roof and down the skirt, and dust off the line.
  paint.open.mulAssign(smoothstep(3.74, 3.5, y).mul(0.5).add(0.5));
  ink.mulAssign(smoothstep(2.1, 1.4, y).mul(-0.16).add(1));
  // A lamp over each door, lit while it stands open.
  const lamp = length(vec2(max(abs(x).sub(0.06), 0), y.sub(3.645))).toVar();
  ink.assign(mix(ink, DARK, smoothstep(fine.add(0.045), 0.04, lamp)));

  // Lacquer: the horizon lies along it at the height of the eye.
  const way = reflect(look, normal).toVar();
  const mirrored = mix(
    light.middle.mul(0.42),
    mix(light.horizon, light.middle, smoothstep(0.02, 0.5, way.y)),
    smoothstep(-0.03, 0.03, way.y),
  );
  const grazed = abs(look.dot(normal)).oneMinus().clamp(0, 1).pow(2.5);
  paint.glow.assign(mirrored);
  paint.shine.assign(grazed.mul(0.4).add(0.09));
  shines(
    paint,
    vec3(2, 1.1, 0.3),
    smoothstep(fine.add(0.028), 0.024, lamp).mul(shown.mul(step(cell, 0.5))),
  );

  // A steel frame round each pane, its upper lip in shade and its lower one catching the light, and a rubber in it.
  const upright = abs(panes(s.add(0.02), y, shown).pane.sub(pane))
    .div(0.02)
    .min(1);
  const sharp = max(fwidth(pane).mul(0.7).clamp(fine, soft), upright.mul(smear)).toVar();
  const framed = smoothstep(sharp.negate(), sharp, pane.add(0.085)).toVar();
  const lip = smoothstep(2.4, 3.4, y).mul(-0.5).add(1.05);
  ink.assign(mix(ink, STEEL.mul(lip), framed));
  ink.assign(mix(ink, DARK, smoothstep(sharp.negate(), sharp, pane.add(0.042))));
  paint.shine.assign(mix(paint.shine, float(0.12), framed));
  const glass = smoothstep(sharp.negate(), sharp, pane).toVar();
  If(glass.greaterThan(0.002), () => {
    const chance = hash(vec2(which, 3.7)).toVar();
    const lit = max(light.night, lightsOn(clock)).mul(u.lamps.min(1)).toVar();
    const behind = inside(spot, lit).toVar();
    // Blinds, each as far down as somebody left it.
    const down = float(3.36).sub(step(0.34, chance).mul(0.2).add(step(0.72, chance).mul(0.26)));
    const blind = smoothstep(fine.negate(), fine, y.sub(down)).toVar();
    const weave = sin(y.mul(190))
      .mul(smoothstep(0.01, 0.003, pixel))
      .mul(0.03)
      .add(1);
    const cloth = mix(
      vec3(0.86, 0.8, 0.74).mul(light.middle.add(0.35)),
      vec3(1.05, 0.8, 0.52),
      lit,
    ).mul(weave);
    behind.assign(mix(behind, cloth, blind));
    behind.mulAssign(
      smoothstep(fine.add(0.014), 0.004, abs(y.sub(down)))
        .mul(-0.45)
        .add(1),
    );
    // No two panes hang quite alike, so what they show breaks from one to the next.
    const hung = normal
      .add(vec3(0, chance.sub(0.5).mul(0.05), fract(chance.mul(7.3)).sub(0.5).mul(0.05)))
      .normalize();
    const shownIn = glazed(u, sky, spot, { normal: hung, behind, lit }).toVar();
    // It is set in: the frame's own shade lies along its top and its leading side.
    shownIn.mulAssign(
      smoothstep(0.06, 0, pane)
        .mul(smoothstep(2.6, 3.2, y).mul(0.7).add(0.3))
        .mul(-0.5)
        .add(1),
    );
    shines(paint, shownIn, glass);
  });
}

/** Cream, a red band whose middle is at `band`, a gold line over it and a red one under the roof. */
function livery(ink: V3, y: F, band: F, pixel: F): V3 {
  const soft = max(pixel, 0.003).toVar();
  const banded = mix(
    ink,
    RED,
    max(
      smoothstep(soft, soft.negate(), abs(y.sub(band)).sub(0.25)),
      smoothstep(soft, soft.negate(), abs(y.sub(3.6)).sub(0.045)),
    ),
  );
  return mix(
    banded,
    vec3(0.98, 0.78, 0.5),
    smoothstep(soft, soft.negate(), abs(y.sub(band).sub(0.31)).sub(0.016)),
  );
}

/** An end of it: the band swept down across it, one dark pane from side to side, where it is going, and its lamps. */
function faced(u: Later, sky: OpenSky, spot: Spot, paint: Paint) {
  const { own, normal, light, far, clock, nth } = spot;
  const pixel = u.pixel.mul(far).toVar();
  // The far end is the near one turned about, and goes the other way.
  const turned = step(own.z, -TRAIN.long / 2).toVar();
  const p = vec2(own.x.mul(turned.mul(-2).add(1)), own.y).toVar();
  const deep = mix(own.z.negate(), own.z.add(TRAIN.long), turned);
  const out = abs(p.x).div(WIDE).clamp(0, 1).toVar();
  const ahead = smoothstep(0.9, 0.25, deep.div(NOSE)).toVar();
  const swept = out.mul(out).oneMinus().mul(0.16);
  paint.ink.assign(livery(paint.ink, p.y, float(BAND).sub(swept), pixel));
  paint.ink.assign(mix(paint.ink, vec3(0.36, 0.35, 0.46), smoothstep(1.2, 1.17, p.y)));
  creased(paint.ink, deep.sub(NOSE - 0.02), pixel);
  const cut = (inside_: F) => smoothstep(pixel.negate(), pixel, inside_).mul(ahead);
  const visor = within(p.sub(vec2(0, 2.84)), [float(1.3), 0.6, 0.3]).toVar();
  paint.ink.assign(mix(paint.ink, DARK, cut(visor.add(0.05))));
  const lit = max(light.night, lightsOn(clock)).mul(u.lamps.min(1)).toVar();
  const glass = cut(visor).toVar();
  If(glass.greaterThan(0.002), () => {
    const behind = mix(
      light.zenith.mul(0.3).add(0.02),
      mix(vec3(0.62, 0.4, 0.3), vec3(0.16, 0.14, 0.26), smoothstep(2.3, 3, p.y)),
      lit.mul(0.8),
    );
    const shown = glazed(u, sky, spot, { normal, behind, lit: lit.mul(0.5) }).toVar();
    const wiper = abs(p.x.abs().sub(0.3).sub(p.y.sub(2.26).mul(0.9)));
    shown.mulAssign(
      smoothstep(pixel.add(0.012), 0.004, wiper).mul(step(p.y, 2.72)).mul(-0.5).add(1),
    );
    // Where it is going, in lamps behind the glass.
    const board = within(p.sub(vec2(0, 3.24)), [float(0.42), 0.095, 0.03]).toVar();
    const size = 0.026;
    const q = vec2(
      p.x.add(size * 9.5).div(size),
      float(3.24 + size * 2.5)
        .sub(p.y)
        .div(size),
    ).toVar();
    const dot = smoothstep(0.62, 0.3, length(fract(q).sub(0.5)));
    const near = smoothstep(0.012, 0.004, pixel);
    const letters = written(q, ["L", "A", "T", "E", "R"]).mul(mix(float(0.8), dot, near));
    shown.assign(
      mix(shown, mix(vec3(0.08, 0.07, 0.13), vec3(1.5, 0.9, 0.34), letters), cut(board)),
    );
    shines(paint, shown, glass);
  });
  // White the way it goes, red behind.
  const lamp = within(vec2(abs(p.x).sub(0.86), p.y.sub(2.02).sub(abs(p.x).sub(0.86).mul(0.18))), [
    float(0.25),
    0.062,
    0.06,
  ]).toVar();
  paint.ink.assign(mix(paint.ink, DARK, cut(lamp.add(0.035))));
  const { toward } = u.almanac.lineAt(nth);
  shines(
    paint,
    mix(vec3(1.7, 0.16, 0.14), vec3(2.3, 2.1, 1.7), abs(toward.sub(turned))),
    cut(lamp),
  );
}

/** Inside the door: the light overhead on everything, more the nearer it is, and hardly any of the day's. */
function entered(u: Later, { own, clock, normal }: Spot, paint: Paint) {
  paint.gloss.assign(0.1);
  paint.reached.assign(0);
  paint.open.assign(0.35);
  const height = smoothstep(1.2, 3.7, own.y).mul(0.6).add(0.4);
  const facing = normal.y.mul(0.25).add(0.85);
  paint.lamp.addAssign(
    vec3(1, 0.8, 0.52)
      .mul(height)
      .mul(facing)
      .mul(lightsOn(clock).mul(u.lamps).mul(0.85).add(0.18)),
  );
}

/** An end of a car, at `p` across it and over the water: a way through between two panes, over them a lamp. */
function ended(u: Later, { far, clock, light }: Spot, p: V2): V3 {
  const pixel = u.pixel.mul(far).toVar();
  const cut = (inside_: F) => smoothstep(pixel.negate(), pixel, inside_);
  const lit = max(light.night, lightsOn(clock)).mul(u.lamps.min(1)).toVar();
  const pane = mix(light.zenith.mul(0.5), vec3(1.2, 0.9, 0.56), lit).toVar();
  const way = within(p.sub(vec2(0, 2.5)), [float(0.5), 1.08, 0.08]).toVar();
  const through = within(p.sub(vec2(0, 2.84)), [float(0.34), 0.56, 0.06]);
  const beside = within(vec2(abs(p.x).sub(0.96), p.y.sub(2.86)), [float(0.25), 0.5, 0.1]).toVar();
  const shown = livery(
    vec3(0.95, 0.9, 0.87)
      .mul(mix(light.middle, light.horizon, 0.4))
      .mul(0.8),
    p.y,
    float(BAND),
    pixel,
  ).toVar();
  shown.assign(mix(shown, DARK, cut(beside.add(0.05)).mul(0.8)));
  shown.assign(mix(shown, pane, cut(beside)));
  shown.assign(mix(shown, DARK.mul(light.middle.add(0.3)), cut(way)));
  shown.assign(mix(shown, pane, cut(through)));
  return shown;
}

/** Where a ring's edge goes through it, what is beyond shows from within. It is whole there all the same: it ends, lit all round by the hour it meets. */
function severed(u: Later, sky: OpenSky, spot: Spot, paint: Paint) {
  const { at, look, far, light } = spot;
  const back = ringsAlong(u, at, look.negate(), light.towards).w.min(far);
  const p = at
    .sub(look.mul(back))
    .sub(vec3(LINE.x, 0, 0))
    .xy.toVar();
  const deep = within(p.sub(vec2(0, 2.84)), [float(WIDE), 1.66, 0.6]);
  const rim = smoothstep(0.2, 0, deep).pow(2);
  const shown = mix(ended(u, spot, p), meetingLight(sky, spot.hour), rim.mul(0.9));
  paint.ink.assign(vec3(0, 0, 0));
  shines(paint, shown, float(1));
}

export function painted(u: Later, sky: OpenSky, spot: Spot, paint: Paint) {
  paint.gloss.assign(0.4);
  on(spot.kind, ON.side, () => sided(u, sky, spot, paint));
  on(spot.kind, ON.front, () => faced(u, sky, spot, paint));
  on(spot.kind, ON.entry, () => entered(u, spot, paint));
  on(spot.kind, ON.end, () => shines(paint, ended(u, spot, spot.own.xy), float(0.75)));
  on(spot.kind, ON.fold, () => {
    const pleat = abs(fract(spot.own.z.div(PLEAT)).sub(0.5)).mul(2);
    const told = smoothstep(PLEAT * 0.5, PLEAT * 0.15, u.pixel.mul(spot.far));
    paint.ink.mulAssign(mix(float(1), pleat.mul(1.1).add(0.45), told));
    paint.gloss.assign(0.05);
    paint.open.assign(0.5);
  });
  on(spot.kind, ON.light, () =>
    shines(
      paint,
      vec3(1.7, 1.45, 1.05),
      lightsOn(spot.clock).mul(u.lamps).mul(0.8).add(0.2).min(1),
    ),
  );
  // Its skin seen from within. The nose is round, and its silhouette is not its back.
  const skin = step(0.5, spot.kind).mul(step(spot.kind, ON.roof + 0.5));
  const from = mix(float(0.004), 0.3, isKind(spot.kind, ON.front));
  If(spot.normal.dot(spot.look).greaterThan(from).and(skin.greaterThan(0.5)), () =>
    severed(u, sky, spot, paint),
  );
}
