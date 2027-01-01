/**
 * A sky's clouds, drawn once and lit at any hour. Every billow (`billows.ts`)
 * is a shaded disc with the depth of its ball, drawn into a strip that goes
 * round the sky: what each point of it faces, how far off it is, how much
 * cloud there is. From that a second strip keeps how high the cloud beside
 * each point stands toward the left, the right and above, and how deep in a
 * crease it lies, so a frame shades billow on billow for a light from
 * anywhere with no ray: three reads of a picture, whatever the hour.
 */
import {
  DoubleSide,
  Float32BufferAttribute,
  HalfFloatType,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  NodeMaterial,
  OrthographicCamera,
  RenderTarget,
  RepeatWrapping,
  Scene,
  type WebGPURenderer,
} from "three/webgpu";
import {
  Discard,
  Fn,
  attribute,
  dot,
  float,
  max,
  mix,
  outputStruct,
  positionGeometry,
  smoothstep,
  texture,
  uv,
  varying,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import { offscreenPass, type PictureSampler, type TslNode } from "@kb/scene-gpu";
import { fbm4, gnoise } from "../gpu/noise";
import type { Rng } from "../scene/rng";
import { cluster, heap, ordersSeen, ROUND, type Cloud } from "./billows";

type F = TslNode<"float">;
type V2 = TslNode<"vec2">;

/** How high the strip reaches over the horizon (the tangent of the rise). */
const TALL = 0.72;
/** A cloud's own half width, against the width it is given. */
const HALF = 0.47;
/** A strip: its lowest line (the tangent of its rise), and its height in texels on a screen of two pixels to the point. */
interface Strip {
  readonly from: number;
  readonly lines: number;
}
/** The sky's own: up from the horizon, as sharp as a head's frame at two pixels to the point. */
const SKY: Strip = { from: 0, lines: 656 };
/** As many across as make its texels square. */
const columnsOf = ({ lines }: Pick<Strip, "lines">) => Math.round((lines / TALL) * ROUND);

/** How much wider than its pixel the strip is read. */
const WIDE = 2.4;

/** Where a direction (radians right of ahead, tangent of its rise) lies in a strip whose lowest line is `from`: the horizon, unless it says. */
export const inStrip = (azimuth: F, rise: F, from = 0): V2 =>
  vec2(azimuth.div(ROUND).add(0.5), rise.sub(from).div(TALL));

/** The cluster every great billow carries: a square for each ball, drawn as the ball, and how many squares its first orders take. */
function discs(rng: Rng) {
  const orders = cluster(rng);
  const corners: number[] = [];
  const ball: number[] = [];
  const out: number[] = [];
  const index: number[] = [];
  for (const [i, { x, y, z, r, outX, outY, lent }] of orders.flat().entries()) {
    for (const [u, v] of [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ] as const) {
      corners.push(u, v, 0);
      ball.push(x, y, z, r);
      out.push(outX, outY, lent);
    }
    const at = i * 4;
    index.push(at, at + 1, at + 2, at, at + 2, at + 3);
  }
  const attributes = {
    position: new Float32BufferAttribute(corners, 3),
    ball: new Float32BufferAttribute(ball, 4),
    grown: new Float32BufferAttribute(out, 3),
  };
  return {
    attributes,
    /** The squares of the first `count` orders. */
    upTo: (count: number) => index.slice(0, orders.slice(0, count).flat().length * 6),
  };
}

/** The great billows that are drawn to one order. */
interface Batch {
  readonly place: number[];
  readonly way: number[];
  readonly foot: number[];
}

/**
 * Every great billow of `clouds` as an instance of the cluster, its cloud's
 * second copy across the strip's seam with it: a batch for each order they
 * are drawn to, by how large they are at `sharpness` texels to the radian. A
 * far bank is hundreds of thousands of balls that no texel would show.
 */
function billowsOf(
  clouds: readonly Cloud[],
  rng: Rng,
  sharpness: number,
): readonly InstancedBufferGeometry[] {
  const batches = new Map<number, Batch>();
  for (const [layer, cloud] of clouds.entries()) {
    const half = cloud.width * HALF;
    const side = cloud.mirrored ? -1 : 1;
    const shape = heap(cloud.kind, rng);
    const over = Math.abs(cloud.azimuth) + half * 1.4 > ROUND / 2;
    const copies = over ? [0, -Math.sign(cloud.azimuth) * ROUND] : [0];
    for (const { x, y, z, r } of shape) {
      const turn = rng.range(-0.5, 0.5);
      const orders = ordersSeen(r * half * sharpness);
      const batch = batches.get(orders) ?? { place: [], way: [], foot: [] };
      batches.set(orders, batch);
      for (const shift of copies) {
        batch.place.push(
          cloud.azimuth + shift + side * x * half,
          cloud.foot + y * half * 1.06,
          z,
          r,
        );
        batch.way.push(half, side * (1 + turn), cloud.near, (layer + 0.5) / clouds.length);
        batch.foot.push(cloud.foot);
      }
    }
  }
  const base = discs(rng);
  return [...batches].map(([orders, { place, way, foot }]) => {
    const geometry = new InstancedBufferGeometry();
    geometry.setIndex(base.upTo(orders));
    for (const [name, values] of Object.entries(base.attributes)) {
      geometry.setAttribute(name, values);
    }
    geometry.setAttribute("place", new InstancedBufferAttribute(new Float32Array(place), 4));
    geometry.setAttribute("way", new InstancedBufferAttribute(new Float32Array(way), 4));
    geometry.setAttribute("foot", new InstancedBufferAttribute(new Float32Array(foot), 1));
    geometry.instanceCount = foot.length;
    return geometry;
  });
}

/** Draws the balls: facing, haze and cover, and beside them how near each point is and how close to its cloud's foot. */
function billowMaterial(layers: number, from: number): NodeMaterial {
  const ball = attribute<"vec4">("ball", "vec4");
  const place = attribute<"vec4">("place", "vec4");
  const way = attribute<"vec4">("way", "vec4");
  const foot = attribute<"float">("foot", "float");
  const half = way.x;
  const side = way.y.sign();
  const turn = way.y.abs().sub(1);
  const turned = (v: V2): V2 =>
    vec2(
      v.x.mul(turn.cos()).sub(v.y.mul(turn.sin())),
      v.x.mul(turn.sin()).add(v.y.mul(turn.cos())),
    );
  const radius = ball.w.mul(place.w);
  const corner = positionGeometry.xy.mul(1.2);
  // The great billow's centre, its cluster turned and mirrored about it, then this ball's corner.
  const offset = turned(ball.xy).mul(place.w).add(corner.mul(radius));
  const centre = vec2(place.x, place.y);
  const at = centre.add(offset.mul(vec2(side, 1.06)).mul(half));
  const strip = inStrip(at.x, at.y, from);

  const p = varying(corner);
  const grown = attribute<"vec3">("grown", "vec3");
  const out = varying(vec3(turned(grown.xy), grown.z));
  const own = varying(vec4(place.z.add(ball.z.mul(place.w)), radius, way.z, way.w));
  const where = varying(vec4(at.x, at.y.sub(foot), half, side));
  const seed = varying(
    place.x.mul(91).add(place.y.mul(57)).add(ball.x.mul(33)).add(ball.y.mul(71)),
  );

  const material = new NodeMaterial();
  material.fog = false;
  // A mirrored cloud's discs turn their backs.
  material.side = DoubleSide;
  // A strip is read from its top, as every offscreen picture is.
  material.vertexNode = vec4(strip.x.mul(2).sub(1), strip.y.mul(-2).add(1), 0.5, 1);
  const shape = Fn(() => {
    const coarse = vec2(gnoise(p.mul(3).add(seed)), gnoise(p.mul(3).add(seed.add(20)))).sub(0.5);
    const fine = vec2(gnoise(p.mul(9).add(seed)), gnoise(p.mul(9).add(seed.add(9)))).sub(0.5);
    const q = p.add(coarse.mul(0.5)).add(fine.mul(0.2)).toVar();
    const reach = dot(q, q);
    // The foot of a cloud is flat, and frays.
    const fray = fbm4(where.xy.div(where.z).mul(vec2(7, 10)))
      .sub(0.5)
      .mul(0.22);
    const over = where.y.div(where.z).add(0.08).add(fray);
    Discard(reach.greaterThan(1).or(over.lessThan(0)));
    const rise = reach.oneMinus().max(0).sqrt();
    return vec4(q, own.x.add(rise.mul(own.y)), over);
  })().toVar();
  const near = shape.z;
  // Nearer clouds stand wholly in front; within one, its balls sort by depth.
  material.depthNode = own.w.oneMinus().sub(near.mul(0.42).div(layers)).clamp(0, 1);
  const facing = mix(shape.xy, out.xy, out.z);
  const low = smoothstep(0.5, 0.02, shape.w);
  // The air between: most before the farthest, and always at a cloud's foot.
  const haze = mix(0.62, 0.05, own.z).add(low.mul(own.z.mul(-0.35).add(1)).mul(0.42));
  const cover = smoothstep(0, 0.1, shape.w);
  material.fragmentNode = outputStruct(
    vec4(facing.x.mul(where.w), facing.y, haze, cover),
    vec4(near.mul(where.z), low, where.z, cover),
  );
  return material;
}

/** How far along a light's way the cloud beside a point is looked at (radians). */
const STEPS = [0.006, 0.014, 0.026, 0.044, 0.07, 0.11] as const;

/** What stands beside each point: the steepest rise toward the left, the right and above, and how deep in a crease it is. */
function shelter(near: PictureSampler): TslNode<"vec4"> {
  return Fn(() => {
    const at = uv().toVar();
    const here = near(at).toVar();
    const look = (way: readonly [number, number], far: number) =>
      near(at.add(vec2((way[0] * far) / ROUND, (way[1] * far) / TALL)));
    const steepest = (way: readonly [number, number]) => {
      let most: F = float(0);
      for (const far of STEPS) {
        const beside = look(way, far).toVar();
        const rise = beside.x.sub(here.x).div(far + 0.012);
        most = max(most, rise.mul(smoothstep(0.4, 0.8, beside.w)));
      }
      return most.toVar();
    };
    let around: F = float(0);
    let cover: F = float(0.05);
    for (let i = 0; i < 8; i++) {
      const angle = (i * Math.PI) / 4;
      const beside = look([Math.cos(angle), Math.sin(angle)], i % 2 === 0 ? 0.009 : 0.016).toVar();
      around = around.add(beside.x.mul(beside.w));
      cover = cover.add(beside.w);
    }
    const sunk = around.div(cover).sub(here.x).div(here.z.max(0.05)).mul(3).clamp(0, 1);
    return vec4(steepest([-1, 0]), steepest([1, 0]), steepest([0, 1]), sunk);
  })();
}

export interface Cloudscape {
  /** What a point of the sky faces (x right, y up), how much air lies before it, and how much cloud there is. */
  readonly face: PictureSampler;
  /** How steeply the cloud beside it rises to the left, to the right and above, and how deep in a crease it is. */
  readonly beside: PictureSampler;
  /** The face again, over a fist's width of sky: which side of its cloud a point is on, and how thick it is there. */
  readonly mass: PictureSampler;
  readonly dispose: () => void;
}

interface StripOptions {
  readonly strip?: Strip;
  /** How many pixels the screen has to the point, 1 to 2: a strip need be no sharper. */
  readonly ratio: number;
}

/** Draw `clouds` into their strips, once; the strips' lowest line is `from`, the horizon unless it says. */
export function cloudscape(
  renderer: WebGPURenderer,
  clouds: readonly Cloud[],
  rng: Rng,
  { strip: { from, lines: finest } = SKY, ratio }: StripOptions,
): Cloudscape {
  const lines = Math.round((finest * ratio) / 2);
  const columns = columnsOf({ lines });
  const target = new RenderTarget(columns, lines, {
    count: 2,
    type: HalfFloatType,
    wrapS: RepeatWrapping,
  });
  const [faces, nears] = target.textures;
  if (!faces || !nears) throw new Error("a cloudscape draws two pictures");
  faces.name = "facing";
  nears.name = "nearness";
  const geometries = billowsOf(clouds, rng, lines / TALL);
  const material = billowMaterial(clouds.length, from);
  const scene = new Scene();
  for (const geometry of geometries) {
    const mesh = new Mesh(geometry, material);
    mesh.frustumCulled = false;
    scene.add(mesh);
  }
  const eye = new OrthographicCamera();
  const drawn = texture(faces);
  const near = texture(nears);

  // A ball's edge is cut in its shader, which more samples would not smooth: the strips that are kept are, as they are read. The drawing itself is let go.
  const face = offscreenPass(renderer, () => drawn.sample(uv()).level(float(0)), {
    history: false,
    mipmapped: true,
    periodic: true,
  });
  face.setSize(columns, lines);
  const beside = offscreenPass(renderer, () => shelter((at) => near.sample(at).level(float(0))), {
    history: false,
    mipmapped: true,
    periodic: true,
  });
  beside.setSize(columns / 2, lines / 2);
  // Read a little wide, so an outline cut texel by texel comes back as a curve; the painter draws its edge again.
  const sharp: PictureSampler = (at) => face.picture(at, WIDE);
  const mass = offscreenPass(renderer, () => sharp(uv()), { history: false, periodic: true });
  // As coarse for any strip: it is the sweep of a whole cloud.
  mass.setSize(columnsOf(SKY) / 28, SKY.lines / 28);

  const before = renderer.getRenderTarget();
  renderer.setRenderTarget(target);
  renderer.render(scene, eye);
  renderer.setRenderTarget(before);
  face.render();
  beside.render();
  mass.render();
  target.dispose();
  for (const geometry of geometries) geometry.dispose();
  material.dispose();

  return {
    face: sharp,
    beside: beside.picture,
    mass: mass.picture,
    dispose: () => {
      face.dispose();
      beside.dispose();
      mass.dispose();
    },
  };
}

/** High ice cloud drawn out by the wind, and the light of the galaxy, both going round the sky as the clouds do. */
export function veils(renderer: WebGPURenderer, seed: number) {
  const pass = offscreenPass(
    renderer,
    () =>
      Fn(() => {
        const at = uv().toVar();
        const rise = at.y.mul(TALL).toVar();
        const ice = (azimuth: F) => {
          // On a level high over the eye, so it lies flatter and closer together toward the horizon.
          const level = vec2(azimuth.sin(), azimuth.cos()).div(rise.add(0.12)).toVar();
          const q = vec2(
            level.x.mul(0.7).add(level.y.mul(0.32)),
            level.y.mul(1.5).sub(level.x.mul(0.3)),
          ).add(seed);
          return fbm4(q.mul(vec2(0.55, 1.9)).add(fbm4(q.mul(0.9)).mul(1.2)));
        };
        const galaxy = (azimuth: F) =>
          fbm4(vec2(azimuth.mul(3).add(rise.mul(2)), rise.mul(6).sub(azimuth.mul(3))).add(seed));
        const azimuth = at.x.sub(0.5).mul(ROUND).toVar();
        // The last stretch of the way round turns into the first, so the strip has no seam.
        const closing = smoothstep(0.84, 1, at.x);
        const back = azimuth.sub(ROUND);
        const streaks = mix(ice(azimuth), ice(back), closing);
        const glow = mix(galaxy(azimuth), galaxy(back), closing);
        return vec4(
          smoothstep(0.47, 0.76, streaks).mul(smoothstep(0.03, 0.22, rise)),
          smoothstep(0.36, 0.72, glow),
          0,
          1,
        );
      })(),
    { history: false, mipmapped: true, periodic: true },
  );
  pass.setSize(columnsOf(SKY) / 2, SKY.lines / 2);
  pass.render();
  return pass;
}

/** A light as a cloud standing at `azimuth` and `rise` feels it: x right, y up, z toward the eye, behind it where it backs the cloud. */
export function lightOn(key: TslNode<"vec3">, azimuth: F, rise: F): TslNode<"vec3"> {
  const from = key.x.atan(key.z.negate()).sub(azimuth).toVar();
  const off = from
    .add(Math.PI)
    .mod(Math.PI * 2)
    .sub(Math.PI)
    .toVar();
  const height = key.y.div(key.xz.length()).toVar();
  const behind = off
    .mul(1.25)
    .pow(2)
    .negate()
    .exp()
    .mul(smoothstep(0.75, 0.25, height));
  return vec3(
    off.mul(1.2).div(off.mul(off).mul(0.3).add(1)),
    height.min(1.4).sub(rise.mul(0.6)).add(0.1),
    behind.mul(-1.25).add(0.45),
  ).normalize();
}
