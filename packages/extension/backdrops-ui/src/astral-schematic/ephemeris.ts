/**
 * The orrery's other view (`Mechanism.ephemeris`): a sheet drawn off to the
 * left of the instrument, on which each pen writes its height as it goes, so
 * a planet on its circle leaves a wave. The shaft that carries the pens feeds
 * the sheet too, so what is written a way along it is where the pen stood
 * that much of a turn ago: nothing is recorded, and a planet turned back
 * takes its wave back with it. It is a set of ribbons, a line's width in
 * pixels.
 */
import { Fn, attribute, mix, uniform, varying, vec4 } from "three/tsl";
import {
  BufferGeometry,
  DoubleSide,
  DynamicDrawUsage,
  Float32BufferAttribute,
  Mesh,
  MeshBasicNodeMaterial,
} from "three/webgpu";
import type { Grounds } from "../gpu/gpu-scene";
import type { textScrim } from "../gpu/text-scrim";
import type { Mechanism, PenShape } from "./schematic";
import { INKS } from "./schematic-shader";
import { stroke } from "./ink";
import { besideWords } from "./lines";
import type { AstralUniforms } from "./uniforms";

/** How many lengths a pen's trace is drawn in. */
const LENGTHS = 240;
/** A trace's weight against a contour. */
const WEIGHT = 1.15;

/** Where the sheet lies on the page: the instrument's centre and unit (frame units), and a device pixel. */
interface SheetPlace {
  readonly x: number;
  readonly y: number;
  readonly unit: number;
  readonly px: number;
}

/** What a pen on a circle writes: its height now and a quarter of its turn ago (the instrument's units, from its centre), and how far it goes a radian of the shaft. */
export interface Trace {
  readonly now: number;
  readonly quarter: number;
  readonly ratio: number;
}

/** Where a pen stood when the shaft was `back` radians behind. */
export const heightAt = ({ now, quarter, ratio }: Trace, back: number): number =>
  now * Math.cos(ratio * back) + quarter * Math.sin(ratio * back);

export function ephemeris(
  u: AstralUniforms,
  grounds: Grounds,
  scrim: ReturnType<typeof textScrim>,
  sheet: NonNullable<Mechanism["ephemeris"]>,
  pens: readonly PenShape[],
) {
  const points = LENGTHS + 1;
  const vertices = pens.length * points * 2;
  const four = (size: number) =>
    new Float32BufferAttribute(new Float32Array(vertices * size), size);
  const [position, side, line, ink] = [four(3), four(2), four(4), four(3)];
  position.setUsage(DynamicDrawUsage);
  const index: number[] = [];
  pens.forEach((pen, k) => {
    const metal = INKS[pen.metal];
    for (let i = 0; i < points; i++) {
      const v = (k * points + i) * 2;
      // It fades as it goes, and is gone at the sheet's end.
      const age = i / LENGTHS;
      const strength = pen.alpha * (1 - age) ** 1.6;
      for (const half of [0, 1]) {
        side.setXY(v + half, half * 2 - 1, 0);
        line.setXYZW(v + half, ...metal.line, strength);
        ink.setXYZ(v + half, ...metal.ink);
      }
      if (i < LENGTHS) index.push(v, v + 1, v + 2, v + 1, v + 3, v + 2);
    }
  });
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", position);
  geometry.setAttribute("side", side);
  geometry.setAttribute("line", line);
  geometry.setAttribute("ink", ink);
  geometry.setIndex(index);

  const material = new MeshBasicNodeMaterial();
  material.side = DoubleSide;
  material.transparent = true;
  material.depthWrite = false;
  const shown = uniform(1);
  const wide = u.line.mul(WEIGHT);
  material.colorNode = Fn(() => {
    const across = varying(attribute<"vec2">("side", "vec2").x.mul(wide.mul(0.5).add(1)));
    const drawn = attribute<"vec4">("line", "vec4");
    const night = grounds.ground.add(drawn.xyz);
    const day = grounds.paint(attribute<"vec3">("ink", "vec3"));
    // Ink on paper is fainter than light on a dark page, line for line.
    const strength = mix(drawn.w.sqrt(), drawn.w, u.dark);
    return vec4(
      mix(day, night, u.dark),
      stroke(across, wide).mul(strength).mul(shown).mul(besideWords(scrim)),
    );
  })();
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 1;

  return {
    mesh,
    /** Draw it at `place` with `written` on it; `wide` is a line's width (device pixels). */
    pose: ({ x, y, unit, px }: SheetPlace, written: readonly Trace[], width: number) => {
      const half = (width * WEIGHT * 0.5 + 1) * px;
      const apart = sheet.length / LENGTHS;
      written.forEach((trace, k) => {
        const up = (i: number) => heightAt(trace, (i * apart) / sheet.roller);
        for (let i = 0; i < points; i++) {
          // Across its own run, so it is as wide on a slope as on the level.
          const rise = up(i + 0.5) - up(i - 0.5);
          const size = Math.hypot(apart, rise);
          const [nx, ny] = [(rise / size) * half, (apart / size) * half];
          const [cx, cy] = [x + (sheet.station - i * apart) * unit, y + up(i) * unit];
          const v = (k * points + i) * 2;
          position.setXYZ(v, cx - nx, cy - ny, 0);
          position.setXYZ(v + 1, cx + nx, cy + ny, 0);
        }
      });
      position.needsUpdate = true;
    },
    /** How strongly it shows, 0–1. */
    show: (strength: number) => {
      shown.value = strength;
    },
    dispose: () => {
      geometry.dispose();
      material.dispose();
    },
  };
}
export type Ephemeris = ReturnType<typeof ephemeris>;
