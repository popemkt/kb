/**
 * The water everything stands in, and the mirror in it. The mirror is the
 * scene seen by an eye as far under the water as the real one is over it,
 * drawn small: what it sees of a ring or the train is what the surface shows,
 * at the hour it shows it. The surface then does what water does to a
 * picture: draws it out, breaks it where the wind touches, keeps some of its
 * light for its own depth, and throws the sun back in flakes.
 */
import {
  HalfFloatType,
  Mesh,
  MeshBasicNodeMaterial,
  NoBlending,
  PerspectiveCamera,
  PlaneGeometry,
  RenderTarget,
  Vector4,
  type Scene,
  type WebGPURenderer,
} from "three/webgpu";
import {
  Fn,
  Loop,
  cameraPosition,
  clamp,
  cos,
  exp,
  length,
  max,
  mix,
  positionWorld,
  pow,
  screenUV,
  smoothstep,
  texture,
  uniform,
  uniformArray,
  uv,
  vec2,
  vec3,
} from "three/tsl";
import { offscreenPass } from "@kb/scene-gpu";
import { gnoise } from "../gpu/noise";
import type { OpenSky } from "../open-sky/open-sky";
import { coated, spent } from "../open-sky/painter";
import { aired, ebb, hourAt, type F, type Later, type V2, type V3, type Show } from "./air";

/** How the frame looks at the world: what the mirror has to look at from below. */
export interface View {
  /** The tangent of half the frame's height, at its zoom. */
  readonly half: number;
  readonly width: number;
  readonly height: number;
  /** Where straight ahead is, in CSS pixels from the frame's left and top. */
  readonly ahead: { readonly x: number; readonly y: number };
  readonly eye: { readonly x: number; readonly y: number; readonly z: number };
}

/** How much higher than the water reaches down the mirror looks, for a ripple's reach. */
const OVER = 1.3;

/** The scene as the water sees it, and how to read it along a direction. */
export function waterMirror(renderer: WebGPURenderer, scene: Scene) {
  const eye = new PerspectiveCamera(50, 1, 0.3, 6000);
  const target = new RenderTarget(1, 1, { samples: 4, type: HalfFloatType });
  target.texture.name = "mirror";
  const drawn = texture(target.texture);
  // Smoothed, then read over as much of it as a ripple draws out.
  const kept = offscreenPass(renderer, () => drawn.sample(uv()), {
    history: false,
    mipmapped: true,
  });
  /** From a direction's tangents to the picture: scale and offset across, then down. */
  const fit = uniform(new Vector4(1, 0, 1, 0));
  let tall = 1;
  return {
    size: ({ width, height, ahead }: View, share: number) => {
      tall = Math.max(8, (height - ahead.y) * OVER);
      target.setSize(Math.round(width * share), Math.round(tall * share));
      kept.setSize(width * share, tall * share);
    },
    aim: ({ half, width, height, ahead, eye: from }: View) => {
      eye.fov = (Math.atan(half) * 360) / Math.PI;
      // The window on the picture from straight ahead up.
      eye.setViewOffset(width, height, width / 2 - ahead.x, height / 2 - tall, width, tall);
      eye.position.set(from.x, -from.y, from.z);
      eye.updateMatrixWorld();
      const perTangent = height / 2 / half;
      fit.value.set(perTangent / width, ahead.x / width, -perTangent / tall, 1);
    },
    /** Draw the mirror, without the sea itself and what is never seen in it. */
    render: (without: readonly Mesh[]) => {
      for (const mesh of without) mesh.visible = false;
      const before = renderer.getRenderTarget();
      renderer.setRenderTarget(target);
      renderer.render(scene, eye);
      renderer.setRenderTarget(before);
      for (const mesh of without) mesh.visible = true;
      kept.render();
    },
    /** What is mirrored along `way`, softened over `wide` of the frame's pixels. */
    toward: (way: V3, wide: number): V3 => {
      const flat = way.xy.div(max(way.z.negate(), 0.02)).toVar();
      return kept.picture(
        vec2(flat.x.mul(fit.x).add(fit.y), flat.y.mul(fit.z).add(fit.w)).clamp(0.001, 0.999),
        wide,
      ).rgb;
    },
    dispose: () => {
      target.dispose();
      kept.dispose();
    },
  };
}
export type WaterMirror = ReturnType<typeof waterMirror>;

/** How many rings of ripples run over the water at once. */
const DROPS = 6;

/** Where something touched the water: each makes its ring, and is gone. */
export function touches() {
  const drops = Array.from({ length: DROPS }, () => new Vector4(0, 0, 99, 0));
  let next = 0;
  return {
    /** x, z, how long ago, and how hard. */
    drop: uniformArray<"vec4">(drops, "vec4"),
    touch: (x: number, z: number, hard: number) => {
      drops[next]?.set(x, z, 0, hard);
      next = (next + 1) % DROPS;
    },
    advance: (dt: number) => {
      for (const drop of drops) drop.z += dt;
    },
    /** How far the last touch was from a place, and how long ago. */
    last: (x: number, z: number) => {
      const drop = drops[(next + DROPS - 1) % DROPS];
      return drop
        ? { far: Math.hypot(x - drop.x, z - drop.y), ago: drop.z }
        : { far: 1e3, ago: 1e3 };
    },
  };
}
export type Touches = ReturnType<typeof touches>;

const wavelet = (q: V2, seed: number) =>
  vec2(gnoise(q.add(seed)), gnoise(q.add(seed + 40))).sub(0.5);

/** How the surface leans at a place: two sets of wavelets, each gone where the frame cannot show it, and the rings of what touched it. */
function leaning(u: Later, { drop }: Touches, at: V2, far: F): V2 {
  const spans = far.mul(far).mul(u.pixel).div(2.75).toVar();
  const shows = (wave: number) => smoothstep(wave * 0.7, wave * 0.12, spans);
  const drift = vec2(u.time.mul(0.1), u.time.mul(0.17)).toVar();
  const long = wavelet(at.mul(vec2(0.34, 0.8)).add(drift), 0)
    .mul(0.05)
    .mul(shows(6).mul(0.8).add(0.2));
  const short = wavelet(at.mul(vec2(1.5, 3.1)).sub(drift.mul(2.3)), 17)
    .mul(0.036)
    .mul(shows(1.4));
  // The wind comes down in places; between them the water lies still.
  const wind = smoothstep(
    0.38,
    0.66,
    gnoise(at.mul(vec2(0.035, 0.06)).add(drift.mul(0.35))),
  ).toVar();
  const lean = long.add(short).mul(wind.mul(0.9).add(0.28)).toVar();
  Loop({ start: 0, end: DROPS, type: "int", condition: "<" }, ({ i }) => {
    const it = drop.element(i).toVar();
    const from = at.sub(it.xy).toVar();
    const out = length(from).toVar();
    const front = out.sub(it.z.mul(3.1)).toVar();
    lean.addAssign(
      from
        .div(out.add(0.01))
        .mul(cos(front.mul(3.4)))
        .mul(exp(front.mul(front).mul(-0.5)))
        .mul(exp(it.z.mul(-0.6)))
        .mul(it.w.mul(0.17)),
    );
  });
  return lean;
}

export function water(
  u: Later,
  sky: OpenSky,
  show: Show,
  mirror: WaterMirror,
  touched: Touches,
): Mesh {
  // Not blended: its alpha says how much of it is the page already, for who draws it in dots to read.
  const material = new MeshBasicNodeMaterial({ transparent: true, blending: NoBlending });
  material.fog = false;
  material.colorNode = Fn(() => {
    const at = vec3(positionWorld).toVar();
    const from = at.sub(cameraPosition).toVar();
    const far = length(from).toVar();
    const look = from.div(far).toVar();
    const hour = hourAt(u, at).toVar();
    const light = sky.light(hour);
    const lean = leaning(u, touched, at.xz, far).mul(u.ripples).toVar();
    const normal = vec3(lean.x, 1, lean.y).normalize().toVar();
    const back = look.reflect(normal).toVar();
    const way = vec3(back.x, max(back.y.abs(), 0.0004), back.z).toVar();

    // The picture in it, drawn out up and down by what is too fine to see.
    const fine = smoothstep(8, 90, far).mul(0.035).mul(u.ripples).toVar();
    const shown = mirror
      .toward(way, 1.4)
      .mul(0.5)
      .add(mirror.toward(vec3(way.x, way.y.add(fine.mul(0.5)), way.z), 2.4).mul(0.3))
      .add(mirror.toward(vec3(way.x, way.y.add(fine.mul(1.3)), way.z), 3.4).mul(0.2))
      .toVar();

    // Its own depth, seen where the eye looks down into it.
    const down = clamp(look.y.negate(), 0, 1).toVar();
    const depth = mix(light.zenith.mul(0.5), light.middle.mul(0.55), 0.3).mul(vec3(0.82, 1, 1.04));
    const mirrored = mix(0.52, 0.97, pow(down.oneMinus(), 5)).toVar();
    const colour = mix(depth, shown, mirrored).toVar();

    // The sun on it: a road of flakes, whole toward the horizon, scattered near the eye.
    const aside = way.xz.normalize().sub(light.towards.xz.normalize()).length().toVar();
    const flake = gnoise(at.xz.mul(vec2(0.9, 2.6)).add(vec2(0, u.time.mul(0.9)))).toVar();
    const nearer = smoothstep(260, 12, far);
    const road = exp(aside.mul(aside).mul(-38)).toVar();
    const flakes = smoothstep(
      0.02,
      0.06,
      flake
        .sub(mix(0.44, 0.63, nearer))
        .add(road.mul(0.12))
        .sub(0.06),
    );
    const sunny = flakes
      .mul(smoothstep(0.08, 0.5, road))
      .mul(smoothstep(0.62, 0.2, light.towards.y))
      .toVar();
    const gleam = mix(light.sunlight, vec3(1, 1, 1), light.night.mul(0.1).add(0.35)).mul(1.12);
    colour.assign(
      coated(colour, {
        ink: gleam,
        cover: spent(sunny.mul(light.night.mul(-0.5).add(0.95)), light.low),
      }),
    );

    // Toward the page it runs out in ripples; what stands in it does not.
    return show(aired(light, colour, look, far.mul(0.4)), ebb(u, screenUV, light.hand));
  })();
  const geometry = new PlaneGeometry(9000, 6000);
  geometry.rotateX(-Math.PI / 2);
  geometry.translate(0, 0, -2990);
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 1;
  return mesh;
}
