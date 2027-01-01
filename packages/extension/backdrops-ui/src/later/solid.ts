/**
 * How a solid thing in Later is painted: by the one painter, at the hour each
 * point of it is seen at, its edges turned over a little so each takes a rim.
 * What is drawn on a face, and what a lamp throws on it, is the thing's own
 * to say (`Detail`).
 */
import {
  DoubleSide,
  Mesh,
  MeshBasicNodeMaterial,
  NoBlending,
  type BufferGeometry,
} from "three/webgpu";
import {
  Discard,
  Fn,
  If,
  abs,
  attribute,
  cameraPosition,
  float,
  fwidth,
  length,
  max,
  min,
  mix,
  mod,
  positionGeometry,
  positionWorld,
  select,
  sign,
  smoothstep,
  step,
  varying,
  vec2,
  vec3,
} from "three/tsl";
import type { OpenSky } from "../open-sky/open-sky";
import { painted, type Light } from "../open-sky/painter";
import { flaked, letGo, meetingLight } from "./seam";
import {
  aired,
  hoursTo,
  insetOf,
  lightOn,
  spilt,
  type F,
  type Later,
  type Show,
  type V2,
  type V3,
  type V4,
} from "./air";

/** A point of a solid, as its own detail sees it. */
export interface Spot {
  /** Where it is in the world, and in the thing's own measure. */
  readonly at: V3;
  readonly own: V3;
  /** Where on its face (x, y), and the face's half width and height. */
  readonly face: V4;
  /** What is drawn on it (`Stuff.kind`). */
  readonly kind: F;
  readonly normal: V3;
  readonly look: V3;
  readonly far: F;
  /** The hour it is seen at, that on a clock, and which of the hours that can be seen it is (`almanac`). */
  readonly hour: F;
  readonly clock: F;
  readonly nth: F;
  readonly light: Light;
}

/** What the painter paints there; a detail changes it. */
export interface Paint {
  readonly ink: V3;
  /** Its own light, and how much of it is that rather than what is lit (`shines`). */
  readonly glow: V3;
  readonly shine: F;
  /** The light of lamps on it. */
  readonly lamp: V3;
  readonly gloss: F;
  /** How much of the sun reaches it, and how much of the sky it sees. */
  readonly reached: F;
  readonly open: F;
  /** How much of it is the page already: nothing, but for what lies in the water (`ebb`). */
  readonly gone: F;
}

export interface SolidOptions {
  /** A thing that is somewhere else at another hour is drawn once for each it can be seen at: which hour this one of them is for (`Spot.nth`), and how many there are. */
  readonly seenAt?: { readonly nth: F; readonly count: number };
  /** Whether any of it lies in the water, and runs out into the page with it. */
  readonly awash?: boolean;
  /** Where a point of the mould stands in the world; where it was moulded unless it says. */
  readonly place?: (own: V3) => V3;
  readonly detail?: (spot: Spot, paint: Paint) => void;
  /** Whether this much of it is there at all at the hour it is seen at (half or more, it is). */
  readonly there?: (spot: Pick<Spot, "kind" | "nth">) => F;
}

/** How much finer the rims of a made thing are than those of a cloud or a ring. */
const FINE = 2.6;

/** How strongly another hour lights what stands by its ring. */
const SPILL = 0.2;

/** Where a point is on its face: how far in from the edge, and how the edge turns over there. */
function edges(
  u: Later,
  {
    face,
    flat,
    side,
    free,
    far,
  }: {
    readonly face: V4;
    readonly flat: V3;
    readonly side: V3;
    readonly free: V2;
    readonly far: F;
  },
) {
  const on = vec3(face.xy, 0).toVar();
  const half = vec2(abs(face.z), face.w).toVar();

  // A piece that could let go lies flush with the next until it does: between them is only a seam.
  const edged = mix(float(1), smoothstep(0.02, 0.3, free.y), free.x).toVar();
  // How far in from the nearest edge, and which way that lies.
  const gap = half.sub(abs(on.xy)).toVar();
  const rim = length(on.xy).toVar();
  const disc = face.z.lessThan(0);
  const inset = select(disc, face.w.sub(rim), min(gap.x, gap.y)).max(0).toVar();
  const seamed = fwidth(inset).min(0.3).toVar();
  const other = flat.cross(side.normalize());
  const edge = select(
    disc,
    side.mul(on.x).add(other.mul(on.y)).div(max(rim, 1e-4)),
    select(gap.x.lessThan(gap.y), side.mul(sign(on.x)), other.mul(sign(on.y))),
  );
  const least = min(half.x, half.y).toVar();
  const bevel = max(0.02, u.pixel.mul(far).mul(1.1)).min(least.mul(0.4));
  const normal = flat
    .add(edge.mul(smoothstep(bevel, 0, inset).mul(0.85).mul(edged)))
    .normalize()
    .toVar();
  // Its rims are as fine as it is small, and whatever is small keeps its own colour inside them.
  const inside = max(insetOf(u, inset, far).mul(FINE), inset.div(least).mul(2.6)).add(
    edged.oneMinus().mul(99),
  );
  return { inset, seamed, edged, normal, inside };
}

export function solid(
  u: Later,
  sky: OpenSky,
  show: Show,
  geometry: BufferGeometry,
  { place = (own) => own, detail, seenAt, there, awash = false }: SolidOptions = {},
): Mesh {
  const core = attribute<"vec4">("core", "vec4");
  // What is awash says how much of it is the page in its alpha, as the water does.
  const material = new MeshBasicNodeMaterial(
    awash ? { transparent: true, blending: NoBlending } : {},
  );
  material.fog = false;
  material.side = DoubleSide;
  // However far off, a rod is a whole line.
  const middle = place(core.xyz);
  const thinnest = u.pixel.mul(length(middle.sub(cameraPosition))).mul(0.55);
  const wider = select(core.w.greaterThan(0), max(1, thinnest.div(max(core.w, 1e-4))), float(1));
  const loose = step(core.w, -0.5).toVar();
  const { much, turned: tilted, drift, size } = letGo(u, middle, core.xyz);
  const stood = positionGeometry.sub(core.xyz);
  material.positionNode = middle.add(
    mix(stood.mul(wider), tilted(stood.mul(size)).add(drift), loose),
  );
  const free = varying(vec2(loose, much.mul(loose)));

  const own = varying(positionGeometry);
  const held = (name: string) => {
    const given = attribute<"vec3">(name, "vec3");
    return varying(mix(given, tilted(given), loose));
  };
  const turned = held("normal");
  const side = held("along");
  const face = varying(attribute<"vec4">("face", "vec4"));
  const stuff = varying(attribute<"vec4">("stuff", "vec4"));
  const meant = seenAt ? varying(seenAt.nth) : null;

  material.colorNode = Fn(() => {
    const at = vec3(positionWorld).toVar();
    const from = at.sub(cameraPosition).toVar();
    const far = length(from).toVar();
    const look = from.div(far).toVar();
    const seen = hoursTo(u, at);
    const nth = seen.nth.toVar();
    if (meant) Discard(abs(nth.sub(meant)).greaterThan(0.5));
    const hour = u.hour.add(seen.hours).toVar();
    const clock = mod(hour, 24).toVar();
    const kind = stuff.w.toVar();
    if (there) Discard(there({ kind, nth }).lessThan(0.5));
    const pixel = u.pixel.mul(far).toVar();
    const { gone, burning } = flaked(u, at, pixel);
    Discard(gone.mul(free.x.oneMinus()).greaterThan(0.5));
    const { light, reached } = lightOn(u, sky, at, hour);
    const flat = turned.normalize().toVar();
    const { inset, seamed, edged, normal, inside } = edges(u, { face, flat, side, free, far });

    const paint = {
      ink: vec3(stuff.rgb).toVar(),
      glow: vec3(0, 0, 0).toVar(),
      shine: float(0).toVar(),
      lamp: vec3(0, 0, 0).toVar(),
      gloss: float(0.1).toVar(),
      reached: reached.toVar(),
      open: float(1).toVar(),
      gone: float(0).toVar(),
    };
    detail?.({ at, own, face, kind, normal: flat, look, far, hour, clock, nth, light }, paint);

    const shown = painted(light, {
      base: paint.ink,
      normal,
      look,
      inside,
      gloss: paint.gloss,
      reached: paint.reached,
      open: paint.open,
    }).toVar();
    shown.mulAssign(
      smoothstep(seamed.add(0.014), 0, inset)
        .mul(float(0.022).div(seamed.add(0.022)))
        .mul(edged.oneMinus())
        .mul(-0.55)
        .add(1),
    );
    shown.addAssign(paint.ink.mul(paint.lamp.add(spilt(u, sky, at, normal, hour).mul(SPILL))));
    shown.assign(mix(shown, paint.glow, paint.shine));
    // A piece that has let go burns along its edges, the rest where it flakes.
    const edging = smoothstep(0.045, 0.01, inset).mul(smoothstep(0.1, 0.7, free.y));
    shown.assign(
      mix(
        shown,
        meetingLight(sky, hour.add(u.each)),
        mix(burning, max(edging, free.y.mul(0.16)), free.x)
          .mul(0.9)
          .clamp(0, 1),
      ),
    );
    // Wet where it stands in the water.
    shown.mulAssign(smoothstep(0, 0.35, at.y).mul(0.35).add(0.65));
    return show(aired(light, shown, look, far), awash ? paint.gone : undefined);
  })();
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  if (seenAt) mesh.count = seenAt.count;
  return mesh;
}

/** Let `much` of a point be its own light, of this colour. */
export function shines({ glow, shine }: Paint, colour: V3, much: F): void {
  glow.assign(mix(glow, colour, much));
  shine.assign(max(shine, much));
}

/** Draw what is on faces of one kind, and only there. */
export const on = (kind: F, of: number, draw: () => void): void => {
  // A branch that hands something back would be taken for a return.
  If(abs(kind.sub(of)).lessThan(0.5), () => {
    draw();
  });
};

/** Whether a point's face is of `kind`: 1 or 0. */
export const isKind = (kind: F, of: number): F => smoothstep(0.5, 0.4, abs(kind.sub(of)));
