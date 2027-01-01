/**
 * The line: two rails laid in the water to the horizon, just awash, a mast
 * every few metres on its far side and the wires between them, with somebody
 * small sitting on one.
 */
import type { Mesh } from "three/webgpu";
import { max, mix, screenUV, smoothstep, step, vec3 } from "three/tsl";
import type { Show } from "../open-sky/easel";
import type { OpenSky } from "../open-sky/open-sky";
import { crossing, ebb, type Later } from "./air";
import { mould, type Stuff, type Vec } from "./mould";
import { LINE } from "./plan";
import { isKind, shines, solid } from "./solid";
import { TRAIN } from "./timetable";

const ON = { sleeper: 1, rail: 2, wire: 3, signal: 4 } as const;
const MAST: Stuff = { ink: "5f5a78" };
const WIRE: Stuff = { ink: "3a3860", kind: ON.wire };

/** How far along the line things are, and how far of it is drawn. */
const SPAN = 22;
const FIRST = 15;
const SPANS = 24;
const FAR = 1500;
/** How many sleepers are laid one by one. */
const TOLD = 170;

export function track(u: Later, sky: OpenSky, show: Show): Mesh {
  const m = mould();
  const middle = (6 - FAR) / 2;
  const half = (6 + FAR) / 2;
  for (const side of [1, -1]) {
    m.box([LINE.x + side * 0.62, LINE.rail - 0.07, middle], [0.04, 0.07, half], {
      ink: "8c6a62",
      kind: ON.rail,
    });
  }
  // Sleepers, just awash, as far as they can be told apart; past that a band as dark as they make the water.
  for (let i = 0; i < TOLD; i++) {
    m.box([LINE.x, LINE.rail - 0.19, 4 - i * 0.74], [1.18, 0.06, 0.125], {
      ink: "6f5563",
      kind: ON.sleeper,
    });
  }
  const beyond = 4 - TOLD * 0.74;
  m.box([LINE.x, LINE.rail - 0.19, (beyond - FAR) / 2], [1.18, 0.05, (beyond + FAR) / 2], {
    ink: "85768f",
    kind: ON.sleeper,
  });
  const x = LINE.x - 2.2;
  const at = (i: number) => -(FIRST + i * SPAN);
  for (let i = 0; i < SPANS; i++) {
    const z = at(i);
    m.rod([x, -0.3, z], [x, 7.9, z], 0.09, MAST);
    m.rod([x, 6.95, z], [LINE.x + 0.35, 6.7, z], 0.04, MAST);
    m.rod([x, 7.6, z], [LINE.x - 0.3, 6.78, z], 0.028, MAST);
    m.rod([x - 0.55, 7.7, z], [x + 0.55, 7.7, z], 0.035, MAST);
    for (const d of [-0.5, 0.5]) m.ball([x + d, 7.8, z], [0.06, 0.1, 0.06], { ink: "eef0f6" }, 4);
  }
  const wire = (from: Vec, sag: number, radius: number) => {
    const steps = 6;
    const line = Array.from({ length: SPANS * steps + 1 }, (_, i): Vec => {
      const t = (i % steps) / steps;
      return [from[0], from[1] - sag * 4 * t * (1 - t), at(-1) - (i * SPAN) / steps];
    });
    for (const [i, to] of line.entries()) {
      const before = line[i - 1];
      if (before) m.rod(before, to, radius, WIRE, { sides: 4 });
    }
  };
  wire([x - 0.5, 7.9, 0], 0.9, 0.014);
  wire([x + 0.5, 7.9, 0], 0.9, 0.014);
  wire([LINE.x, 6.98, 0], 0.55, 0.014);
  wire([LINE.x, 6.32, 0], 0.03, 0.012);
  // Somebody small, on the near wire.
  const perch = (i: number, t: number) => {
    const [px, py, pz] = [x + 0.5, 7.9 - 0.9 * 4 * t * (1 - t), at(i) - t * SPAN];
    m.ball([px, py + 0.1, pz], [0.075, 0.1, 0.12], { ink: "2a2748" }, 5);
    m.ball([px, py + 0.22, pz + 0.05], [0.055, 0.055, 0.06], { ink: "2a2748" }, 5);
  };
  for (const t of [0.3, 0.34, 0.42, 0.62]) perch(0, t);
  for (const t of [0.5, 0.55]) perch(1, t);
  // A signal for what comes up the line.
  const post = LINE.x + 1.95;
  m.rod([post, 0, -27], [post, 3.5, -27], 0.045, MAST);
  m.box([post, 3.2, -26.94], [0.16, 0.38, 0.08], { ink: "33314a" });
  for (const [i, y] of [3.4, 3.02].entries()) {
    m.rod([post, y, -26.87], [post, y, -26.85], 0.09, MAST, {
      sides: 12,
      caps: { ink: i === 0 ? "ff5a50" : "5cf0b0", kind: ON.signal },
    });
  }

  return solid(u, sky, show, m.geometry(), {
    awash: true,
    detail: ({ at: here, kind, far, nth, light }, paint) => {
      const pixel = u.pixel.mul(far).toVar();
      const run = pixel.mul(far).div(2.5).toVar();
      const rail = isKind(kind, ON.rail).toVar();
      const worn = smoothstep(LINE.rail - 0.02, LINE.rail - 0.005, here.y)
        .mul(rail)
        .toVar();
      paint.ink.assign(mix(paint.ink, vec3(0.93, 0.92, 0.96), worn));
      paint.gloss.assign(max(paint.gloss, worn.mul(0.95)));
      // What lies in the water runs out into the page with it.
      paint.gone.assign(ebb(u, screenUV, light.hand).mul(max(rail, isKind(kind, ON.sleeper))));
      // Where the line goes through a ring it lights up.
      const through = crossing(u, here, max(run.mul(1.1), 0.16)).mul(step(here.y, 0.5));
      paint.lamp.addAssign(
        mix(light.sunlight, vec3(1, 1, 1), 0.5)
          .mul(through)
          .mul(1.1),
      );
      // Red while a train is in the way.
      const { near } = u.almanac.lineAt(nth);
      const stands = step(near, 90).mul(step(-TRAIN.long, near));
      const signal = isKind(kind, ON.signal).toVar();
      const on = mix(smoothstep(3.3, 3.1, here.y), smoothstep(3.1, 3.3, here.y), stands);
      shines(paint, paint.ink.mul(on.mul(1.7).add(0.12)), signal);
    },
  });
}
