import {
  DoubleSide,
  ExtrudeGeometry,
  Shape,
  Vector3,
  Group,
  MeshBasicNodeMaterial,
  Mesh,
  PlaneGeometry,
  type Texture,
} from "three/webgpu";
import {
  dot,
  exp,
  float,
  fwidth,
  length,
  mix,
  normalView,
  normalWorld,
  positionLocal,
  positionViewDirection,
  positionWorld,
  smoothstep,
  texture,
  uv,
  vec2,
  vec3,
} from "three/tsl";
import type { TslNode } from "@kb/scene-gpu";
import { assembly, type Parts } from "../gpu/fabrication";
import { fbm4, gnoise } from "../gpu/noise";
import type { Light } from "./sun";

const HINGE = 0.445;
const KNOB = -0.357;
const HAND = 1.005;
export const LINTEL = 2.16;

function paint(color: TslNode<"vec3">) {
  const m = new MeshBasicNodeMaterial();
  m.colorNode = color;
  return m;
}

const jointShade = (d: TslNode<"float">, fall: number) => smoothstep(0, fall, d.abs());

function finishes(u: Light, meadow: Texture) {
  const p = positionLocal;
  const n = normalWorld;
  const sky = dot(n, vec3(-0.76, 0.635, 0.135)).clamp(0, 1);
  const rim = dot(normalView, positionViewDirection).abs().oneMinus().max(0).pow(3);
  const edge = uv().sub(0.5).abs();
  const border = smoothstep(0.426, 0.49, edge.x.max(edge.y));
  const sun = vec3(1.45, 0.915, 0.392).mul(u.sun);
  const fleck = fbm4(p.xy.mul(vec2(12, 8)).add(u.weather));
  const peel = fleck.mul(0.76).add(gnoise(p.xy.mul(7).add(fleck.mul(2))).mul(0.24));
  const pool = exp(positionWorld.y.max(0).mul(-11));
  const twilight = u.open.mul(u.spill);
  // Sunset strikes the two rebated jambs and bounces along the
  // underside of the cornice and the sash's moving return.
  const gap = positionWorld.x.abs().sub(0.431).abs();
  const reveal = exp(gap.mul(-67))
    .mul(positionWorld.z.mul(-2.5).clamp(-0.78, 0.4).add(1))
    .mul(smoothstep(1.82, 2.054, positionWorld.y).oneMinus());
  const foot = exp(positionWorld.y.abs().mul(-8.4));
  const edgeLight = exp(p.x.abs().sub(0.435).abs().mul(-49)).mul(
    smoothstep(0.069, 0.36, positionWorld.z),
  );
  const bounce = reveal.mul(0.66).add(foot.mul(0.598)).add(edgeLight.mul(0.35));
  const glow = twilight.mul(bounce).mul(n.x.abs().add(0.39));
  // The overhanging cornice and the projecting rails shelter the boards.
  const strip = jointShade(p.y.sub(1.204), 0.039)
    .mul(jointShade(p.y.sub(0.188), 0.026))
    .mul(jointShade(p.y.sub(1.916), 0.036))
    .mul(jointShade(p.y.sub(1.615), 0.031));
  const corners = smoothstep(0.404, 0.442, p.x.abs())
    .oneMinus()
    .add(smoothstep(0.442, 0.47, p.x.abs()));
  const side = jointShade(p.x.abs().sub(0.32), 0.033).mul(corners);
  const head = jointShade(p.y.sub(2.044), 0.071).mul(jointShade(p.y.sub(0.031), 0.072));
  const nailShadow = length(p.xy.sub(vec2(KNOB + 0.024, HAND - 0.036)).mul(vec2(0.92, 1)));
  const seams = smoothstep(0.018, 0.048, p.z.abs())
    .oneMinus()
    .mul(smoothstep(0.421, 0.447, p.x.abs()).oneMinus());
  const underCornice = smoothstep(0.009, 0.065, p.y.sub(2.063).abs()).mul(0.71).add(0.29);
  const noon = smoothstep(-0.36, 0.17, p.y.mul(0.29).sub(p.x).sub(0.198).add(fleck.mul(0.08)));
  const cap = smoothstep(2.125, 2.15, p.y);
  const ao = mix(
    float(1),
    smoothstep(0.058, 0.082, nailShadow)
      .mul(0.79)
      .add(0.21)
      .mul(strip.mul(0.664).add(0.336))
      .mul(side.mul(0.739).add(0.261))
      .mul(head.mul(0.78).add(0.22)),
    seams,
  );
  const penumbra = fbm4(positionWorld.xy.mul(vec2(2.7, 4)).add(vec2(u.breeze.mul(0.031), 0)));
  const dapple = smoothstep(0.454, 0.64, penumbra);
  function timber(axis: TslNode<"vec2">, tint: TslNode<"vec3">) {
    const warp = gnoise(axis.mul(vec2(12, 3))).sub(0.5);
    const grain = fbm4(axis.mul(vec2(81, 4)).add(warp.mul(2.9)));
    const streak = gnoise(axis.mul(vec2(28, 1.8)).add(warp.mul(0.31)));
    const blue = tint.mul(grain.mul(1.04).add(streak.mul(0.7)).add(0.19));
    const wood = mix(vec3(0.041, 0.014, 0.009), vec3(0.28, 0.15, 0.051), grain);
    // Pigment fails first at the edges, exposing a pale ground over dark cedar.
    const footprint = fwidth(p.xy).length();
    const detail = smoothstep(0.004, 0.018, footprint).oneMinus();
    const wear = peel
      .add(border.mul(detail.mul(0.052).add(0.046)))
      .add(pool.mul(0.119))
      .add(grain.mul(0.091));
    const aa = fwidth(wear).mul(0.62).clamp(0.018, 0.081);
    const worn = (limit: number) => smoothstep(float(limit).sub(aa), aa.add(limit), wear);
    const patina = mix(mix(blue, vec3(0.41, 0.358, 0.258), worn(0.694)), wood, worn(0.721));
    const diffuse = vec3(0.49, 0.566, 0.65)
      .add(vec3(0.26, 0.188, 0.145).mul(noon).mul(u.sun))
      .add(sun.mul(sky.pow(1.6)).mul(0.62))
      .mul(mix(vec3(0.83, 0.92, 1), vec3(1.59, 1.24, 1.03), dapple));
    const chip = smoothstep(0.61, 0.699, fleck).mul(border).mul(detail).mul(sky).mul(0.44);
    const body = patina
      .mul(diffuse)
      .add(sun.mul(chip))
      .add(vec3(0.294, 0.24, 0.121).mul(u.sun).mul(cap));
    return paint(
      body
        .mul(pool.mul(-0.68).add(1))
        .mul(ao)
        .mul(underCornice)
        .add(vec3(0.632, 0.23, 0.058).mul(glow))
        .add(sun.mul(rim).mul(sky).mul(0.29))
        .add(vec3(0.12, 0.038, 0.009).mul(pool).mul(u.hint)),
    );
  }
  const leaf = timber(p.xy, vec3(0.152, 0.359, 0.457));
  const rail = timber(p.yx, vec3(0.099, 0.281, 0.361));
  const frame = timber(p.xy, vec3(0.064, 0.128, 0.184));
  const dark = paint(vec3(0.012, 0.019, 0.029).add(vec3(0.32, 0.13, 0.03).mul(glow)));
  const light = dot(n, vec3(-0.49, 0.63, 0.6)).max(0);
  const band = n.y.add(n.x.mul(0.23)).add(peel.mul(0.28));
  const brass = paint(
    mix(vec3(0.047, 0.016, 0.005), vec3(1.1, 0.616, 0.139), smoothstep(0.22, 0.57, band))
      .mul(peel.mul(0.84).add(0.46))
      .add(vec3(0.47, 0.17, 0.034).mul(smoothstep(0.19, 0.52, band.negate())))
      .add(vec3(0.78, 0.61, 0.34).mul(rim))
      .add(vec3(2.8, 2.1, 1.16).mul(light.pow(31)).mul(u.sun.add(u.hint)))
      .add(vec3(0.24, 0.113, 0.024).mul(u.hint)),
  );
  const glass = glazing(u, meadow, strip, edge);
  return { leaf, rail, frame, dark, brass, glass };
}

function glazing(u: Light, meadow: Texture, strip: TslNode<"float">, edge: TslNode<"vec2">) {
  const p = positionLocal;
  const n = normalWorld;
  // Bright cumulus in old uneven glass, with a glancing stripe of sun.
  const haze = gnoise(p.xy.mul(15)).sub(0.5).mul(0.024);
  const reflected = vec2(p.x.mul(-0.234).add(0.414), p.y.sub(1.29).mul(0.83).add(0.396))
    .add(haze)
    .add(u.eye.mul(0.22))
    .add(vec2(n.x.mul(0.34), 0));
  const streak = p.x.mul(0.71).sub(p.y).add(1.8).add(u.eye.x);
  const bevel = smoothstep(0.466, 0.5, edge.x.max(edge.y));
  const glass = paint(
    texture(meadow, reflected.mul(vec2(0.67, 0.73)).add(vec2(0.109, 0.074)))
      .rgb.mul(vec3(0.57, 0.65, 0.79))
      .add(vec3(0.052, 0.047, 0.101))
      .add(vec3(0.27, 0.19, 0.14).mul(smoothstep(0, 0.045, streak.abs()).oneMinus()))
      .mul(strip.mul(0.41).add(0.59))
      .mul(bevel.mul(-0.59).add(1)),
  );
  glass.transparent = true;
  glass.depthWrite = false;
  glass.opacityNode = float(0.95).sub(u.open.mul(0.61));
  glass.side = DoubleSide;
  return glass;
}

type Paint = ReturnType<typeof finishes>;

function jamb(p: Parts, f: Paint) {
  for (const side of [-1, 1]) {
    p.casting([side * 0.502, 1.047, -0.028], [0.112, 2.094, 0.192], 0.007, f.frame);
    p.casting([side * 0.491, 1.048, 0.077], [0.084, 2.095, 0.028], 0.004, f.leaf);
    p.casting([side * 0.55, 1.047, 0.067], [0.02, 2.095, 0.053], 0.004, f.rail);
    p.casting([side * 0.437, 1.029, -0.092], [0.031, 2.058, 0.183], 0.004, f.frame);
    p.casting([side * 0.447, 1.029, -0.007], [0.01, 2.058, 0.02], 0.003, f.dark);
    p.casting([side * 0.501, 0.052, 0.01], [0.122, 0.104, 0.204], 0.005, f.frame);
    for (const y of [0.12, 0.79, 1.8, 2.115]) {
      p.oval([side * 0.504, y, 0.092], [0.008, 0.008, 0.004], f.brass);
    }
  }
  p.box([0, 2.066, 0], [1.103, 0.049, 0.18], f.dark);
  p.casting([0, 2.11, 0], [1.174, 0.071, 0.243], 0.007, f.rail);
  p.casting([0, 2.149, 0], [1.19, 0.022, 0.26], 0.005, f.leaf);
  p.casting([0, 0.004, 0], [0.917, 0.008, 0.19], 0.003, f.rail);
  for (const y of [0.19, 1.03, 1.81]) {
    p.drum([HINGE, y, 0.079], [0.014, 0.101, 0.014], f.brass);
    p.casting([0.459, y, 0.091], [0.026, 0.071, 0.009], 0.003, f.dark);
  }
}

function sash(p: Parts, f: Paint) {
  p.casting([0, 0.031, 0], [0.872, 0.043, 0.08], 0.004, f.frame);
  p.box([0, 0.67, -0.005], [0.866, 1.262, 0.035], f.dark);
  for (const side of [-1, 1]) {
    p.casting([side * 0.384, 1.04, 0], [0.105, 2.004, 0.079], 0.006, f.leaf);
    p.casting([side * 0.327, 0.694, 0], [0.019, 1.054, 0.074], 0.004, f.rail);
    p.casting([side * 0.329, 1.664, 0], [0.017, 0.63, 0.072], 0.004, f.rail);
    p.casting([side * 0.108, 1.66, 0], [0.023, 0.654, 0.065], 0.003, f.rail);
    for (const y of [0.118, 1.264, 1.996]) {
      p.oval([side * 0.387, y, 0.04], [0.01, 0.01, 0.005], f.dark);
    }
  }
  for (let i = -2; i <= 2; i++) {
    p.casting([i * 0.13, 0.698, 0], [0.123, 1.07, 0.056], 0.004, f.leaf);
  }
  p.casting([0, 0.108, 0], [0.67, 0.151, 0.08], 0.007, f.rail);
  p.casting([0, 1.272, 0], [0.674, 0.122, 0.08], 0.005, f.rail);
  p.casting([0, 1.987, 0], [0.675, 0.111, 0.08], 0.005, f.rail);
  p.casting([0, 1.636, 0], [0.67, 0.031, 0.068], 0.004, f.rail);
  for (const y of [0.181, 1.214, 1.332, 1.926]) {
    p.casting([0, y, 0], [0.648, 0.014, 0.086], 0.003, f.leaf);
  }
  for (const x of [-0.216, 0, 0.216]) {
    for (const y of [1.485, 1.782]) {
      p.box([x, y, 0], [0.214, 0.296, 0.004], f.glass);
    }
  }
}

function fittings(parent: Group, f: Paint, side: number) {
  const rosette = assembly(parent, (p) => {
    p.casting([0, -0.046, 0.002], [0.079, 0.18, 0.015], 0.007, f.dark);
    p.casting([0, -0.046, 0.006], [0.068, 0.174, 0.015], 0.006, f.brass);
    p.drum([0, 0, 0.013], [0.063, 0.019, 0.063], f.dark, [Math.PI / 2, 0, 0]);
    p.drum([0, 0, 0.025], [0.059, 0.018, 0.059], f.brass, [Math.PI / 2, 0, 0]);
    p.drum([0, 0, 0.036], [0.041, 0.017, 0.041], f.dark, [Math.PI / 2, 0, 0]);
    p.oval([0, -0.092, 0.014], [0.015, 0.016, 0.009], f.dark);
    p.box([0, -0.107, 0.014], [0.014, 0.037, 0.009], f.dark);
  });
  rosette.position.set(KNOB, HAND, side * 0.04);
  rosette.rotation.y = side > 0 ? 0 : Math.PI;
  const knob = assembly(rosette, (p) => {
    p.drum([0, 0, 0.054], [0.027, 0.047, 0.027], f.brass, [Math.PI / 2, 0, 0]);
    p.oval([0, 0, 0.096], [0.065, 0.062, 0.051], f.brass);
    p.oval([0, 0, 0.14], [0.036, 0.036, 0.013], f.brass);
    p.oval([0, 0, 0.151], [0.003, 0.022, 0.003], f.dark);
    p.oval([0, 0.027, 0.151], [0.011, 0.011, 0.004], f.brass);
  });
  return knob;
}

export function doorway(parent: Group, u: Light, meadow: Texture, portal: Texture) {
  const f = finishes(u, meadow);
  assembly(parent, (p) => jamb(p, f));
  const pivot = new Group();
  parent.add(pivot);
  pivot.position.set(HINGE, 0, 0.079);
  const leaf = assembly(pivot, (p) => sash(p, f));
  leaf.position.set(-HINGE, 0, -0.047);
  const handle = fittings(leaf, f, 1);
  const inside = fittings(leaf, f, -1);
  const charm = assembly(handle, (p) => {
    p.tube(
      [
        [0, 0, 0.062],
        [-0.009, -0.097, 0.072],
        [0, -0.127, 0.087],
      ],
      0.004,
      f.dark,
    );
    p.oval([0, -0.129, 0.087], [0.009, 0.012, 0.009], f.brass);
  });
  const star = new Shape();
  for (let i = 0; i < 10; i++) {
    const a = (i * Math.PI) / 5;
    const r = i % 2 === 0 ? 0.048 : 0.021;
    const x = r * Math.sin(a),
      y = r * Math.cos(a);
    if (i === 0) star.moveTo(x, y);
    else star.lineTo(x, y);
  }
  star.closePath();
  const pendant = new Mesh(
    new ExtrudeGeometry(star, {
      depth: 0.004,
      bevelThickness: 0.006,
      bevelSize: 0.004,
      bevelSegments: 2,
    }),
    f.brass,
  );
  pendant.position.set(0, -0.177, 0.089);
  charm.add(pendant);
  const through = uv()
    .sub(0.5)
    .mul(vec2(0.611, 0.91))
    .add(0.5)
    .add(u.eye.mul(vec2(-0.29, 0.25)));
  const sunset = texture(portal, through).rgb;
  const sky = sunset.add(sunset.pow(3).mul(u.spill).mul(0.33));
  const aperture = new Mesh(new PlaneGeometry(0.923, 2.069), paint(sky));
  aperture.position.set(0, 1.031, -0.189);
  parent.add(aperture);
  const at = new Vector3();
  function sole() {
    leaf.localToWorld(at.set(HINGE, 0, 0));
    u.hinge.value.set(at.x, at.z);
    leaf.localToWorld(at.set(-HINGE, 0, 0));
    u.toe.value.set(at.x, at.z);
  }
  return { pivot, handle, inside, charm, sole };
}
