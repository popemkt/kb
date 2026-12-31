/**
 * The Astral schematic backdrop: four instruments as a drawing office projects them,
 * moving (DESIGN-UI.md → Page-head backdrops → Astral schematic). One scene, its
 * compositions data (`schematic.ts`): Movement, Orrery, Planisphere and
 * Armillary, one of them a load, drawn by the page (`GpuLook.variant`);
 * each is composed anew every load. The solids are real
 * (`schematic-geometry.ts`), seen through an orthographic camera and drawn as
 * line (`schematic-shader.ts`, `lines.ts`): light ink on a dark page, ink and
 * gilt on paper on a light one. Depth shows by motion, by what hides what,
 * and by the line, never by size or shading.
 *
 * - **Clockwork.** A train ticks in eased steps with a little recoil
 *   (`trainClock`), each wheel by its ratio; a balance swings a little off
 *   the tick; what turns freely turns slowly; and the eye drifts round the
 *   whole on two unrelated periods, so parts pass before one another.
 * - **The sky's rare events** (`ambient`): a shooting star, a constellation
 *   drawing itself and fading, a light passing along the lines.
 * - **The owner.** A write, a move to another page or something noticed on
 *   the page ticks every train a notch, runs what turns on a little ahead
 *   and brightens the star; an instrument drawn apart draws in a little, and
 *   the orrery's sheet is marked. A hand works what it touches
 *   (`handling.ts`), and a stack parts for the pointer (`stack.ts`). The
 *   lamp swings toward the pointer, and the eye leans to it.
 * - **Reduced motion** is one still, composed at random as every load is.
 */
import {
  DynamicDrawUsage,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Mesh,
  Object3D,
  PlaneGeometry,
  Quaternion,
  Vector3,
  type BufferGeometry,
  type MeshBasicNodeMaterial,
} from "three/webgpu";
import { disposeGraph, screenFill, type SceneStage } from "@kb/scene-gpu";
import { damp, lerp, smoothstep, TAU } from "../scene/math";
import type { Reactions } from "../scene/reactions";
import { seededRng } from "../scene/rng";
import { variation } from "../scene/seed";
import {
  mountBackdrop,
  type BackdropLayout,
  type BackdropParts,
  type GpuBackdropInit,
  type GpuBackdropScene,
  type GpuLook,
  type Grounds,
  groundsOf,
} from "../gpu/gpu-scene.ts";
import { textScrim } from "../gpu/text-scrim";
import {
  ambient,
  lifeOf,
  CONSTELLATION_POINTS,
  type Happening,
  type UnderWay,
} from "../astral-shared/ambient";
import { TICK_PERIOD, trainClock } from "../astral-shared/clockwork";
import {
  EYE,
  PROJECTION,
  driftWave,
  framePoint,
  ownerEvents,
  presses,
  slowFields,
  swingLamp,
  type LampArm,
  type Over,
  type Point,
} from "../astral-shared/stage";
import { astralTuning, sized, type AstralTuning } from "../astral-shared/tuning";
import { variantOf, type AstralVariant } from "../astral-shared/variants";
import {
  AMBIENT,
  CONTOUR,
  driveAngle,
  gleamAt,
  type AmbientKind,
  type Drive,
  type Going,
  type LineShape,
  type Mechanism,
  type Part,
  type PenShape,
  type Solid,
  type StarShape,
} from "./schematic.ts";
import { haloDepth, haloGeometry, inkGeometry, solidGeometry } from "./schematic-geometry.ts";
import type { Rgb } from "../astral-shared/tsl";
import {
  INKS,
  STAR_REACH,
  STAR_TONES,
  figureMaterial,
  haloMaterial,
  hiddenMaterial,
  solidMaterial,
  starMaterial,
} from "./schematic-shader.ts";
import { astralSky, pageTone, slowSky, type PageTone } from "./schematic-sky";
import { compose } from "./compositions";
import { ephemeris, type Ephemeris, type Trace } from "./ephemeris";
import { handling } from "./handling";
import { lineLayer, type LineLayer } from "./lines";
import { stackOf, type StackMotion } from "./stack";
import { KEY_REST, astralUniforms, type AstralUniforms } from "./uniforms";

/** The bloom on a dark page: a breath about the brightest ink, and never a wash. */
const BLOOM = 0.1;
/** How long the star's answer to the page takes to fade (s), and how much faster what turns freely runs with it. */
const FLARE_FADE = 0.8;
const RUN_AHEAD = 6;
/** How far the lamp swings toward the pointer, a frame height away. */
const LAMP_REACH = 0.5;
/** How quickly the eye leans to the pointer (1/s). */
const LEANS = 2.6;
/** How much further a star reaches with the pointer on it, and how near that is (frame heights). */
const GLINT = 0.16;
const GLINT_NEAR = 0.06;
/** A star under the horizon, against one over it; how wide the horizon's edge is, and what a star gives as it crosses (frame heights). */
const SET = 0.26;
const RISES = 0.008;
const RISING = 0.9;
/** How many segments a line's ring is drawn in. */
const RING = 96;
/** The most marks the page leaves on a sheet at a time. */
const MARKS = 24;

/** What a composition's parts are drawn with. */
interface Inks {
  readonly u: AstralUniforms;
  readonly tone: PageTone;
  readonly grounds: Grounds;
  readonly scrim: ReturnType<typeof textScrim>;
}

interface Driven {
  readonly object: Object3D;
  readonly drive: Drive | undefined;
  readonly rest: number;
  /** Its own bearing's turn, when the hand turns it by itself. */
  readonly turned: { readonly angle: number } | null;
}
interface Placed<S> {
  readonly object: Object3D;
  readonly shape: S;
  readonly sky: boolean;
}
interface Star extends Placed<StarShape> {
  readonly phases: readonly [number, number];
  readonly rates: readonly [number, number];
}
interface Stacked {
  readonly object: Object3D;
  readonly open: number;
  readonly closed: { readonly z: number; readonly length?: number };
  /** A rod's length drawn apart; 0, not a rod. */
  readonly length: number;
}
interface Pen extends Placed<PenShape> {
  /** How far it is carried round, a radian of the shaft. */
  readonly ratio: number;
}

/** A composition built: its root (the world's frame), the hero placed in it, and what moves. */
interface Built {
  readonly mechanism: Mechanism;
  readonly root: Group;
  /** Placed at the hero's anchor and scaled to it. */
  readonly hero: Group;
  readonly instrument: Group;
  readonly driven: readonly Driven[];
  readonly stacked: readonly Stacked[];
  readonly stack: StackMotion | null;
  readonly hand: ReturnType<typeof handling>;
  readonly lines: readonly Placed<LineShape>[];
  readonly layer: LineLayer;
  readonly pens: readonly Pen[];
  readonly sheet: Ephemeris | null;
  /** Where the sheet's drive stood when each of the page's marks was left on it (radians). */
  readonly marks: number[];
  readonly bodies: readonly Object3D[];
  readonly stars: StarLayer;
  readonly dispose: () => void;
}

/** The stars as one instanced mesh: one quad each, facing the eye, `life` written each frame. */
interface StarLayer {
  readonly stars: readonly Star[];
  readonly mesh: InstancedMesh;
  readonly life: InstancedBufferAttribute;
  readonly dispose: () => void;
}

function starLayer(stars: readonly Star[], { u, grounds }: Inks): StarLayer {
  const count = Math.max(1, stars.length);
  const shape = new InstancedBufferAttribute(new Float32Array(count * 4), 4);
  const life = new InstancedBufferAttribute(new Float32Array(count * 4), 4);
  life.setUsage(DynamicDrawUsage);
  stars.forEach(({ shape: { tone, across, angle, hub } }, i) => {
    shape.setXYZW(i, STAR_TONES.indexOf(tone), across, angle, hub === true ? 1 : 0);
    life.setXYZW(i, 1, 1, 0, 0);
  });
  const quad = new PlaneGeometry(1, 1);
  const material = starMaterial(u, grounds, shape, life);
  const mesh = new InstancedMesh(quad, material, count);
  mesh.count = stars.length;
  mesh.frustumCulled = false;
  mesh.instanceMatrix.setUsage(DynamicDrawUsage);
  mesh.renderOrder = 2;
  return {
    stars,
    mesh,
    life,
    dispose: () => {
      quad.dispose();
      material.dispose();
      mesh.dispose();
    },
  };
}

/** A solid as drawn: itself, the halo behind it, and its hidden lines if it has them. Materials are shared by what they draw. */
function solidDrawer({ u, tone, grounds }: Inks, farDashed: boolean) {
  const geometries: BufferGeometry[] = [];
  const materials = new Map<string, MeshBasicNodeMaterial>();
  const shared = (key: string, make: () => MeshBasicNodeMaterial) => {
    const made = materials.get(key) ?? make();
    materials.set(key, made);
    return made;
  };
  const mesh = (geometry: BufferGeometry, material: MeshBasicNodeMaterial) => {
    geometries.push(geometry);
    return new Mesh(geometry, material);
  };
  return {
    solid: (shape: Solid, hidden: boolean): Object3D[] => {
      const key = JSON.stringify(shape);
      const geometry = solidGeometry(shape);
      const back = haloDepth(shape);
      const out: Object3D[] = [
        mesh(
          geometry,
          shared(key, () => solidMaterial(u, tone, grounds, { shape, farDashed })),
        ),
        mesh(
          haloGeometry(shape),
          shared(`halo ${back}`, () => haloMaterial(u, tone, grounds, back)),
        ),
      ];
      if (hidden && shape.kind === "wheel") {
        out.push(
          new Mesh(
            geometry,
            shared(`hidden ${key}`, () => hiddenMaterial(u, grounds, shape)),
          ),
        );
      }
      return out;
    },
    ink: (shape: Extract<Part["shape"], { kind: "ink" }>): Object3D =>
      mesh(
        inkGeometry(shape),
        shared(`ink ${shape.metal}`, () => figureMaterial(u, grounds, shape.metal)),
      ),
    dispose: () => {
      for (const geometry of geometries) geometry.dispose();
      for (const material of materials.values()) material.dispose();
    },
  };
}

/** How many segments a line is drawn in. */
const segmentsOf = ({ run }: LineShape) => (run.kind === "ring" ? RING : 1);

/** The parts of `mechanism` stood in `instrument`, its solids drawn by `drawer`: what moves of them, and what is drawn over them. */
function placeParts(
  mechanism: Mechanism,
  instrument: Group,
  drawer: ReturnType<typeof solidDrawer>,
  seed: number,
) {
  const hand = handling();
  const driven: Driven[] = [];
  const stacked: Stacked[] = [];
  const lines: Placed<LineShape>[] = [];
  const pens: Pen[] = [];
  const stars: Star[] = [];
  const bodies: Object3D[] = [];
  const rng = seededRng(seed ^ 0x5a17);

  /** What carries a part: the bearing a hand on it moves, and what turns it. */
  interface Carried {
    readonly held: ReturnType<typeof hand.hold> | null;
    readonly drive: Drive | undefined;
  }
  /** What a part is drawn as, in its own frame. */
  const draw = (part: Part, object: Object3D, carried: Carried) => {
    const { shape, sky = false } = part;
    switch (shape.kind) {
      case "wheel":
      case "hoop":
      case "arm":
      case "rod":
        object.add(...drawer.solid(shape, part.hidden === true));
        break;
      case "body": {
        // A globe is a disc however it is carried: it faces the eye.
        const disc = new Object3D();
        disc.add(...drawer.solid(shape, false));
        object.add(disc);
        bodies.push(disc);
        break;
      }
      case "ink":
        object.add(drawer.ink(shape));
        break;
      case "line":
        lines.push({ object, shape, sky });
        break;
      case "pen":
        pens.push({
          object,
          shape,
          sky,
          ratio: carried.drive?.kind === "turn" ? carried.drive.ratio : 0,
        });
        break;
      case "star":
        stars.push({
          object,
          shape,
          sky,
          phases: [rng.range(0, TAU), rng.range(0, TAU)],
          rates: [rng.range(0.25, 0.6), rng.range(0.07, 0.18)],
        });
        break;
      case "group":
        break;
      default:
        shape satisfies never;
    }
  };
  const place = (part: Part, parent: Object3D, above: Carried) => {
    // Posed XYZ: it turns about its own axis first, then takes its tilt.
    const object = new Object3D();
    object.position.set(...part.at);
    const [tx, ty, tz] = part.tilt ?? [0, 0, 0];
    const rest = tz + (part.spin ?? 0);
    object.rotation.set(tx, ty, rest);
    parent.add(object);
    const own = part.bearing ? hand.hold(part.bearing, object.matrixWorld) : null;
    const carried = { held: own ?? above.held, drive: part.drive ?? above.drive };
    if (part.grip && carried.held) hand.grasp(part.grip, object.matrixWorld, carried.held);
    // A geared part is turned by the shaft, through its drive; any other by its own bearing.
    const geared = part.bearing?.kind === "coast" && part.bearing.ratio !== undefined;
    const turned = geared ? null : (own?.turning ?? null);
    if (part.drive || turned) driven.push({ object, drive: part.drive, rest, turned });
    if (part.closed) {
      const length = part.shape.kind === "rod" ? part.shape.length : 0;
      stacked.push({ object, open: part.at[2], closed: part.closed, length });
    }
    draw(part, object, carried);
    for (const child of part.children ?? []) place(child, object, carried);
  };
  for (const part of mechanism.parts) place(part, instrument, { held: null, drive: undefined });
  return { hand, driven, stacked, lines, pens, stars, bodies };
}

function buildMechanism(mechanism: Mechanism, inks: Inks, seed: number): Built {
  const root = new Group();
  const hero = new Group();
  const instrument = new Group();
  root.add(hero);
  hero.add(instrument);
  const drawer = solidDrawer(inks, mechanism.farDashed === true);
  const placed = placeParts(mechanism, instrument, drawer, seed);
  const layer = lineLayer(
    inks.u,
    inks.grounds,
    inks.scrim,
    placed.lines.reduce((sum, { shape }) => sum + segmentsOf(shape), MARKS),
  );
  const field = starLayer(placed.stars, inks);
  const sheet = mechanism.ephemeris
    ? ephemeris(
        inks.u,
        inks.grounds,
        inks.scrim,
        mechanism.ephemeris,
        placed.pens.map(({ shape }) => shape),
      )
    : null;
  root.add(layer.mesh, field.mesh);
  if (sheet) root.add(sheet.mesh);

  return {
    ...placed,
    mechanism,
    root,
    hero,
    instrument,
    stack: mechanism.stack ? stackOf(mechanism.stack) : null,
    layer,
    sheet,
    marks: [],
    stars: field,
    dispose: () => {
      drawer.dispose();
      layer.dispose();
      field.dispose();
      sheet?.dispose();
      root.removeFromParent();
    },
  };
}

/** Where the hero stands: frame units, its composition's scale, and how much of what stands beside it there is room for (0–1). */
interface Anchor {
  readonly x: number;
  readonly y: number;
  readonly scale: number;
  readonly room: number;
}

/** The hero where `anchor` puts it, and what the shaders read of it. */
function placeHero({ mechanism, hero }: Built, u: AstralUniforms, anchor: Anchor) {
  const unit = mechanism.unit * anchor.scale;
  const { pool, recede } = mechanism;
  hero.position.set(anchor.x, anchor.y, 0);
  hero.scale.setScalar(unit);
  u.hero.value.set(anchor.x, anchor.y, anchor.scale, unit);
  u.pool.value.set(
    anchor.x + pool.at[0] * anchor.scale,
    anchor.y + pool.at[1] * anchor.scale,
    pool.across * anchor.scale,
    pool.up,
  );
  u.recede.value.set(recede.from, recede.over, recede.by);
}

/** The page a frame is drawn on, as the shaders measure it: a pixel, a contour's width, and how much detail a frame can afford. */
function measurePage(
  u: AstralUniforms,
  layout: BackdropLayout,
  ratio: number,
  tuning: AstralTuning,
) {
  u.detail.value = layout.quality;
  u.ratio.value = ratio;
  u.px.value = 1 / (layout.height * ratio);
  u.line.value = tuning.line * ratio;
  u.stars.value = tuning.stars;
}

/** How the eye stands to the instrument beside its drift: leaning to the pointer, eased (each -1–1). */
interface Gaze {
  x: number;
  y: number;
}

/** Lean the eye to the pointer, or back from it. */
function leanTo(gaze: Gaze, over: Over, anchor: Anchor, dt: number) {
  const lean = (offset: number) => Math.max(-1, Math.min(1, offset * 1.4)) * over.near;
  gaze.x = damp(gaze.x, lean(over.x - anchor.x), LEANS, dt);
  gaze.y = damp(gaze.y, lean(over.y - anchor.y), LEANS, dt);
}

/** The instrument as it goes: the eye's drift and lean, every drive at its angle, every layer in its place. */
function poseInstrument(
  { mechanism, instrument, driven, stacked, stack, root, bodies }: Built,
  going: Going,
  phases: readonly [number, number],
  gaze: Gaze,
) {
  const { lean, drift } = mechanism;
  // The eye drifts round the instrument on two unrelated periods.
  instrument.rotation.set(
    lean[0] + drift.pitch * driftWave(going.time, drift.period, phases[0]) - drift.follow * gaze.y,
    lean[1] +
      drift.yaw * driftWave(going.time, drift.period * 1.31, phases[1]) +
      drift.follow * gaze.x,
    lean[2],
  );
  for (const { object, drive, rest, turned } of driven) {
    object.rotation.z = rest + (drive ? driveAngle(drive, going) : 0) + (turned?.angle ?? 0);
  }
  if (stack) {
    for (const { object, open, closed, length } of stacked) {
      object.position.z = stack.place(open, closed.z);
      if (length > 0) {
        const head = stack.place(open + length, closed.z + (closed.length ?? length));
        object.scale.z = (head - object.position.z) / length;
      }
    }
  }
  root.updateMatrixWorld(true);
  for (const body of bodies) {
    body.parent?.getWorldQuaternion(body.quaternion).invert();
    body.updateMatrixWorld(true);
  }
}

const reachArm: LampArm = { rest: KEY_REST, reach: LAMP_REACH };

/** Where on the arbor the pointer stands, and how near it is to it. */
function lookAlong({ instrument, mechanism }: Built, over: Over, unit: number) {
  const { elements: m } = instrument.matrixWorld;
  const [ax, ay] = [m[8], m[9]];
  const [x, y] = [over.x - m[12], over.y - m[13]];
  const z = (x * ax + y * ay) / Math.max(1e-9, ax * ax + ay * ay);
  const aside = Math.hypot(x - z * ax, y - z * ay) / unit;
  const reach = mechanism.stack === undefined ? 0 : over.near * (1 - smoothstep(0.9, 1.25, aside));
  return { z, near: reach };
}

const at = new Vector3();
const to = new Vector3();
const middle = new Vector3();
const rider = new Vector3();
const opens = new Vector3();
const closes = new Vector3();

/** How far along from `start` to `end` (0–1) a line comes clear of the circle `r` about what rides it, on the page: 0, it starts clear. */
function clearOf(start: Vector3, end: Vector3, r: number): number {
  const [x, y] = [start.x - rider.x, start.y - rider.y];
  const inside = r * r - x * x - y * y;
  if (inside <= 0) return 0;
  const [dx, dy] = [end.x - start.x, end.y - start.y];
  const long = Math.max(1e-12, dx * dx + dy * dy);
  const toward = x * dx + y * dy;
  return Math.min(1, (Math.sqrt(toward * toward + long * inside) - toward) / long);
}

/** How far over the horizon a place on the rete is (0 set, 1 risen), and how nearly on it. */
function horizonOf({ mechanism: { horizon }, instrument }: Built, unit: number) {
  if (horizon === undefined) return () => ({ up: 1, crossing: 0 });
  const centre = new Vector3(horizon.at[0], horizon.at[1], 0).applyMatrix4(instrument.matrixWorld);
  return (place: Vector3) => {
    const past = horizon.radius * unit - Math.hypot(place.x - centre.x, place.y - centre.y);
    return {
      up: smoothstep(-RISES, RISES, past),
      crossing: Math.exp(-((past / (RISES * 1.6)) ** 2)),
    };
  };
}

/** Every bare line where its parts carry it, and the page's marks on the sheet. */
function poseLines(built: Built, anchor: Anchor, going: Going, dark: boolean) {
  const { lines, layer, mechanism, marks } = built;
  const unit = mechanism.unit * anchor.scale;
  const risen = horizonOf(built, unit);
  const inkOf = (metal: LineShape["metal"]): Rgb => (dark ? INKS[metal].line : INKS[metal].ink);
  const beside = lerp(mechanism.beside ?? 0, 1, anchor.room);
  layer.begin();
  for (const { object, shape, sky } of lines) {
    const { run, weight, style, alpha } = shape;
    const rgb = inkOf(shape.metal);
    at.setFromMatrixPosition(object.matrixWorld);
    switch (run.kind) {
      case "to": {
        to.set(...run.to).applyMatrix4(object.matrixWorld);
        const { up } = sky ? risen(middle.copy(at).lerp(to, 0.5)) : { up: 1 };
        // Under the horizon a figure's lines are hidden ones.
        const drawn = up < 0.5 && style === "solid" ? "dash" : style;
        layer.draw({ from: at, to, weight, style: drawn, rgb, alpha: alpha * lerp(SET, 1, up) });
        break;
      }
      case "ring": {
        const clear = (run.clear ?? 0) * unit;
        rider.set(run.radius, 0, 0).applyMatrix4(object.matrixWorld);
        let along = 0;
        at.set(run.radius, 0, 0).applyMatrix4(object.matrixWorld);
        for (let i = 1; i <= RING; i++) {
          const t = (i / RING) * TAU;
          to.set(run.radius * Math.cos(t), run.radius * Math.sin(t), 0).applyMatrix4(
            object.matrixWorld,
          );
          const [from, end] = [clearOf(at, to, clear), clearOf(to, at, clear)];
          if (from < 1 - end) {
            opens.lerpVectors(at, to, from);
            closes.lerpVectors(to, at, end);
            layer.draw({ from: opens, to: closes, weight, style, rgb, alpha, along });
          }
          along += Math.hypot(to.x - at.x, to.y - at.y);
          at.copy(to);
        }
        break;
      }
      case "across":
        to.set(anchor.x + run.station * unit, at.y, at.z);
        layer.draw({ from: at, to, weight, style, rgb, alpha: alpha * beside });
        break;
      case "edge": {
        // The other view: how high the part reaches, seen from the side.
        const x = anchor.x + run.station * unit;
        const other =
          run.to === undefined ? at.y : to.set(...run.to).applyMatrix4(object.matrixWorld).y;
        const reach = run.radius * unit;
        const foot = Math.min(at.y, other) - reach;
        to.set(x, Math.max(at.y, other) + reach, at.z);
        at.set(x, foot, at.z);
        layer.draw({ from: at, to, weight, style, rgb, alpha: alpha * beside });
        break;
      }
      default:
        run satisfies never;
    }
  }
  const { ephemeris: paper } = mechanism;
  if (paper) {
    const now = driveAngle(paper.drive, going);
    for (const mark of marks) {
      // Turned back past where it was made, a mark is not made yet.
      const run = (now - mark) * paper.roller;
      const gone = run / paper.length;
      if (gone < 0 || gone > 1) continue;
      const x = anchor.x + (paper.station - run) * unit;
      const tall = 0.035 * unit * Math.min(1, run * 20);
      layer.draw({
        from: at.set(x, anchor.y - tall, 0),
        to: to.set(x, anchor.y + tall, 0),
        weight: 1.2,
        style: "solid",
        rgb: inkOf("gilt"),
        alpha: beside * (1 - gone) ** 1.6,
      });
    }
  }
  layer.end();
}

/** The page left its mark: on the sheet, where the pens stand now. */
function markSheet({ mechanism, marks }: Built, going: Going) {
  if (!mechanism.ephemeris) return;
  marks.unshift(driveAngle(mechanism.ephemeris.drive, going));
  marks.splice(MARKS);
}

/** What each pen writes: its height now, and a quarter of its turn ago, in the sheet's own units. */
function traces({ pens, instrument }: Built): Trace[] {
  const { elements: m } = instrument.matrixWorld;
  const size = Math.hypot(m[0], m[1], m[2]) || 1;
  return pens.map(({ object, ratio }) => {
    const { x, y } = instrument.worldToLocal(at.setFromMatrixPosition(object.matrixWorld));
    return { now: (m[1] * x + m[5] * y) / size, quarter: (m[1] * y - m[5] * x) / size, ratio };
  });
}

/** The sheet beside the instrument, written up to now, where there is room for it. */
function poseSheet(built: Built, u: AstralUniforms, anchor: Anchor) {
  const { sheet, mechanism } = built;
  if (!sheet) return;
  const unit = mechanism.unit * anchor.scale;
  sheet.pose({ ...anchor, unit, px: u.px.value }, traces(built), u.line.value);
  sheet.show(lerp(mechanism.beside ?? 0, 1, anchor.room));
}

const scale = new Vector3();
const matrix = new Matrix4();
const facing = new Quaternion();

/** The stars where their parts carry them, facing the eye, breathing; the hub's place is the light bodies turn to. */
function poseStars(built: Built, u: AstralUniforms, over: Over, unit: number, time: number) {
  const { mesh, life, stars } = built.stars;
  const risen = horizonOf(built, unit);
  stars.forEach(({ object, shape, sky, rates, phases }, i) => {
    at.setFromMatrixPosition(object.matrixWorld);
    const hub = shape.hub === true;
    if (hub) u.sun.value.copy(at);
    const away = Math.hypot(at.x - over.x, at.y - over.y) / GLINT_NEAR;
    const glint = over.near * Math.exp(-away * away);
    const breath =
      0.9 +
      0.07 * Math.sin(time * rates[0] + phases[0]) +
      0.03 * Math.sin(time * rates[1] + phases[1]);
    const { up, crossing } = sky ? risen(at) : { up: 1, crossing: 0 };
    const flare = hub ? u.flare.value : 0;
    life.setXYZW(
      i,
      breath * lerp(SET, 1, up) * (1 + glint + RISING * crossing + 0.5 * flare),
      (1 + GLINT * glint) * (1 + 0.12 * flare),
      0,
      0,
    );
    scale.setScalar(shape.size * unit * 2 * STAR_REACH);
    mesh.setMatrixAt(i, matrix.compose(at, facing, scale));
  });
  life.needsUpdate = true;
  mesh.instanceMatrix.needsUpdate = true;
}

/** The points of a constellation drawn from `draw`, away from the instrument and its title. */
function constellationOf(happening: Happening, hero: { x: number }): [number, number, number][] {
  const rng = seededRng(Math.floor(happening.at * 1000) ^ Math.floor(happening.draw * 1e6));
  const side = happening.draw < 0.5 ? -1 : 1;
  let x = hero.x + side * rng.range(0.75, 1.2);
  let y = rng.range(0.16, 0.34);
  let heading = rng.range(0, TAU);
  const points: [number, number, number][] = [];
  const n = rng.int(5, CONSTELLATION_POINTS);
  for (let i = 0; i < n; i++) {
    points.push([x, y, rng.range(0.011, 0.02)]);
    heading += rng.range(-1.2, 1.2);
    const step = rng.range(0.05, 0.085);
    x += step * Math.cos(heading);
    y = Math.min(0.42, Math.max(0.06, y + step * Math.sin(heading)));
  }
  return points;
}

/** The sky's rare events as the shader reads them: a gleam, a shooting star, a constellation. */
function skyEvents(u: AstralUniforms) {
  let anchor: Anchor = { x: 0, y: 0, scale: 1, room: 1 };
  let formedAt = -1;
  let points: [number, number, number][] = [];
  const pass = (gleam: Happening | undefined, time: number) => {
    if (gleam === undefined) {
      u.gleam.value.set(-9, 0);
      return;
    }
    const { travel, strength } = gleamAt(lifeOf(gleam, time));
    u.gleam.value.set(anchor.x + lerp(-1, 1, travel) * anchor.scale, strength);
  };
  const shoot = (shot: Happening | undefined, time: number) => {
    if (shot === undefined) {
      u.shooting.value.set(0, 0, 0, 0);
      return;
    }
    const life = lifeOf(shot, time);
    const { draw } = shot;
    const heading = -0.32 - 0.38 * ((draw * 13) % 1);
    const run = 0.9 * (1 - (1 - life) ** 2);
    const x = anchor.x + (-1.7 + 2.3 * draw) * Math.max(0.7, anchor.scale);
    const y = 0.42 - 0.12 * ((draw * 7) % 1);
    u.shooting.value.set(
      x + run * Math.cos(heading),
      y + run * Math.sin(heading),
      heading,
      Math.max(1e-3, life),
    );
  };
  const form = (forming: Happening | undefined, time: number) => {
    const { stars, ends, bounds } = u.forming;
    if (forming === undefined) {
      bounds.value.set(0, 0, 0, 0);
      return;
    }
    if (forming.at !== formedAt) {
      formedAt = forming.at;
      points = constellationOf(forming, anchor);
    }
    const life = lifeOf(forming, time);
    const fade = 1 - smoothstep(0.72, 1, life);
    // Its stars appear one by one, then its lines draw from each star to the next.
    const drawn = smoothstep(0.28, 0.5, life) * (points.length - 1);
    const xs = points.map(([x]) => x);
    const ys = points.map(([, y]) => y);
    bounds.value.set(
      Math.min(...xs) - 0.03,
      Math.min(...ys) - 0.03,
      Math.max(...xs) + 0.03,
      Math.max(...ys) + 0.03,
    );
    stars.forEach((slot, i) => {
      const point = points[i];
      const [x, y, size] = point ?? [0, 0, 0];
      const shown = point === undefined ? 0 : smoothstep(0, 1, (life - 0.03 - i * 0.035) / 0.06);
      slot.set(x, y, size, shown * fade);
      const next = points[i + 1];
      const grown = next === undefined ? 0 : Math.min(1, Math.max(0, drawn - i));
      const [x1, y1] = next ?? [x, y];
      ends[i]?.set(lerp(x, x1, grown), lerp(y, y1, grown), grown > 0 ? fade : 0, 0);
    });
  };
  return {
    show: (under: UnderWay<AmbientKind>, time: number) => {
      pass(under.gleam, time);
      shoot(under.shootingStar, time);
      form(under.constellation, time);
    },
    /** The hero moved: the next event is drawn about where it stands. */
    follow: (next: Anchor) => {
      anchor = next;
    },
  };
}

/** The train, what turns on and the sky's events, on the one simulation time. */
function instrumentClock(vary: ReturnType<typeof variation>, u: AstralUniforms) {
  const start = vary.range("clock", 30, 600);
  let time = start;
  let run = 0;
  let flare = 0;
  // The train starts at the composition's own pose; the sky and what swings have run for the seed's time.
  const main = trainClock(TICK_PERIOD, 0);
  const sky = ambient(AMBIENT, vary.stream, start);
  const events = skyEvents(u);
  const heard = ownerEvents();
  return {
    phases: [vary.phase("drift.a"), vary.phase("drift.b")] as const,
    follow: events.follow,
    notch: main.notch,
    /** How everything goes now, with the hand's `shaft`. */
    going: (shaft: number): Going => ({ ticks: main.position, time, run, shaft }),
    /** Move on by `dt`; whether the page stirred. */
    advance(dt: number, reactions: Reactions): boolean {
      time += dt;
      const stirred = dt > 0 && heard(reactions);
      if (stirred) {
        main.notch();
        flare = 1;
      }
      flare *= Math.exp(-dt / FLARE_FADE);
      run += dt * (1 + RUN_AHEAD * flare);
      main.advance(time - start);
      events.show(sky.at(time), time);
      u.time.value = time;
      u.flare.value = flare;
      return stirred;
    },
  };
}

function schematic(stage: SceneStage, init: GpuBackdropInit): BackdropParts {
  const vary = variation(init.seed);
  const scrim = textScrim();
  const u = astralUniforms();
  const grounds = groundsOf(stage);
  const slow = slowFields(stage, () => slowSky(u));
  const tone = pageTone(u, slow.picture, grounds);
  const inks: Inks = { u, tone, grounds, scrim };
  // The sky fills the frame on a quad: the orthographic view is wider than three's background sphere.
  const backdrop = screenFill(astralSky(u, tone, scrim, grounds));
  stage.scene.add(backdrop);
  stage.camera.position.set(0, 0, EYE);
  stage.camera.lookAt(0, 0, 0);

  let { dark } = init;
  let tuning = astralTuning(init.knobs, CONTOUR);
  const make = (variant: AstralVariant) => {
    const made = buildMechanism(compose(variant, vary), inks, init.seed);
    stage.scene.add(made.root);
    return made;
  };
  let built = make(variantOf(init.variant, vary));

  const motion = instrumentClock(vary, u);
  let size = { width: 1, height: 1 };
  let anchor: Anchor = { x: 0, y: 0, scale: 1, room: 1 };
  const lamp = KEY_REST.clone();
  const gaze: Gaze = { x: 0, y: 0 };

  const toPoint = (point: Point) => framePoint(size, point);
  const pressed = presses(stage, init.pointer, toPoint);

  /** Draw everything where it stands, `dt` on, with the pointer at `over`. */
  const pose = (dt: number, over: Over) => {
    const unit = built.mechanism.unit * anchor.scale;
    const going = motion.going(built.hand.shaft());
    poseInstrument(built, going, motion.phases, gaze);
    u.pointer.value.set(over.x, over.y, over.near);
    swingLamp(lamp, reachArm, over, anchor, dt);
    u.key.value.copy(lamp);
    poseStars(built, u, over, unit, u.time.value);
    poseSheet(built, u, anchor);
    poseLines(built, anchor, going, dark);
  };
  const atRest = (): Over => ({ x: anchor.x, y: anchor.y, near: 0 });

  return {
    get panel() {
      return { ...sized(built.mechanism.panel, tuning.size), presence: 0.92 };
    },
    get wide() {
      return { ...sized(built.mechanism.wide, tuning.size), presence: 1 };
    },
    layout: (layout: BackdropLayout) => {
      if (size.width !== layout.width || size.height !== layout.height) built.hand.lift();
      size = { width: layout.width, height: layout.height };
      const { panel, wide } = built.mechanism;
      const share = (layout.anchor.scale / tuning.size - panel.scale) / (wide.scale - panel.scale);
      anchor = { ...layout.anchor, room: smoothstep(0, 1, share) };
      motion.follow(anchor);
      placeHero(built, u, anchor);
      measurePage(u, layout, stage.renderer.getPixelRatio(), tuning);
      slow.layout(layout);
      scrim.layout(layout);
      pose(0, atRest());
      return layout.anchor;
    },
    // The host lays the scene out again after every look, so a knob or a new composition is placed and posed there.
    setLook: (look: GpuLook) => {
      ({ dark } = look);
      tuning = astralTuning(look.knobs, CONTOUR);
      u.dark.value = dark ? 1 : 0;
      stage.setBloom(dark ? BLOOM : 0);
      const variant = variantOf(look.variant, vary);
      if (variant !== built.mechanism.variant) {
        built.dispose();
        pressed.take();
        built = make(variant);
      }
    },
    frame: (dt: number, reactions: Reactions) => {
      const stirred = motion.advance(dt, reactions);
      const pointer = init.pointer.now();
      const tapped = built.hand.advance(
        dt,
        pointer ? toPoint(pointer) : null,
        pressed.take(),
        reactions.calm,
        motion.notch,
      );
      const near = reactions.pointer.near * (1 - reactions.calm);
      const over = near > 0.001 ? { ...toPoint(reactions.pointer), near } : atRest();
      leanTo(gaze, over, anchor, dt);
      if (built.stack && dt > 0) {
        if (tapped) built.stack.close();
        if (stirred) built.stack.breathe();
        built.stack.advance(dt, lookAlong(built, over, built.mechanism.unit * anchor.scale));
      }
      if (stirred) markSheet(built, motion.going(built.hand.shaft()));
      slow.frame(dt);
      pose(dt, over);
    },
    dispose: () => {
      pressed.stop();
      built.dispose();
      slow.dispose();
      disposeGraph(backdrop);
    },
  };
}

export function mountAstralSchematic(
  host: HTMLElement,
  init: GpuBackdropInit,
): Promise<GpuBackdropScene> {
  return mountBackdrop(
    host,
    init,
    {
      bloom: { strength: BLOOM, radius: 0.05 },
      projection: PROJECTION,
      // No lens but a fine grain: a drawn line stays one colour to the frame's edge.
      lens: { aberration: 0, streak: 0, grain: 0.012 },
      fadeSpace: "display",
      // The instruments stand whole inside the frame and the night ends before it (`pageTone`): this is the last guard.
      feather: { sides: 0, top: 0.02, bottom: 0.05 },
    },
    schematic,
  );
}
