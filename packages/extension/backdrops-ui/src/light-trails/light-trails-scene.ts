/**
 * The Light trails backdrop: a long exposure of light sweeping across the
 * head from the upper left down to the right, running together into a
 * white-hot burn right of the title and parting again, blue on one side and
 * gold on the other (the trails: `paths.ts`, `trails.ts`; how they are drawn and
 * developed: `light-trails-shader.ts`). Each load winds the strands
 * differently and turns the hue a few degrees (`variation`).
 *
 * The pointer moves three things, each its own way and none together: it
 * plucks the rays one by one (`strings.ts`), throws the motes it passes
 * (`motes.ts`), and drags the air the veils hang in (`slipstream.ts`). A
 * write's light runs out through each at a pace of its own (`echo.ts`).
 *
 * It fades by its own shapes: each strand ends at a height of its own down
 * the frame, all but goes under the head's text, and runs on past the
 * frame's sides. In a panel or on a phone the burn rests high and right,
 * clear of the title.
 */
import {
  AddEquation,
  BufferAttribute,
  CustomBlending,
  DataTexture,
  DataUtils,
  DoubleSide,
  DynamicDrawUsage,
  FloatType,
  HalfFloatType,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  LinearFilter,
  LinearMipmapLinearFilter,
  Mesh,
  NoBlending,
  NodeMaterial,
  OneFactor,
  PlaneGeometry,
  RGFormat,
  RedFormat,
  RenderTarget,
  Scene,
  type BufferGeometry,
  type RenderTargetOptions,
} from "three/webgpu";
import { positionGeometry, texture, vec4 } from "three/tsl";
import type { SceneStage, TslNode } from "@kb/scene-gpu";
import type { Reactions } from "../scene/reactions";
import { hueTurn, variation } from "../scene/seed";
import {
  mountBackdrop,
  type BackdropLayout,
  type BackdropParts,
  type GpuBackdropInit,
  type GpuBackdropScene,
  type GpuLook,
  groundsOf,
} from "../gpu/gpu-scene.ts";
import { textScrim } from "../gpu/text-scrim";
import {
  air,
  develop,
  moteSprites,
  strandLines,
  trailUniforms,
  veilSheets,
  type TrailUniforms,
} from "./light-trails-shader";
import { TICKS, writeEcho } from "./echo";
import { NODES, layoutLanes } from "./lanes";
import { lightMotes } from "./motes";
import { paletteFor, trailColours } from "./palettes";
import { TRAILS, TRAIL_NAMES, type TrailName } from "./paths";
import { COLUMNS, LINES, slipstream } from "./slipstream";
import { rayStrings } from "./strings";
import {
  at,
  heatAt,
  layoutStrands,
  layoutVeils,
  openAt,
  samplePath,
  trailsLook,
  turnAt,
  type Fibre,
  type Mote,
  type Strand,
  type Veil,
} from "./trails";

/** How far the eye drifts by itself (hero units). */
const DRIFT = 0.012;
/** How much typing slows the light, and how much less the pointer does meanwhile. */
const CALM = 0.55;
const HUSH = 0.8;
/** How fast a write's light runs through the motes (hero units a second): after the rays', before the veils'. */
const MOTE_PACE = 1.3;
/** The veils' plate at full quality: texels to a CSS pixel. */
const SOFT = 1;

/** A picture light only adds up on, drawn from a scene of its own. */
function plate(
  { renderer, camera }: Pick<SceneStage, "renderer" | "camera">,
  filtering: Pick<RenderTargetOptions, "generateMipmaps" | "minFilter"> = {},
) {
  const target = new RenderTarget(1, 1, {
    depthBuffer: false,
    type: HalfFloatType,
    ...filtering,
  });
  const scene = new Scene();
  return {
    scene,
    picture: texture(target.texture),
    setSize: (width: number, height: number) =>
      target.setSize(Math.max(1, Math.round(width)), Math.max(1, Math.round(height))),
    render: () => {
      const before = renderer.getRenderTarget();
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
      renderer.setRenderTarget(before);
    },
    dispose: () => target.dispose(),
  };
}

/** A trail's strip: two vertices to a sample of its path, either side of it. */
function stripOf(name: TrailName) {
  const trail = TRAILS[name];
  const samples = samplePath(trail);
  const position = new Float32Array(samples.length * 6);
  const spine = new Float32Array(samples.length * 8);
  const form = new Float32Array(samples.length * 8);
  const index: number[] = [];
  samples.forEach(({ x, y, nx, ny, s }, i) => {
    const turned = turnAt(trail, x, s);
    const lit = at(trail.lit, x);
    for (const [k, side] of [-1, 1].entries()) {
      const v = i * 2 + k;
      position.set([side, s, lit], v * 3);
      spine.set([x, y, nx, ny], v * 4);
      form.set([openAt(trail, x), turned, heatAt(trail, x), at(trail.tone, x)], v * 4);
    }
    if (i > 0) index.push(i * 2 - 2, i * 2 - 1, i * 2, i * 2, i * 2 - 1, i * 2 + 1);
  });
  return {
    index,
    position: new BufferAttribute(position, 3),
    spine: new BufferAttribute(spine, 4),
    form: new BufferAttribute(form, 4),
  };
}
type Strip = ReturnType<typeof stripOf>;

/** What is drawn along a trail: four vec4s an instance, as the shaders read them. */
type Drawn = readonly [place: Quad, look: Quad, span: Quad, run: Quad];
type Quad = readonly [number, number, number, number];

const fibreDrawn = (f: Fibre, row: number): Drawn => [
  [f.rho, f.theta, f.spin, f.depth],
  [f.width, f.light, f.phase, f.fade],
  [f.from, f.to, row, TRAIL_NAMES.indexOf(f.trail)],
  [f.packets[0], f.packets[1], f.packets[2], f.tone],
];

const veilDrawn = (v: Veil, i: number): Drawn => [
  [v.edge, 0, 0, TRAILS[v.trail].depth],
  [v.width, v.light, (i * 0.377) % 1, v.fade],
  [v.from, v.to, 0, TRAIL_NAMES.indexOf(v.trail)],
  [v.side, v.brushed[0], v.brushed[1], v.tone],
];

const ATTRIBUTES = ["place", "look", "span", "run"] as const;

function additive(vertex: TslNode<"vec4">, fragment: TslNode<"vec4">): NodeMaterial {
  const material = new NodeMaterial();
  material.vertexNode = vertex;
  material.fragmentNode = fragment;
  // A veil falls off to either side of its trail, so a strip faces either way.
  material.side = DoubleSide;
  material.depthTest = false;
  material.depthWrite = false;
  material.transparent = true;
  material.blending = CustomBlending;
  material.blendEquation = AddEquation;
  material.blendSrc = OneFactor;
  material.blendDst = OneFactor;
  return material;
}

/** One draw a trail, an instance for each of what is drawn along it. What it gives back shows only those that rank under a count. */
function along(
  scene: Scene,
  strips: ReadonlyMap<TrailName, Strip>,
  material: NodeMaterial,
  drawn: readonly { readonly trail: TrailName; readonly values: Drawn; readonly rank: number }[],
): (rank: number) => void {
  const draws: { readonly geometry: InstancedBufferGeometry; readonly ranks: readonly number[] }[] =
    [];
  for (const [name, strip] of strips) {
    const own = drawn.filter(({ trail }) => trail === name);
    if (own.length === 0) continue;
    const geometry = new InstancedBufferGeometry();
    geometry.instanceCount = own.length;
    geometry.setIndex(strip.index);
    geometry.setAttribute("position", strip.position);
    geometry.setAttribute("spine", strip.spine);
    geometry.setAttribute("form", strip.form);
    ATTRIBUTES.forEach((attribute, k) => {
      const data = new Float32Array(own.flatMap(({ values }) => values[k] ?? []));
      geometry.setAttribute(attribute, new InstancedBufferAttribute(data, 4));
    });
    const mesh = new Mesh<BufferGeometry>(geometry, material);
    mesh.frustumCulled = false;
    scene.add(mesh);
    draws.push({ geometry, ranks: own.map(({ rank }) => rank) });
  }
  return (rank) => {
    for (const { geometry, ranks } of draws) {
      geometry.instanceCount = ranks.filter((own) => own < rank).length;
    }
  };
}

type Motes = ReturnType<typeof lightMotes>;

/** The motes, one quad each; what they are doing is read anew every frame. */
function strewn(scene: Scene, material: NodeMaterial, motes: readonly Mote[], state: Motes) {
  const geometry = new InstancedBufferGeometry();
  const quad = new PlaneGeometry(2, 2);
  geometry.setIndex(quad.getIndex());
  geometry.setAttribute("position", quad.getAttribute("position"));
  geometry.instanceCount = motes.length;
  const own = new Float32Array(
    motes.flatMap(({ width, drawn, phase }) => [width, drawn, phase, 0]),
  );
  geometry.setAttribute("body", new InstancedBufferAttribute(own, 4));
  const moving = [state.place, state.glow].map((data) =>
    new InstancedBufferAttribute(data, 4).setUsage(DynamicDrawUsage),
  );
  ["mote", "glow"].forEach((name, k) => {
    const attribute = moving[k];
    if (attribute) geometry.setAttribute(name, attribute);
  });
  const mesh = new Mesh<BufferGeometry>(geometry, material);
  mesh.frustumCulled = false;
  scene.add(mesh);
  return {
    show: (count: number) => {
      geometry.instanceCount = count;
    },
    update: () => {
      for (const attribute of moving) attribute.needsUpdate = true;
    },
  };
}

/** What moves, as the shaders read it. */
interface Moving {
  readonly rays: DataTexture;
  readonly echo: DataTexture;
  readonly motes: Motes;
}

/** The two plates with everything on them: the veils over the air they light, and the strands and motes. */
function exposure(
  stage: SceneStage,
  u: TrailUniforms,
  strands: readonly Strand[],
  sheets: readonly Veil[],
  moving: Moving,
) {
  const strips = new Map(TRAIL_NAMES.map((name) => [name, stripOf(name)] as const));
  const soft = plate(stage, { generateMipmaps: true, minFilter: LinearMipmapLinearFilter });
  const fine = plate(stage);

  const backing = new NodeMaterial();
  backing.vertexNode = vec4(positionGeometry.xy, 0, 1);
  backing.fragmentNode = air(u);
  backing.blending = NoBlending;
  backing.depthTest = false;
  backing.depthWrite = false;
  const back = new Mesh(new PlaneGeometry(2, 2), backing);
  back.frustumCulled = false;
  back.renderOrder = -1;
  soft.scene.add(back);
  const sheet = veilSheets(u, moving.echo);
  along(
    soft.scene,
    strips,
    additive(sheet.vertex, sheet.fragment),
    sheets.map((veil, i) => ({ trail: veil.trail, values: veilDrawn(veil, i), rank: 0 })),
  );

  const line = strandLines(u, moving.rays, moving.echo);
  const showRays = along(
    fine.scene,
    strips,
    additive(line.vertex, line.fragment),
    strands
      .flatMap(({ fibres }, rank) => fibres.map((fibre) => ({ fibre, rank })))
      .map(({ fibre, rank }, row) => ({
        trail: fibre.trail,
        values: fibreDrawn(fibre, row),
        rank,
      })),
  );
  const sprite = moteSprites(u);
  const motes = strewn(
    fine.scene,
    additive(sprite.vertex, sprite.fragment),
    strands.flatMap((strand) => strand.motes),
    moving.motes,
  );

  return {
    veils: (uv: TslNode<"vec2">, level: TslNode<"float">) => soft.picture.sample(uv).level(level),
    strands: (uv: TslNode<"vec2">) => fine.picture.sample(uv),
    /** Only the first `count` strands. */
    show: (count: number) => {
      showRays(count);
      motes.show(strands.slice(0, count).reduce((sum, strand) => sum + strand.motes.length, 0));
    },
    layout: ({ width, height, quality }: BackdropLayout) => {
      const ratio = stage.renderer.getPixelRatio();
      soft.setSize(width * SOFT * quality, height * SOFT * quality);
      u.veilLines.value = height * SOFT * quality;
      fine.setSize(width * ratio, height * ratio);
    },
    expose: () => {
      motes.update();
      soft.render();
      fine.render();
    },
    dispose: () => {
      for (const { scene, dispose } of [soft, fine]) {
        dispose();
        scene.traverse((object) => {
          if (!(object instanceof Mesh)) return;
          object.geometry.dispose();
          object.material.dispose();
        });
      }
    },
  };
}

/** The three that move and the write's light through them, with what the shaders read of each. */
function physics(strands: readonly Strand[]) {
  const lanes = layoutLanes();
  const rays = rayStrings(
    strands.flatMap(({ fibres }) => fibres),
    lanes,
  );
  const motes = lightMotes(
    strands.flatMap((strand) => strand.motes),
    lanes,
  );
  const veils = slipstream();
  const echo = writeEcho();
  const halves = new Uint16Array(veils.state.length);
  const textures = {
    rays: new DataTexture(rays.state, NODES, rays.rows, RGFormat, FloatType),
    air: new DataTexture(halves, COLUMNS, LINES, RGFormat, HalfFloatType),
    echo: new DataTexture(echo.state, TICKS, 1, RedFormat, FloatType),
  };
  textures.air.minFilter = LinearFilter;
  textures.air.magFilter = LinearFilter;
  for (const each of Object.values(textures)) each.needsUpdate = true;
  return { rays, motes, veils, echo, halves, textures };
}

function lightTrails(stage: SceneStage, init: GpuBackdropInit): BackdropParts {
  const vary = variation(init.seed);
  const u = trailUniforms();
  u.turn.value.set(...hueTurn(vary.range("hue", -0.07, 0.07)));
  const strands = layoutStrands(vary.stream("strands"));
  const { rays, motes, veils, echo, halves, textures } = physics(strands);
  const plates = exposure(stage, u, strands, layoutVeils(vary), { ...textures, motes });
  const scrim = textScrim();
  stage.scene.backgroundNode = develop(u, plates, textures.air, scrim, groundsOf(stage));

  let look = trailsLook(init.knobs);
  let width = 1;
  let height = 1;
  let hero = { x: 0, y: 0, scale: 1 };
  let near = 0;
  let time = vary.range("clock", 0, 200);

  return {
    panel: { x: 0.2, y: 0.2, scale: 0.72, presence: 0.95 },
    wide: { x: 0.34, y: 0.35, scale: 1, presence: 1 },
    layout: (layout: BackdropLayout) => {
      ({ width, height } = layout);
      hero = layout.anchor;
      u.hero.value.set(hero.x, hero.y, hero.scale);
      u.aspect.value = width / height;
      u.css.value = 1 / (height * hero.scale);
      u.device.value = u.css.value / stage.renderer.getPixelRatio();
      plates.layout(layout);
      scrim.layout(layout);
      return hero;
    },
    setLook: (next: GpuLook) => {
      look = trailsLook(next.knobs);
      plates.show(look.strands);
      u.fan.value = look.fan;
      u.knot.value = look.knot;
      u.veils.value = look.veils;
      u.depth.value = look.depth;
      u.flow.value = look.flow;
      u.dark.value = next.dark ? 1 : 0;
      const colours = trailColours(paletteFor(look.palette, vary), next.dark);
      colours.forEach((rgb, i) => u.colours[i]?.value.set(...rgb));
    },
    frame: (dt: number, { pointer, calm, impulse }: Reactions) => {
      time += dt * (1 - CALM * calm);
      u.time.value = time;
      u.eye.value.set(
        DRIFT * look.depth * (Math.sin(time * 0.11) + 0.5 * Math.sin(time * 0.067 + 1.9)),
        DRIFT * 0.6 * look.depth * Math.sin(time * 0.083 + 0.7),
      );
      echo.advance(dt, impulse);
      u.since.value = echo.since();
      textures.echo.needsUpdate = true;

      // Once it has left, where it was is no longer where it is.
      const here = pointer.near > 0.001 && pointer.near >= near;
      ({ near } = pointer);
      const over = { x: (pointer.x - width / 2) / height, y: 0.5 - pointer.y / height };
      const inFrame = here ? over : null;
      const onTrails = inFrame && {
        x: (over.x - hero.x) / hero.scale,
        y: (over.y - hero.y) / hero.scale,
      };
      const strength = Math.min(1, near * 3) * (1 - HUSH * calm);
      const { fan } = look;
      if (rays.advance(dt, { pointer: onTrails, strength: strength * look.pluck, time, fan }))
        textures.rays.needsUpdate = true;
      motes.advance(dt, {
        pointer: onTrails,
        strength: strength * look.scatter,
        time,
        fan,
        seen: (width / height / 2 + Math.abs(hero.x)) / hero.scale,
        passing: (x) => echo.at(x, MOTE_PACE),
      });
      if (veils.advance(dt, inFrame, strength * look.slipstream)) {
        veils.state.forEach((value, i) => {
          halves[i] = value === 0 ? 0 : DataUtils.toHalfFloat(value);
        });
        textures.air.needsUpdate = true;
      }
      plates.expose();
    },
    dispose: () => {
      plates.dispose();
      for (const each of Object.values(textures)) each.dispose();
    },
  };
}

export function mountLightTrails(
  host: HTMLElement,
  init: GpuBackdropInit,
): Promise<GpuBackdropScene> {
  return mountBackdrop(
    host,
    init,
    {
      bloom: { strength: 0, radius: 0 },
      lens: { aberration: 0, streak: 0, grain: 0.01 },
      // A painted scene: it fades into the page as a CSS mask would, by its own shapes; the frame's
      // feather is only the last guard, and none at the sides, which the trails run past.
      fadeSpace: "display",
      feather: { sides: 0, top: 0.03, bottom: 0.04 },
    },
    lightTrails,
  );
}
