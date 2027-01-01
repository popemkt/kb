/**
 * The line on its piers, straight to the horizon, and the train on it. Where
 * the train is depends on the hour it is seen at, so through the rings the
 * same train is further on, or already gone.
 */
import { Mesh, MeshBasicNodeMaterial, PlaneGeometry } from "three/webgpu";
import {
  Fn,
  If,
  abs,
  cameraPosition,
  float,
  floor,
  fract,
  fwidth,
  length,
  max,
  min,
  mix,
  positionWorld,
  pow,
  select,
  smoothstep,
  step,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import { hash } from "../gpu/noise";
import type { OpenSky } from "../open-sky/open-sky";
import { painted, type Light } from "../open-sky/painter";
import { aired, hourAt, insetOf, type F, type Later, type V2, type Show } from "./air";
import { all, box, cel, disc, flat, grown, only, type Shape } from "./cards";

/** The line's side of the water, and how far of it is drawn. */
const LINE = { x: -3.1, near: 9, far: 1400, tall: 9.4 } as const;
const SPAN = 22;
/** The train is under this, the wires over it. */
const OVERHEAD = 5;
const POST = vec3(0.46, 0.44, 0.52);
const CAR = 19;
const CARS = 3;

/** How far ahead the train's nose is at `hour`: one every three hours, in from behind the eye, a while at the platform, and away. */
function noseAt(hour: F): F {
  const p = fract(hour.sub(16.05).div(3)).toVar();
  const arriving = mix(-70, 46, float(1).sub(pow(p.div(0.34).oneMinus().max(0), 2)));
  const leaving = pow(p.sub(0.52).div(0.48).max(0), 2).mul(1000).add(46);
  return select(p.lessThan(0.34), arriving, leaving);
}

/** One car, `x` along it from its middle and `y` up from the water. */
function car(x: F, y: F, which: F, light: Light, sheet: ReturnType<typeof cel>) {
  const out = abs(x).toVar();
  const nose = select(which.lessThan(0.5), smoothstep(2.9, 0, x.add(CAR / 2)).mul(1.1), float(0));
  const side = x.sign().toVar();
  const hull = box(vec2(out, y), 0, 2.72, CAR / 2 - 0.55, 1.42).mul(vec3(1, side, 1));
  const body = grown(hull, nose.mul(y.sub(2.2).mul(0.6).clamp(0, 1)).negate().add(0.2));
  const cream = vec3(0.97, 0.95, 0.94);
  const red = vec3(0.8, 0.2, 0.24);
  const band = smoothstep(0.02, -0.02, abs(y.sub(1.72)).sub(0.34));
  const pin = smoothstep(0.012, -0.012, abs(y.sub(1.96)).sub(0.03));
  const paint = mix(mix(cream, red, band), cream, pin).toVar();
  const door = abs(out.sub(3.1)).toVar();
  const leaf = max(door.sub(0.62), abs(y.sub(2.55)).sub(1.22)).toVar();
  paint.mulAssign(smoothstep(0.03, 0, abs(leaf).sub(0.012)).mul(-0.34).add(1));
  sheet.put(body, paint, 0.5);

  // Inside: a lit ceiling, a rack, seat backs, and people who are not all looking out.
  const cell = 1.55;
  const seat = floor(x.div(cell)).toVar();
  const fx = fract(x.div(cell)).sub(0.5).mul(cell).toVar();
  const doorway = step(door, 0.9).toVar();
  const shut = box(vec2(door.sub(0.31), y), 0, 3.02, 0.2, 0.52).x.sub(0.04);
  const open = max(abs(fx).sub(0.62), abs(y.sub(2.98)).sub(0.5));
  const pane = flat(max(mix(open, shut, doorway), out.sub(CAR / 2 - 1.1))).toVar();
  sheet.put(grown(pane, 0.045), vec3(0.18, 0.17, 0.24));
  const inside = mix(
    vec3(1.22, 0.96, 0.66),
    vec3(0.8, 0.54, 0.38),
    smoothstep(3.45, 2.5, y),
  ).toVar();
  inside.mulAssign(
    smoothstep(0.02, 0, abs(y.sub(3.2)).sub(0.02))
      .mul(-0.4)
      .add(1),
  );
  inside.assign(
    mix(inside, vec3(0.2, 0.3, 0.44), smoothstep(0.02, -0.01, max(y.sub(2.72), abs(fx).sub(0.5)))),
  );
  const draw = hash(vec2(seat.mul(3.1), which.mul(17).add(4))).toVar();
  const way = hash(vec2(which.mul(5).add(2), seat.mul(1.7)))
    .sub(0.5)
    .toVar();
  // Shoulders, and a head that leans: on the glass, or over something held.
  const w = vec2(fx.add(draw.sub(0.7).mul(0.15)), y).toVar();
  const shoulders = length(w.sub(vec2(0, 2.44)).div(vec2(0.25, 0.44)))
    .sub(1)
    .mul(0.25);
  const crown = vec2(way.mul(0.16), abs(way).mul(-0.1).add(2.99));
  const head = length(w.sub(crown).mul(vec2(1.12, 0.94))).sub(0.118);
  const hair = box(w.sub(vec2(way.mul(0.1), 0)), 0, 2.88, 0.07, 0.1)
    .x.sub(0.05)
    .add(step(draw, 0.72));
  const neck = box(w, 0, 2.86, 0.045, 0.1).x;
  const who = min(min(head, neck), min(hair, shoulders));
  const rider = smoothstep(0.015, -0.01, who).mul(step(0.5, draw)).mul(doorway.oneMinus());
  inside.assign(mix(inside, vec3(0.17, 0.13, 0.22), rider));
  const reflected = mix(light.horizon, light.zenith, smoothstep(2.5, 3.5, y));
  const streak = smoothstep(0.35, 0.3, abs(fract(x.mul(0.21).add(y.mul(0.16))).sub(0.5)));
  const glass = mix(
    inside.mul(0.4).add(reflected.mul(streak.mul(0.22).add(0.44))),
    inside.mul(1.22),
    light.night,
  );
  sheet.put(pane, vec3(0, 0, 0));
  sheet.shine(pane, glass);

  const at = vec2(x, y);
  sheet.shine(
    only(disc(at, 0.9 - CAR / 2, 1.75, 0.13), step(which, 0.5)),
    vec3(1.5, 1.3, 0.9).mul(light.night.mul(0.8).add(0.5)),
  );
  sheet.shine(
    only(disc(at, CAR / 2 - 0.6, 1.8, 0.12), step(CARS - 1.5, which)),
    vec3(1.5, 0.14, 0.14),
  );
  const bogie = all(
    box(vec2(abs(out.sub(6)).sub(0.95), y), 0, 1.12, 0.42, 0.2),
    box(at, 0, 1.16, 1.6, 0.14),
  );
  sheet.put(bogie, vec3(0.13, 0.13, 0.2));
}

/**
 * The wires over the line at a point of it: `s` metres ahead, `y` up, where
 * a pixel takes in `run` metres of the line. Past a few of those a pixel, a
 * wire's sag is its mean.
 */
function wires(s: F, y: F, run: F, soft: F): Shape {
  const beyond = fract(s.div(SPAN)).sub(0.5).toVar();
  const sag = mix(beyond.mul(beyond).mul(4), 1 / 3, smoothstep(0.5, 2.5, run)).toVar();
  // Measured in pixels across it, however steep it runs, so a wire is a whole line to the horizon.
  const wire = (at: F): F => {
    const off = y.sub(at).toVar();
    const pixel = max(fwidth(off).mul(0.5), soft).toVar();
    return abs(off).sub(0.018).max(0).div(pixel).sub(0.35);
  };
  const nearest = min(
    wire(sag.mul(0.75).add(7.3)),
    min(wire(sag.mul(0.9).add(8.3)), wire(float(6.2))),
  );
  return flat(nearest.mul(soft).add(step(0.9, soft).mul(9)));
}

/** What the wires hang from, and who sits on them, while a pixel takes in less of the line than they do. */
function overhead(s: F, y: F, run: F, sheet: ReturnType<typeof cel>) {
  const p: V2 = vec2(fract(s.div(SPAN).add(0.5)).sub(0.5).mul(SPAN), y).toVar();
  const arms = all(
    box(p, 0.3, 6.5, 0.2, 0.3),
    box(p, 0, 8.2, 0.95, 0.06),
    box(p, 0, 7.2, 0.7, 0.05),
  );
  sheet.put(only(arms, step(run, 0.9)), POST, 0.08);
  const which = floor(s.div(SPAN)).toVar();
  let birds: F = float(1e3);
  for (let i = 0; i < 4; i++) {
    const along = hash(vec2(which, i)).sub(0.5).mul(13).add(8).toVar();
    const on = along.div(SPAN).pow(2).mul(3).add(8.52);
    birds = min(birds, length(p.sub(vec2(along, on)).mul(vec2(1, 0.8))).sub(0.13));
  }
  sheet.put(
    only(flat(birds), step(0.4, hash(vec2(which, 9))).mul(step(run, 0.3))),
    vec3(0.12, 0.12, 0.22),
  );
}

/** What runs on it at `hour`, and what it stands on. */
function running(s: F, y: F, hour: F, light: Light, sheet: ReturnType<typeof cel>) {
  const pier = max(
    abs(fract(s.div(5.5)).sub(0.5))
      .mul(5.5)
      .sub(0.17),
    abs(y.sub(0.2)).sub(0.5),
  );
  sheet.put(flat(pier), vec3(0.34, 0.34, 0.44));
  const deck: Shape = vec3(abs(y.sub(0.72)).sub(0.16), 0, y.sub(0.72).sign());
  sheet.put(deck, mix(vec3(0.5, 0.49, 0.57), vec3(0.78, 0.74, 0.76), step(0.8, y)), 0.06);

  const along = s.sub(noseAt(hour)).toVar();
  If(along.greaterThan(-4).and(along.lessThan(CAR * CARS + 4)), () => {
    const number = floor(along.div(CAR))
      .clamp(0, CARS - 1)
      .toVar();
    const x = along.sub(number.add(0.5).mul(CAR)).toVar();
    const link = box(
      vec2(min(along.sub(CAR).abs(), along.sub(CAR * 2).abs()), y),
      0,
      2.5,
      0.6,
      1.05,
    );
    sheet.put(link, vec3(0.2, 0.19, 0.26));
    car(x, y, number, light, sheet);
  });
}

export function line(u: Later, sky: OpenSky, show: Show): Mesh {
  const material = new MeshBasicNodeMaterial({ transparent: true });
  material.fog = false;
  material.depthWrite = false;
  material.colorNode = Fn(() => {
    const at = vec3(positionWorld).toVar();
    const from = at.sub(cameraPosition).toVar();
    const far = length(from).toVar();
    const soft = u.pixel.mul(far).mul(0.8).toVar();
    const sheet = cel(soft);
    const [s, y] = [at.z.negate().toVar(), at.y];
    const hour = hourAt(u, at).toVar();
    const light = sky.light(hour);
    const run = fwidth(s).toVar();
    // A post is never narrower than its pixel, and past where that makes a fence of them there are none.
    const post = box(vec2(fract(s.div(SPAN).add(0.5)).sub(0.5).mul(SPAN), y), 0, 4.4, 0.11, 4.5);
    sheet.put(grown(only(post, step(run, 0.9)), run.mul(0.4).sub(0.11).max(0)), POST, 0.08);
    // Read before the branch: how wide a wire is comes from the pixels beside it.
    sheet.put(wires(s, y, run, soft), vec3(0.16, 0.18, 0.3));
    If(y.greaterThan(OVERHEAD), () => overhead(s, y, run, sheet)).Else(() =>
      running(s, y, hour, light, sheet),
    );
    const shown = vec3(0, 0, 0).toVar();
    // Most of it is open air: nothing there to paint.
    If(sheet.cover.greaterThan(0.002), () => {
      const look = from.div(far).toVar();
      const turned = sheet.facing().toVar();
      const colour = painted(light, {
        base: sheet.ink,
        normal: vec3(turned.z, turned.y, turned.x.negate()),
        look,
        inside: insetOf(u, sheet.deep, far),
        gloss: float(0.25),
      }).add(sheet.glow);
      shown.assign(show(aired(light, colour, look, far)));
    });
    return vec4(shown, sheet.cover.mul(smoothstep(LINE.far, LINE.far * 0.6, s)));
  })();
  const geometry = new PlaneGeometry(LINE.near + LINE.far, LINE.tall);
  geometry.rotateY(Math.PI / 2);
  geometry.translate(LINE.x, LINE.tall / 2, (LINE.near - LINE.far) / 2);
  return new Mesh(geometry, material);
}
