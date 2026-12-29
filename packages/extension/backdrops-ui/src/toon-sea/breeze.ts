/** A passing finger pushes vapour outward. Hold a low resolution history
 * of its swept area, in frame-height units, so the opening can linger
 * behind a fast gesture. The air is clear again after a few seconds. */
import type { Rng } from "../scene/rng";
import { loft, skyField } from "./loft";
import { HORIZON } from "./toon-sea-shader";
import type { Stroke } from "./wake";
import { damp, lerp, smoothstep } from "../scene/math";

const ROWS = 36;
const RADIUS = 0.154;
export function breeze(rng: Rng, inCloud: (x: number, y: number) => boolean) {
  const loose = loft(rng, inCloud);
  const pressure = skyField(ROWS);
  const { texture: field, pitch, image } = pressure;
  let air = new Float32Array(0);
  let last: Stroke | null = null;
  let moving = false;
  const size = (aspect: number) => {
    loose.size(aspect);
    if (!pressure.size(aspect)) return;
    air = new Float32Array(image.data.length);
    last = null;
    moving = false;
  };
  function sweep(point: Stroke, gain: number, impulse: number, brush: number) {
    const columns = image.width;
    const reach = RADIUS * brush * pitch;
    const start = impulse ? point : (last ?? point);
    const x = point.x * pitch,
      y = (point.y - HORIZON) * pitch;
    const dx = start.x * pitch - x,
      dy = (start.y - HORIZON) * pitch - y;
    const length2 = dx * dx + dy * dy;
    const travel = Math.sqrt(length2) / pitch;
    const stroke = last ? Math.min(0.12, travel * 1.8) : 0.072;
    const strength = damp(0, gain, 12, stroke + impulse);
    const low = Math.max(0, Math.floor(x + Math.min(0, dx) - reach));
    const high = Math.min(columns, x + Math.max(0, dx) + reach);
    for (let j = 0; j < ROWS; j++) {
      for (let i = low; i < high; i++) {
        const a = i + 0.5 - x,
          b = j + 0.5 - y;
        const t = Math.min(1, Math.max(0, (a * dx + b * dy) / Math.max(0.00001, length2)));
        const r2 = ((a - dx * t) ** 2 + (b - dy * t) ** 2) / (reach * reach);
        const index = j * columns + i;
        const old = air[index] ?? 0;
        const fresh = old + Math.max(0, smoothstep(1, 0, r2) - old) * strength;
        air[index] = fresh;
        // Release only where the brush first parts intact vapour. Moving
        // through the opening again should leave it empty until it heals.
        if (old < 0.26 && fresh >= 0.26) {
          loose.lift((i + 0.5) / pitch, HORIZON + (j + 0.5) / pitch, a - dx * t, b - dy * t, brush);
        }
      }
    }
  }
  function update(dt: number, point: Stroke | null, gain: number, impulse = 0, brush = 1) {
    if (dt <= 0) return false;
    const stationary = !point || (point.x === last?.x && point.y === last.y);
    const sweeping = point !== null && brush > 0 && (!stationary || impulse > 0);
    if (!moving && !loose.active() && !sweeping) {
      last = point;
      return false;
    }
    // Erode the thinner outskirts first. A long, stationary hover
    // should let the cloud grow back around the hand.
    for (let i = 0; i < air.length; i++) air[i] = Math.max(0, (air[i] ?? 0) - dt * 0.263);
    if (sweeping) sweep(point, gain, impulse, brush);
    loose.advance(dt);
    last = point;
    moving = false;
    for (let i = 0; i < air.length; i++) {
      const density = Math.round(255 * (air[i] ?? 0));
      image.data[i] = density;
      if (density > 0) moving = true;
    }
    field.needsUpdate = true;
    return true;
  }
  return {
    field,
    tufts: loose.texture,
    size,
    update,
    dispose: () => {
      field.dispose();
      loose.texture.dispose();
    },
  };
}

/** The first crossing lights the disc, then a pulse of reflected light
 * travels from the horizon to the viewer. Don't retrigger on a held hand. */
export function lightContact() {
  const flash = { age: 3, strength: 0 };
  let inside = false;
  let start = 0,
    peak = 0;
  return (dt: number, distance: number, radius: number, pressed: boolean, hover = 1) => {
    if (dt <= 0) return flash;
    flash.age = Math.min(3, flash.age + dt);
    const rise = smoothstep(0, 0.24, flash.age);
    flash.strength = lerp(start, peak, rise) * smoothstep(1.43, 0.34, flash.age);
    if (distance < radius && (pressed || (!inside && flash.age > 0.48))) {
      // The next pulse starts from the light already on the disc. Even a
      // tap halfway through the turn must not snap the crescent thinner.
      start = flash.strength;
      peak = pressed ? 1 : hover;
      flash.age = 0;
    }
    inside = distance < radius * (inside ? 1.52 : 1);
    return flash;
  };
}

/** Orbit the light in a fixed plane. Consecutive taps cross the dark
 * and full poles in turn. Pause briefly at each pole so even the thin
 * sliver right before new moon has time to disappear. */
export function moonPhase() {
  const crescent = Math.acos(-0.63);
  const duration = 1.52;
  const steps: number[] = [];
  let side = 0;
  function advance(dt: number) {
    let progress = side;
    for (let i = steps.length - 1; i >= 0; i--) {
      const elapsed = (steps[i] ?? 0) + dt;
      if (elapsed >= duration) {
        side = 1 - side;
        steps.splice(i, 1);
        progress += 1;
      } else {
        steps[i] = elapsed;
        progress += smoothstep(0, duration, elapsed);
      }
    }
    const half = progress % 2;
    const offset = (half % 1) - 0.5;
    const arc = Math.sign(offset) * Math.max(0, (Math.abs(offset) - 0.065) / 0.435);
    return half < 1 ? Math.PI + arc * (Math.PI - crescent) : arc * crescent;
  }
  return { tap: () => steps.push(0), advance };
}
