/**
 * What stands in the light: the near world drawn as the sun sees it, or the
 * moon, a few times a second, for everything else to ask whether it is shaded.
 */
import {
  DepthTexture,
  FloatType,
  LessEqualCompare,
  LinearFilter,
  Matrix4,
  Mesh,
  MeshBasicNodeMaterial,
  OrthographicCamera,
  RenderTarget,
  Scene,
  Vector3,
  type BufferGeometry,
  type WebGPURenderer,
} from "three/webgpu";
import { Fn, float, smoothstep, texture, vec2, vec3, vec4 } from "three/tsl";
import type { F, Line, V3 } from "./air";

/** What the picture takes in: a ball about the near lands. */
const ABOUT = { x: 28, y: 4, z: -118, radius: 108 } as const;
/** Its side, in texels. */
const TEXELS = 2048;
/** How often it is drawn again, in seconds. */
const EVERY = 0.3;

/** Something that stands in the light: its shape, and where its points are if not where the shape has them. */
export interface Caster {
  readonly shape: BufferGeometry;
  readonly place?: V3;
}

export function shadeOf(renderer: WebGPURenderer, u: Line) {
  const target = new RenderTarget(TEXELS, TEXELS);
  const depth = new DepthTexture(TEXELS, TEXELS, FloatType);
  depth.compareFunction = LessEqualCompare;
  depth.minFilter = depth.magFilter = LinearFilter;
  target.depthTexture = depth;
  const scene = new Scene();
  const eye = new OrthographicCamera(
    -ABOUT.radius,
    ABOUT.radius,
    ABOUT.radius,
    -ABOUT.radius,
    1,
    ABOUT.radius * 4,
  );
  const middle = new Vector3(ABOUT.x, ABOUT.y, ABOUT.z);
  const darks = new Map<V3 | undefined, MeshBasicNodeMaterial>();
  /** What only stands in the light is drawn with: one for all whose points are placed alike. */
  const darkOf = (place: V3 | undefined): MeshBasicNodeMaterial => {
    const made = darks.get(place);
    if (made) return made;
    const material = new MeshBasicNodeMaterial();
    material.fog = false;
    material.colorWrite = false;
    if (place) material.positionNode = place;
    material.colorNode = vec4(1, 1, 1, 1);
    darks.set(place, material);
    return material;
  };
  const from = new Vector3();
  let since = Infinity;
  const toPicture = new Matrix4().set(0.5, 0, 0, 0.5, 0, -0.5, 0, 0.5, 0, 0, 1, 0, 0, 0, 0, 1);
  return {
    add: ({ shape, place }: Caster) => {
      const mesh = new Mesh(shape, darkOf(place));
      mesh.frustumCulled = false;
      scene.add(mesh);
    },
    /** Draw it again if it is time, for a light from `towards`: the seldomer the less `quality` there is to spend. */
    draw: (dt: number, towards: Vector3, quality: number) => {
      since += dt;
      // A picture that stands still needs it again only for another light.
      const stale = dt > 0 ? since >= EVERY / quality ** 2 : !from.equals(towards);
      if (!stale && since < Infinity) return;
      since = 0;
      from.copy(towards);
      eye.position.copy(middle).addScaledVector(towards, ABOUT.radius * 2);
      eye.lookAt(middle);
      eye.updateMatrixWorld();
      eye.updateProjectionMatrix();
      const before = renderer.getRenderTarget();
      renderer.setRenderTarget(target);
      renderer.render(scene, eye);
      renderer.setRenderTarget(before);
      u.toShade.value
        .copy(toPicture)
        .multiply(eye.projectionMatrix)
        .multiply(eye.matrixWorldInverse);
    },
    /** How much of the light comes to a point that faces `normal`, 0 to 1. */
    reaches: (at: V3, normal: V3): F =>
      Fn(() => {
        const spot = u.toShade.mul(vec4(at.add(normal.mul(0.14)), 1)).xyz.toVar();
        const near = (x: number, y: number): F =>
          texture(depth, spot.xy.add(vec2(x, y).div(TEXELS))).compare(spot.z.sub(0.0006)).r;
        const sum = near(-0.5, -0.5).add(near(0.5, -0.5)).add(near(-0.5, 0.5)).add(near(0.5, 0.5));
        // Past the edge of the picture nothing is known to stand in the light.
        const off = vec3(spot.xy.sub(0.5).abs(), 0).toVar();
        const within = smoothstep(0.5, 0.47, off.x).mul(smoothstep(0.5, 0.47, off.y));
        return float(1).sub(sum.mul(0.25).oneMinus().mul(within));
      })(),
    dispose: () => {
      for (const material of darks.values()) material.dispose();
      scene.clear();
      target.dispose();
      depth.dispose();
    },
  };
}
export type Shade = ReturnType<typeof shadeOf>;
