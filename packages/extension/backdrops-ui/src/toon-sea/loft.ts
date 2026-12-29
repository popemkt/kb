/** Two scales of airborne vapour. The broad pressure field cuts into
 * the bank. Loose tufts need finer detail as they turn in the air. */
import { DataTexture, LinearFilter, RedFormat } from "three/webgpu";
import { clamp, smoothstep, TAU } from "../scene/math";
import type { Rng } from "../scene/rng";
import { HORIZON } from "./toon-sea-shader";

export function skyField(rows: number) {
  const texture = new DataTexture();
  texture.format = RedFormat;
  texture.minFilter = texture.magFilter = LinearFilter;
  const pitch = rows / (1 - HORIZON);
  const image = { data: new Uint8Array(0), width: 0, height: rows };
  function size(aspect: number) {
    const width = Math.ceil(aspect * pitch);
    if (width === image.width) return false;
    texture.dispose();
    image.width = width;
    image.data = new Uint8Array(width * rows);
    texture.image = image;
    texture.needsUpdate = true;
    return true;
  }
  return { texture, image, pitch, size };
}

interface Tuft {
  age: number;
  life: number;
  x: number;
  y: number;
  kickX: number;
  kickY: number;
  rise: number;
  turn: number;
  phase: number;
  radius: number;
}

/** A soft kernel. Several overlapping lobes give each tuft a little
 * dense centre, some smaller curls and a loose end that trails off. */
function puff(
  image: ReturnType<typeof skyField>["image"],
  x: number,
  y: number,
  r: number,
  gain: number,
) {
  const { width, height, data } = image;
  const endX = Math.min(width, x + r),
    endY = Math.min(height, y + r);
  for (let j = Math.max(0, Math.floor(y - r)); j < endY; j++) {
    const dy = (j + 0.5 - y) / r;
    for (let i = Math.max(0, Math.floor(x - r)); i < endX; i++) {
      const dx = (i + 0.5 - x) / r;
      const volume = 1 - dx * dx - dy * dy;
      if (volume <= 0) continue;
      const k = i + j * width;
      const old = data[k] ?? 0;
      data[k] = Math.round(old + (255 - old) * volume * volume * gain);
    }
  }
}

export function loft(rng: Rng, inCloud: (x: number, y: number) => boolean) {
  const layer = skyField(108);
  const tufts: Tuft[] = [];
  function lift(x: number, y: number, outX: number, outY: number, brush: number) {
    if (tufts.length >= 128 || !rng.chance(0.023 / brush) || !inCloud(x, y)) return;
    const angle = Math.atan2(outY, outX) + rng.range(-0.83, 0.83);
    const kick = rng.range(0.048, 0.141) * Math.sqrt(brush);
    tufts.push({
      age: 0,
      life: rng.range(2.1, 3.6),
      x,
      y,
      kickX: Math.cos(angle) * kick,
      kickY: Math.sin(angle) * kick * 0.68,
      rise: rng.range(0.015, 0.06),
      turn: rng.range(-1.6, 1.6),
      phase: rng.range(0, TAU),
      radius: (0.01 + 0.026 * rng.next() ** 2) * clamp(Math.sqrt(brush), 0.67, 1.2),
    });
  }

  function advance(dt: number) {
    if (!tufts.length) return;
    layer.image.data.fill(0);
    for (let i = tufts.length - 1; i >= 0; i--) {
      const tuft = tufts[i];
      if (!tuft) continue;
      tuft.age += dt;
      const t = tuft.age;
      if (t >= tuft.life) {
        tufts.splice(i, 1);
        continue;
      }
      // The initial outward impulse runs down quickly, leaving a slow
      // buoyant drift and a turn with almost no weight to it.
      const f = t / tuft.life;
      const coast = 1 - Math.exp(-t * 3.1);
      const spin = tuft.phase + tuft.turn * (0.52 * coast + t * 0.32);
      const sway = 0.016 * (Math.sin(spin + 1.8 * t) - Math.sin(tuft.phase));
      const x = layer.pitch * (tuft.x + tuft.kickX * coast + 0.023 * t + sway);
      const y = layer.pitch * (tuft.y - HORIZON + tuft.kickY * coast + tuft.rise * t + 0.52 * sway);
      const opacity = smoothstep(0, 0.11, t) * smoothstep(1, 0.29, f);
      const r = layer.pitch * tuft.radius * (0.82 + 0.56 * f);
      const a = Math.cos(spin) * r,
        b = Math.sin(spin) * r;
      puff(layer.image, x, y, r * 1.46, opacity * 0.16);
      puff(layer.image, x, y, r, opacity * 0.72);
      puff(layer.image, x + a * 0.6, y + b * 0.6, r * 0.73, opacity * 0.75);
      puff(layer.image, x - b * 0.42 - a * 0.38, y + a * 0.42 - b * 0.38, r * 0.69, opacity * 0.67);
      puff(layer.image, x - a * 0.81, y - b * 0.81, r * 0.53, opacity * 0.55);
      puff(layer.image, x - a * 1.2 + b * 0.25, y - b * 1.2 - a * 0.25, r * 0.38, opacity * 0.36);
    }
    layer.texture.needsUpdate = true;
  }
  return {
    texture: layer.texture,
    lift,
    advance,
    active: () => tufts.length > 0,
    size: (aspect: number) => {
      if (layer.size(aspect)) tufts.length = 0;
    },
  };
}
