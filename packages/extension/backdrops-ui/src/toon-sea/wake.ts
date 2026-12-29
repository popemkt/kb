/** A fixed-step damped wave equation on a foreshortened patch of water.
 * R is elevation, G velocity, B the foam that outlives a stroke. A brush
 * deposits a continuous line between observations, even on slow frames. */
import {
  Fn,
  abs,
  clamp,
  dot,
  exp,
  float,
  length,
  max,
  min,
  smoothstep,
  uv,
  vec2,
  vec4,
} from "three/tsl";
import type { OffscreenInputs } from "@kb/scene-gpu";
import {
  FOCAL,
  wakeScale,
  surface,
  project,
  incidence,
  WAKE_DEPTH,
  FORESHORTENING,
} from "./surface";
import type { Sea } from "./toon-sea-shader";

export function wakeFragment(u: Sea, { history, size }: OffscreenInputs) {
  return Fn(() => {
    const at = uv();
    const here = history(at).xyz.toVar();
    const left = vec2(float(1).div(size.x), 0);
    const up = vec2(0, float(1).div(size.y));
    const brush = u.hand.zw.sub(u.hand.xy);
    // Store the wake on the mesh. Project each texel into the hand's
    // space when painting it, so the water carries it after release.
    const depth = at.y.oneMinus().mul(WAKE_DEPTH);
    const x = at.x.sub(0.5).mul(u.aspect);
    const field = surface(u, x, depth).toVar();
    const h = field.x;
    // A front face magnifies depth. Limit the vertical speed of the
    // advancing wave using the derivative of the projection on that face.
    const stretch = incidence(x, depth.mul(h.oneMinus()), field).mul(FOCAL).div(max(0.017, depth));
    const metric = clamp(abs(stretch), 1, 4).toVar();
    const lateral = history(at.add(left))
      .x.add(history(at.sub(left)).x)
      .sub(here.x.mul(2));
    const along = history(at.add(up))
      .x.add(history(at.sub(up)).x)
      .sub(here.x.mul(2));
    // Project both the initial footprint and the speed of its front.
    // Depth contracts faster than width as the line of sight gets lower.
    const scale = wakeScale(depth);
    const aspect = scale.mul(0.56).add(0.44).toVar();
    const dz = aspect.div(metric);
    const laplace = lateral.add(along.mul(dz.mul(dz))).mul(scale.mul(scale));
    const pt = vec2(at.x.mul(u.aspect), project(depth, h).mul(FORESHORTENING)).sub(u.hand.xy);
    const t = clamp(dot(pt, brush).div(max(0.000001, dot(brush, brush))), 0, 1);
    const offset = pt.sub(brush.mul(t));
    const r = length(vec2(offset.x, offset.y.div(aspect)))
      .mul(32)
      .div(scale)
      .toVar();
    const push = exp(r.mul(r).negate()).mul(u.pressure);
    const damp = smoothstep(0, 0.065, at.y).mul(smoothstep(1, 0.938, at.y));
    const velocity = here.g
      .add(laplace.mul(0.39))
      .mul(0.957)
      .sub(push.mul(float(1).sub(r.mul(r))));
    const next = here.r.add(velocity).mul(0.987);
    return vec4(
      next.mul(damp),
      velocity.mul(damp),
      min(0.54, max(here.b.mul(0.968), push.mul(2.35))),
      1,
    );
  })();
}

export interface Stroke {
  readonly x: number;
  readonly y: number;
}
const STEP = 1 / 60;

export function trail() {
  let balance = 0;
  let previous: Stroke | null = null;
  let age = Infinity;
  const exposure = () => Math.min(1, Math.max(0, (2.6 - age) * 2));
  let pulse = 0;
  return (
    dt: number,
    point: Stroke | null,
    tap: boolean,
    run: (from: Stroke, to: Stroke, force: number) => void,
  ) => {
    if (dt <= 0) return exposure();
    balance += Math.min(dt, STEP * 4);
    const n = Math.floor(balance / STEP);
    if (!n) return exposure();
    balance -= n * STEP;
    const end = point ?? { x: 0, y: 0 };
    const start = previous && point && !tap ? previous : end;
    previous = point;
    const dx = (end.x - start.x) / n;
    const dy = (end.y - start.y) / n;
    const pressure = point ? Math.min(0.34, Math.hypot(dx, dy) * 10) : 0;
    // A resting hand sends up an occasional small ring. With the hand
    // gone even the sleeping sea pays nothing to update the wave field.
    pulse = point && pressure < 0.01 && !tap ? pulse + n * STEP : 0;
    const resting = pulse >= 2.35;
    if (resting) pulse = 0;
    const force = tap ? 1 : resting ? 0.15 : pressure;
    age = force > 0 ? 0 : age + n * STEP;
    if (!exposure()) return 0;
    for (let i = 0; i < n; i++) {
      run(
        { x: start.x + i * dx, y: start.y + i * dy },
        { x: start.x + (i + 1) * dx, y: start.y + (i + 1) * dy },
        i === 0 ? force : pressure,
      );
    }
    return exposure();
  };
}
