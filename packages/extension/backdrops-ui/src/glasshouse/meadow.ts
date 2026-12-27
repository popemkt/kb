import {
  BufferGeometry,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  Mesh,
  MeshBasicNodeMaterial,
  RenderTarget,
  Scene,
  Vector3,
} from "three/webgpu";
import {
  attribute,
  dot,
  normalWorld,
  positionLocal,
  positionWorld,
  mix,
  vec2,
  screenUV,
  sin,
  smoothstep,
  vec3,
} from "three/tsl";
import { disposeGraph } from "@kb/scene-gpu";
import { fbm4 } from "../gpu/noise";
import { assembly } from "../gpu/fabrication";
import type { Rng } from "../scene/rng";
import { TAU } from "../scene/math";
import { PIER_OFFSET, VALLEY_SHIFT, VALLEY_WIDTH, type Light } from "./sun";

type RGB = [number, number, number];
const milk: RGB = [1.13, 1.042, 0.994];
const pearl: RGB = [0.504, 0.61, 0.744];
const gold: RGB = [1.51, 0.695, 0.037];
const olive: RGB = [0.087, 0.157, 0.013];

type Ribbon = (
  root: Vector3,
  tip: Vector3,
  arch: Vector3,
  width: Vector3,
  stroke: { ink: RGB; phase: number; bend: number; base: number },
) => void;

function vines(ribbon: Ribbon, random: Rng) {
  // Narrow uprights and the tangle of ivy that climbs out of each
  // planter into the rafters, in front of the two outer vistas.
  for (const x of [-0.064, 0.018, 0.071]) {
    ribbon(new Vector3(x, 0, 0), new Vector3(x, 3.25, 0), new Vector3(), new Vector3(0.046, 0, 0), {
      ink: [0.049, 0.071, 0.086],
      phase: 0,
      bend: 0,
      base: 0,
    });
  }
  for (let i = 0; i < 7; i++) {
    const root = random.range(-0.1, 0.1);
    const phase = random.range(0, TAU);
    const bend = random.range(0.018, 0.061);
    const length = random.range(0.054, 0.21);
    const shoot = (t: number) =>
      new Vector3(root + Math.sin(t * 9 + phase) * length, t * 2.74, 0.08 + i * 0.016);
    for (let j = 0; j < 32; j++) {
      const a = shoot(j / 32);
      const b = shoot((j + 1) / 32);
      const move = { phase, bend, base: 1 };
      const shade = random.range(0.16, 1.29);
      const ink: RGB = [shade * shade * 0.232, shade * 0.347, 0.017 + shade * 0.041];
      ribbon(a, b, new Vector3(), new Vector3(0.011, 0, 0), { ...move, ink: olive });
      const tip = a
        .clone()
        .add(
          new Vector3(
            random.range(-0.131, 0.131),
            -Math.min(a.y, random.range(0.051, 0.203)),
            0.061,
          ),
        );
      ribbon(
        a,
        tip,
        new Vector3(0, 0.012, 0.055),
        new Vector3(random.range(0.022, 0.048), 0.011, 0),
        { ...move, ink },
      );
    }
  }
}

function daisy(ribbon: Ribbon, random: Rng, center: Vector3, r: number) {
  const { x, z } = center;
  const phase = random.range(0, TAU);
  const bend = random.range(0.016, 0.038);
  const stem = new Vector3(x - r * 1.87, 0, z);
  ribbon(stem, center, new Vector3(-r * 0.37, 0, 0), new Vector3(r * 0.213, 0, 0), {
    ink: [0.033, 0.081, 0.012],
    phase,
    bend,
    base: 0,
  });
  ribbon(stem, center, new Vector3(-r * 0.35, 0, 0), new Vector3(r * 0.105, 0, 0), {
    ink: olive,
    phase,
    bend,
    base: 0,
  });
  const tilt = random.range(0.54, 0.745);
  for (let i = 0; i < 10; i++) {
    const a = (i * TAU) / 10;
    const petal = new Vector3(
      Math.cos(a),
      Math.sin(a) * tilt - Math.cos(a) * 0.4,
      -Math.sin(a) * 0.84,
    );
    const width = new Vector3(
      -Math.sin(a),
      Math.cos(a) * tilt + Math.sin(a) * 0.43,
      -Math.cos(a) * 0.84,
    ).multiplyScalar(r * 0.186);
    ribbon(
      center,
      center.clone().addScaledVector(petal, random.range(0.837, 1.049) * r),
      new Vector3(0, r * 0.074, -r * 0.09),
      width,
      { ink: petal.y < -0.2 ? pearl : milk, phase, bend, base: 1 },
    );
  }
  ribbon(
    center.clone().add(new Vector3(-r * 0.28, 0, r * 0.14)),
    center.clone().add(new Vector3(r * 0.28, 0, r * 0.14)),
    new Vector3(0, 0, 0.012),
    new Vector3(0, r * 0.194, 0),
    { ink: gold, phase, bend, base: 1 },
  );
}

/** Merged ribbons. Each tip carries its own compliance, and every petal
 * of a flower has exactly the phase and compliance of its stem's tip. */
function planting(random: Rng, u: Light, kind: "bank" | "ivy") {
  const vertices: number[] = [],
    colors: number[] = [],
    motion: number[] = [],
    triangles: number[] = [];
  const ribbon: Ribbon = (root, tip, arch, width, { ink, phase, bend, base }) => {
    const at = vertices.length / 3;
    for (let i = 0; i <= 6; i++) {
      const t = i / 6;
      const k = Math.sin(t * Math.PI);
      const point = root.clone().lerp(tip, t).addScaledVector(arch, k);
      for (const facing of [-1, 1]) {
        const offset = width.clone().multiplyScalar(facing * (0.09 + 0.91 * Math.sqrt(k)));
        vertices.push(...offset.add(point).toArray());
        const grade = (0.54 + t * 0.57) * (1 + facing * 0.185);
        colors.push(ink[0] * grade, ink[1] * grade, ink[2] * grade);
        motion.push(phase, bend * (base + (1 - base) * t * t));
      }
      const a = at + i * 2;
      if (i < 6) triangles.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
    }
  };
  if (kind === "ivy") vines(ribbon, random);
  for (let i = 0; i < 79; i++) {
    const x = random.range(kind === "bank" ? -0.29 : -0.42, 0.29);
    const z = random.range(-0.267, 0.17);
    const y = random.range(0.067, 0.532) - Math.max(0, x) * 0.52;
    const shade = random.range(0.39, 2.03);
    const phase = random.range(0, TAU);
    const ink: RGB = [shade * 0.129, shade * 0.262, shade * 0.019];
    ribbon(
      new Vector3(x, 0, z),
      new Vector3(x + random.range(-0.15, 0.21), y, z + random.range(-0.093, 0.17)),
      new Vector3(random.range(-0.079, 0.021), 0.051, 0),
      new Vector3(random.range(0.004, 0.027), 0, 0.006),
      { ink, phase, bend: 0.035, base: 0 },
    );
  }
  if (kind === "bank") {
    daisy(
      ribbon,
      random,
      new Vector3(0, random.range(0.736, 0.91), 0.034),
      random.range(0.097, 0.131),
    );
    daisy(ribbon, random, new Vector3(0.121, random.range(0.446, 0.55), -0.24), 0.064);
  }
  const geo = new BufferGeometry();
  geo.setIndex(triangles);
  geo.setAttribute("position", new Float32BufferAttribute(vertices, 3));
  geo.setAttribute("pigment", new Float32BufferAttribute(colors, 3));
  geo.setAttribute("flex", new Float32BufferAttribute(motion, 2));
  geo.computeVertexNormals();
  const mat = new MeshBasicNodeMaterial({ side: DoubleSide });
  const flex = attribute("flex", "vec2");
  const wind = sin(u.time.mul(1.71).add(flex.x)).mul(0.36).mul(u.wind).add(u.breeze).mul(flex.y);
  mat.positionNode = positionLocal.add(vec3(wind, wind.mul(-0.12), wind.mul(0.27)));
  const key = dot(normalWorld, vec3(0.54, 0.71, 0.45)).abs();
  mat.colorNode = attribute("pigment", "vec3").mul(key.mul(u.sun).mul(0.68).add(0.63));
  return new Mesh(geo, mat);
}

/** One nearer bed just inside the camera's near field. The thin stems
 * resolve with MSAA before the soft focus in the frame. */
export function meadowBed(random: Rng, u: Light) {
  const scene = new Scene();
  const target = new RenderTarget(1, 1, { samples: 4 });
  const bank = planting(random, u, "bank");
  scene.add(bank);
  const piers = [-1, 1].map((side) => {
    const pier = new Group();
    scene.add(pier);
    const ivy = planting(random, u, "ivy");
    pier.add(ivy);
    const depth = side > 0 ? 0 : -1.43;
    if (side < 0) {
      ivy.scale.set(0.56, 1.13, 0.46);
      ivy.position.y = -0.103;
    } else {
      // This nearer post sits on a stone plinth. Its return and its
      // reflection mark where the upright enters the shallow water.
      const stone = new MeshBasicNodeMaterial();
      const vein = fbm4(positionWorld.xy.mul(vec2(19, 14)));
      const algae = smoothstep(0.028, 0.14, positionWorld.y.add(vein.mul(0.155)).sub(0.089));
      const daylight = dot(normalWorld, vec3(-0.75, 0.59, 0.24)).max(0);
      stone.colorNode = mix(vec3(0.059, 0.092, 0.063), vec3(0.505, 0.48, 0.34), algae)
        .mul(daylight.mul(u.sun).add(0.315))
        .mul(vein.mul(2.7).sub(0.21).max(0));
      assembly(pier, (p) => {
        p.casting([0, 0.104, 0.12], [0.382, 0.208, 0.37], 0.008, stone);
        p.casting([0, 0.213, 0.12], [0.409, 0.033, 0.399], 0.005, stone);
      });
    }
    return { pier, depth, x: side * PIER_OFFSET * VALLEY_WIDTH - VALLEY_SHIFT };
  });
  return {
    scene,
    target,
    layout: (aspect: number, groundAt: (x: number, z: number) => Vector3, quality: number) => {
      const span = Math.min(1, aspect * 0.78);
      const left = Math.max(
        -1.383,
        (-aspect / 2 - u.foot.value.x + Math.min(0.284, aspect * 0.146)) / u.scale.value,
      );
      u.flowers.value = left;
      bank.scale.setScalar(span);
      bank.position.copy(groundAt(left, 5.05));
      for (const { pier, x, depth } of piers) {
        pier.visible = Math.abs(u.foot.value.x + x * u.scale.value) < aspect / 2 + 0.19;
        pier.position.copy(groundAt(x, depth));
      }
      const pixels = Math.ceil(151 + quality * 75);
      target.setSize(Math.ceil(aspect * pixels), pixels);
    },
    dispose: () => {
      disposeGraph(scene);
      target.dispose();
    },
  };
}

/** Sunlit, tufted seed cases, carried along the water in a crosswind. */
export function seeds(random: Rng, u: Light) {
  const positions: number[] = [],
    flights: number[] = [];
  for (let i = 0; i < 52; i++) {
    const x = random.range(-4.49, 2.54),
      y = random.range(0.065, 1.81),
      z = random.range(-1, 2.38);
    const phase = random.range(0, TAU);
    const size = random.range(0.006, 0.016);
    const tilt = random.range(-0.89, 0.85);
    for (const [dx, dy] of [
      [-1, 0],
      [0, -0.45],
      [1, 0],
      [1, 0],
      [0, 0.47],
      [-1, 0],
    ] as const) {
      positions.push(x + size * dx, y + (dy + dx * tilt) * size, z + dy * size * 0.28);
      flights.push(phase, z);
    }
  }
  const geo = new BufferGeometry();
  geo.setAttribute("position", new Float32BufferAttribute(positions, 3));
  geo.setAttribute("flight", new Float32BufferAttribute(flights, 2));
  const mat = new MeshBasicNodeMaterial({ side: DoubleSide, transparent: true, depthWrite: false });
  const path = attribute("flight", "vec2");
  const t = u.time.mul(path.y.mul(0.041).add(0.48)).add(path.x);
  const x = sin(t)
    .mul(0.41)
    .add(sin(t.mul(2.27)).mul(0.051));
  const y = sin(t.mul(1.37)).mul(0.091).add(u.wave.mul(0.071));
  mat.positionNode = positionLocal.add(vec3(x, y, sin(t).mul(0.089)).mul(u.wind));
  mat.colorNode = vec3(1.19, 0.924, 0.463).mul(u.sun.mul(0.43).add(0.74));
  const edge = screenUV.min(screenUV.oneMinus());
  const relative = screenUV.x.sub(0.5).mul(u.aspect).sub(u.foot.x).div(u.scale);
  const corridor = smoothstep(0.21, 0.36, relative.abs()).mul(
    smoothstep(0.84, 1.46, relative.add(0.39).abs()).oneMinus(),
  );
  mat.opacityNode = smoothstep(0.083, 0.32, edge.x.min(edge.y))
    .mul(corridor)
    .mul(sin(t.mul(2.29)).mul(0.23).add(0.376));
  return new Mesh(geo, mat);
}
