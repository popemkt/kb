/**
 * The platform in the water, and who is on it, which depends on the hour it
 * is seen at. The cat has the bench until noon. She comes in the early
 * afternoon and waits. At dusk she stands at the end where the train comes
 * in, and he walks up from it; they sit until late, and go home together.
 */
import { Mesh, MeshBasicNodeMaterial, PlaneGeometry } from "three/webgpu";
import {
  Fn,
  If,
  abs,
  cameraPosition,
  clamp,
  exp,
  float,
  floor,
  fract,
  length,
  max,
  mix,
  mod,
  positionWorld,
  sin,
  smoothstep,
  step,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import { hash } from "../gpu/noise";
import type { OpenSky } from "../open-sky/open-sky";
import type { Hand } from "../open-sky/hand";
import { painted, type Light } from "../open-sky/painter";
import { aired, hourAt, insetOf, type F, type Later, type V2, type Show } from "./air";
import { all, box, cel, disc, flat, grown, only, person, stroke, type Shape } from "./cards";
import { PLATFORM_AT } from "./plan";

/** How much of it there is either side, and above. */
const PLATFORM = { ...PLATFORM_AT, half: 8.2, tall: 5.4 } as const;

const TAU = Math.PI * 2;
const DECK = 1.12;

/** Somewhere that changes at set hours: where it is first, then each hour it starts to move, how long it takes, and where to. */
function moving(
  hour: F,
  from: number,
  moves: readonly (readonly [at: number, over: number, to: number])[],
) {
  let place: F = float(from);
  let walking: F = float(0);
  let was = from;
  for (const [at, over, to] of moves) {
    const t = clamp(hour.sub(at).div(over), 0, 1).toVar();
    place = place.add(t.mul(to - was));
    walking = walking.add(smoothstep(0, 0.06, t).mul(smoothstep(1, 0.94, t)));
    was = to;
  }
  return { place: place.toVar(), walking: walking.toVar() };
}
const between = (hour: F, from: number, to: number): F => step(from, hour).mul(step(hour, to));

/** Her day and his, by the hour. */
function whoIsHere(hour: F) {
  const her = moving(hour, 7.6, [
    [13.25, 0.28, -1.45],
    [17.18, 0.1, -3.7],
    [18.42, 0.12, -0.45],
    [22.2, 0.28, 7.6],
  ]);
  const him = moving(hour, -7.3, [
    [17.72, 0.16, -4.7],
    [18.4, 0.14, -1.4],
    [22.22, 0.28, 7.1],
  ]);
  const benched = (from: number, to: number) =>
    smoothstep(from, from + 0.015, hour).mul(smoothstep(to, to - 0.015, hour));
  return {
    her: {
      ...her,
      here: between(hour, 13.25, 22.48),
      sit: benched(13.53, 17.18).add(benched(18.54, 22.2)),
    },
    him: { ...him, here: between(hour, 17.72, 22.5), sit: benched(18.54, 22.22) },
  };
}

/** The shelter: plaster over boards, a window with the sky in it by day and a lamp behind it by night, and what is pinned up. */
function shelter(q: V2, hour: F, light: Light, sheet: ReturnType<typeof cel>) {
  const { night } = light;
  const wood = vec3(0.56, 0.43, 0.42);
  const groove = (every: number, wide: number) =>
    smoothstep(0.5 - wide, 0.5 - wide * 0.4, abs(fract(q.x.mul(every)).sub(0.5)));
  const plaster = mix(vec3(0.93, 0.92, 0.9), vec3(0.8, 0.82, 0.88), groove(0.9, 0.03));
  const boards = mix(vec3(0.5, 0.56, 0.68), vec3(0.34, 0.38, 0.52), groove(3.4, 0.09));
  sheet.put(box(q, -0.2, 2.35, 2.2, 1.2), plaster);
  sheet.put(box(q, -0.2, 1.52, 2.2, 0.4), boards);
  sheet.put(box(q, -0.2, 1.95, 2.2, 0.035), wood);

  const pane = box(q, -1.15, 2.66, 0.6, 0.4);
  sheet.put(grown(pane, 0.07), wood.mul(1.15), 0.05);
  sheet.put(pane, vec3(0.5, 0.66, 0.84));
  const streak = smoothstep(0.1, 0.08, abs(fract(q.x.add(q.y.mul(0.6)).mul(0.8)).sub(0.42)));
  const sky = mix(light.horizon, light.middle, smoothstep(2.3, 3.1, q.y)).mul(0.94);
  const lampLit = mix(vec3(1.3, 0.98, 0.6), vec3(1.2, 0.72, 0.36), smoothstep(3.06, 2.2, q.y));
  sheet.shine(pane, mix(mix(sky, vec3(1, 1, 1), streak.mul(0.4)), lampLit, night));
  const bars = all(box(q, -1.15, 2.66, 0.02, 0.4), box(q, -1.15, 2.78, 0.6, 0.016));
  sheet.put(bars, wood);

  const notices = [
    [-0.18, 2.72, 0.16, 0.24, [0.95, 0.5, 0.42]],
    [0.25, 2.8, 0.19, 0.14, [0.98, 0.94, 0.84]],
    [0.25, 2.46, 0.19, 0.13, [0.4, 0.68, 0.72]],
  ] as const;
  for (const [x, y, w, h, [r, g, b]] of notices) {
    sheet.put(box(q, x, y, w, h), vec3(r, g, b));
    sheet.put(box(q, x, y + h * 0.35, w * 0.7, h * 0.16), vec3(0.99, 0.98, 0.96));
  }

  const clock = disc(q, 1.3, 2.95, 0.24);
  sheet.put(grown(clock, 0.03), vec3(0.22, 0.24, 0.36));
  sheet.put(clock, vec3(0.97, 0.96, 0.92));
  const hand = (turn: F, reach: number, width: number) =>
    stroke(q.sub(vec2(1.3, 2.95)), [0, 0], [sin(turn).mul(reach), turn.cos().mul(reach)], width);
  sheet.put(hand(hour.div(12).mul(TAU), 0.12, 0.018), vec3(0.12, 0.12, 0.2));
  sheet.put(hand(fract(hour).mul(TAU), 0.19, 0.012), vec3(0.12, 0.12, 0.2));

  sheet.put(
    all(box(q, -2.5, 2.35, 0.07, 1.25), box(q, 2.5, 2.35, 0.07, 1.25)),
    wood.mul(0.95),
    0.05,
  );
  sheet.put(box(q, 0, 3.6, 2.9, 0.06), wood.mul(0.8));
  const gable = max(
    max(abs(q.x.sub(0.5)).mul(0.125).add(q.y).sub(4.06), float(3.62).sub(q.y)),
    abs(q.x).sub(3.1),
  );
  sheet.put(flat(gable), vec3(0.62, 0.6, 0.68));
  const roof = all(
    stroke(q, [-3.3, 3.6], [0.5, 4.08], 0.085),
    stroke(q, [0.5, 4.08], [3.3, 3.66], 0.085),
  );
  sheet.put(roof, vec3(0.36, 0.52, 0.66), 0.12);

  const bench = all(
    box(q, 0.2, 1.5, 1.2, 0.05),
    all(box(q, -0.8, 1.3, 0.05, 0.2), box(q, 1.2, 1.3, 0.05, 0.2)),
  );
  sheet.put(bench, vec3(0.84, 0.6, 0.44), 0.05);
  // Hers. She brings it, and forgets it.
  const left = step(13.53, hour).add(step(hour, 5.4));
  const umbrella = all(
    stroke(q, [1.86, 1.2], [1.73, 1.86], 0.042),
    stroke(q, [1.73, 1.86], [1.69, 2.06], 0.014),
  );
  sheet.put(only(umbrella, left), vec3(0.94, 0.36, 0.5), 0.04);
}

/** The light the water throws up under a roof: a few bright lines that waver and break, never still. */
function thrown(q: V2, time: F, turn: Hand["turn"]): F {
  const t = time.mul(0.8);
  const wavering = (rows: number, across: number, drift: number) => {
    const lifted = sin(q.x.mul(across).add(t))
      .mul(0.9)
      .add(sin(q.x.mul(across * 2.7).sub(t)).mul(0.4));
    const line = float(1).sub(abs(sin(q.y.mul(rows).add(lifted).add(t.mul(drift)))));
    return line.mul(
      sin(
        q.x
          .mul(across * 0.9)
          .sub(t.mul(0.6))
          .add(q.y.mul(1.7)),
      )
        .mul(0.3)
        .add(0.7),
    );
  };
  return turn(0.7, 0.96, max(wavering(4.2, 1.9, 0.3), wavering(6.1, 1.3, -0.2).mul(0.96)));
}

function furniture(p: V2, q: V2, hour: F, light: Light, sheet: ReturnType<typeof cel>) {
  const { night } = light;
  const wood = vec3(0.52, 0.42, 0.44);
  shelter(q, hour, light, sheet);

  // The vending machine, every can its own colour.
  sheet.put(box(p, 2.52, 1.95, 0.42, 0.84), vec3(0.88, 0.22, 0.26), 0.08);
  const shelf = p.sub(vec2(2.18, 1.76)).div(vec2(0.113, 0.29)).toVar();
  const can = hash(floor(shelf))
    .add(vec3(0, 0.33, 0.67))
    .mul(TAU)
    .cos()
    .mul(0.6)
    .add(0.4);
  const filled = step(abs(fract(shelf.x).sub(0.5)), 0.3).mul(
    step(abs(fract(shelf.y).sub(0.45)), 0.32),
  );
  const shown = box(p, 2.52, 2.2, 0.34, 0.44);
  const wares = mix(vec3(0.78, 0.88, 0.97), can, filled);
  sheet.put(shown, wares);
  sheet.shine(shown, wares.mul(night.mul(0.95)));

  let rail = all(box(p, -4.6, 1.72, 2.7, 0.025), box(p, -4.6, 1.42, 2.7, 0.02));
  for (let i = 0; i < 4; i++) rail = all(rail, box(p, -7.2 + i * 0.9, 1.42, 0.025, 0.32));
  sheet.put(rail, vec3(0.8, 0.83, 0.9), 0.02);
  const sign = all(
    box(p, -5.2, 2.1, 0.8, 0.28),
    all(box(p, -5.8, 1.5, 0.04, 0.5), box(p, -4.6, 1.5, 0.04, 0.5)),
  );
  sheet.put(sign, vec3(0.97, 0.97, 0.97));
  sheet.put(box(p, -5.2, 2.02, 0.8, 0.07), vec3(0.24, 0.46, 0.82));
  sheet.put(box(p, -5.2, 2.2, 0.34, 0.035), vec3(0.2, 0.22, 0.32));
  const lamp = all(
    stroke(p, [5.2, 1.1], [5.2, 4.7], 0.05),
    stroke(p, [5.2, 4.7], [4.6, 4.86], 0.045),
  );
  sheet.put(lamp, vec3(0.32, 0.37, 0.46), 0.05);
  const shade = box(p, 4.5, 4.8, 0.2, 0.06);
  sheet.put(shade, vec3(0.32, 0.37, 0.46), 0.04);
  sheet.shine(box(p, 4.5, 4.74, 0.16, 0.03), vec3(1.5, 1.15, 0.7).mul(night));

  let posts: Shape = flat(float(1e3));
  for (let i = 0; i < 6; i++) posts = all(posts, box(p, -6.6 + i * 2.64, 0.3, 0.11, 0.62));
  sheet.put(posts, wood.mul(0.55), 0.08);
  const edge = step(DECK - 0.05, p.y).mul(step(0.4, fract(p.x.mul(1.4))));
  const deck = all(box(p, 0, 1.02, 7.4, 0.1), box(p, 0, 0.86, 7.2, 0.07));
  sheet.put(
    deck,
    mix(vec3(0.8, 0.77, 0.8), vec3(0.97, 0.84, 0.38), edge).mul(
      smoothstep(0.96, 1.02, p.y).mul(0.45).add(0.55),
    ),
  );
}

const ink = ([r = 0, g = 0, b = 0]: readonly number[]) => vec3(r, g, b);

/** How much finer the rims on someone are than on what they stand on. */
const FINE = 3.2;

function everyone(p: V2, hour: F, sheet: ReturnType<typeof cel>) {
  const cat = p.sub(vec2(-0.3, 1.56)).toVar();
  let fur = disc(cat.sub(vec2(-0.03, 0.14)).mul(vec2(0.72, 1.15)), 0, 0, 0.17);
  fur = all(fur, disc(cat, 0.2, 0.3, 0.1));
  for (const ear of [0.145, 0.255]) {
    const e = cat.sub(vec2(ear, 0.37)).toVar();
    fur = all(fur, flat(max(abs(e.x).mul(1.6).add(e.y).sub(0.075), e.y.negate().sub(0.03))));
  }
  const swish = sin(hour.mul(95)).mul(0.05);
  fur = all(fur, stroke(cat, [-0.26, 0.06], [swish.sub(0.34), -0.16], 0.032));
  sheet.put(only(fur, between(hour, 5, 13.3)), vec3(0.96, 0.64, 0.32), 0.06, FINE);

  const { her, him } = whoIsHere(hour);
  const skin = vec3(0.99, 0.8, 0.7);
  const draw = (
    who: typeof her,
    way: F,
    looks: {
      readonly long: boolean;
      readonly coat: readonly number[];
      readonly legs: readonly number[];
      readonly hair: readonly number[];
    },
  ) => {
    const at = vec2(p.x.sub(who.place).mul(way), p.y.sub(DECK)).toVar();
    const gait = sin(who.place.mul(4.2)).mul(0.2).mul(who.walking);
    const shape = person(at, {
      sit: who.sit,
      stride: gait,
      look: who.sit.mul(0.6),
      long: looks.long,
    });
    const here = (of: Shape) => only(of, who.here);
    sheet.put(here(shape.legs), ink(looks.legs), 0.05, FINE);
    sheet.put(here(shape.coat), ink(looks.coat), 0.08, FINE);
    sheet.put(here(shape.head), skin, 0.08, FINE);
    sheet.put(here(shape.hair), ink(looks.hair), 0.07, FINE);
  };
  // She looks down the line until he is off the train.
  const herWay = mix(
    -1,
    1,
    max(her.sit, step(22.1, hour)).add(step(hour, 13.6).mul(-1)).clamp(0, 1),
  );
  draw(her, herWay, {
    long: true,
    coat: [0.99, 0.97, 0.95],
    legs: [0.24, 0.27, 0.42],
    hair: [0.17, 0.13, 0.2],
  });
  draw(him, float(1), {
    long: false,
    coat: [0.32, 0.46, 0.74],
    legs: [0.3, 0.3, 0.38],
    hair: [0.23, 0.16, 0.15],
  });
  const bag = between(hour, 13.53, 17.18);
  sheet.put(only(box(p, -2.02, 1.66, 0.2, 0.13), bag), vec3(0.66, 0.34, 0.24), 0.05);
}

export function platform(u: Later, sky: OpenSky, show: Show): Mesh {
  const material = new MeshBasicNodeMaterial({ transparent: true });
  material.fog = false;
  material.depthWrite = false;
  material.colorNode = Fn(() => {
    const at = vec3(positionWorld).toVar();
    const from = at.sub(cameraPosition).toVar();
    const far = length(from).toVar();
    const look = from.div(far).toVar();
    const hour = hourAt(u, at).toVar();
    const clock = mod(hour, 24).toVar();
    const light = sky.light(hour);
    const p = at.xy.sub(vec2(PLATFORM.x, 0)).toVar();
    const q = p.sub(vec2(-1.2, 0)).toVar();
    const sheet = cel(u.pixel.mul(far).mul(0.8));
    furniture(p, q, clock, light, sheet);
    everyone(p, clock, sheet);
    const shown = vec3(0, 0, 0).toVar();
    // Most of it is open air: nothing there to paint.
    If(sheet.cover.greaterThan(0.002), () => {
      const sheltered = smoothstep(3.6, 1.9, q.y)
        .mul(smoothstep(3.3, 2.7, abs(q.x)))
        .mul(step(DECK, p.y))
        .toVar();
      const colour = painted(light, {
        base: sheet.ink,
        normal: sheet.facing(),
        look,
        inside: insetOf(u, sheet.deep, far),
        reached: sheltered.mul(-0.62).add(1),
        open: sheltered.mul(-0.5).add(1),
      }).toVar();
      // What the lamps reach at night: the pool under the lamp, the shelter, and the machine's own corner.
      const pool = (x: number, y: number, wide: number, high: number, reach: number) =>
        exp(length(p.sub(vec2(x, y)).mul(vec2(wide, high))).mul(-reach));
      const warm = pool(4.5, 2.6, 0.5, 0.42, 1.1)
        .mul(1.1)
        .add(pool(-1, 2.3, 0.42, 0.75, 1.15))
        .add(pool(2.5, 2, 1, 1, 1.2).mul(0.3));
      const web = thrown(q, u.time, light.hand.turn)
        .mul(sheltered)
        .mul(smoothstep(1.2, 2.6, q.y).mul(0.6).add(0.4));
      colour.addAssign(
        sheet.ink
          .mul(mix(light.sunlight, light.middle, 0.3))
          .mul(web)
          .mul(light.night.mul(-0.8).add(1).mul(0.3)),
      );
      colour.addAssign(
        sheet.ink
          .mul(vec3(1, 0.68, 0.36))
          .mul(warm)
          .mul(light.night)
          .mul(u.lamps),
      );
      colour.addAssign(sheet.glow);
      shown.assign(show(aired(light, colour, look, far)));
    });
    return vec4(shown, sheet.cover);
  })();
  const geometry = new PlaneGeometry(PLATFORM.half * 2, PLATFORM.tall);
  geometry.translate(PLATFORM.x, PLATFORM.tall / 2, PLATFORM.z);
  return new Mesh(geometry, material);
}
