/**
 * Their skeletons. The two of them are moulded in Blender (`folk.py`) and hung
 * on bones, one to a joint; here is where every bone goes for how somebody
 * holds themselves (`posture.ts`). A bone only ever turns about its joint and
 * moves with it, so what hangs on it keeps its shape.
 */
import { Quaternion, Vector3 } from "three/webgpu";
import { lerp } from "../scene/math";
import { standing, type Build, type Limb, type Place, type Posture } from "./posture";

/** Every bone by its name in the model; `N` is the near side, `F` the far. A skirt hangs by four of its own, before and behind on either side. */
export const JOINTS = [
  "hips",
  "chest",
  "head",
  "thighN",
  "shinN",
  "footN",
  "thighF",
  "shinF",
  "footF",
  "upperN",
  "foreN",
  "upperF",
  "foreF",
  "load",
  "tail",
  "frontN",
  "frontF",
  "backN",
  "backF",
] as const;
export type Joint = (typeof JOINTS)[number];

/** Where a joint is, and how what hangs on it is turned from how it was moulded. */
interface Hung {
  readonly at: Vector3;
  readonly turn: Quaternion;
}

const [UP, ASIDE] = [new Vector3(0, 1, 0), new Vector3(0, 0, 1)];
const STRAIGHT = new Quaternion();
const point = ([x, y, z]: Place) => new Vector3(x, y, z);
const between = (from: Place, to: Place) => point(to).sub(point(from)).normalize();
/** Turned round to the near side by `way`, as `Someone.way` is, and then bent forward by `bent`. */
const turned = (way: number, bent: number) =>
  new Quaternion()
    .setFromAxisAngle(UP, -way)
    .multiply(new Quaternion().setFromAxisAngle(ASIDE, -bent));
/** What turns a stretch of a limb as it was moulded into how it lies. */
const along = (was: readonly [Place, Place], is: readonly [Place, Place]) =>
  new Quaternion().setFromUnitVectors(between(...was), between(...is));
/** How far forward a thigh is. */
const forward = ({ root, bend }: Limb) => Math.atan2(bend[0] - root[0], root[1] - bend[1]);

/** How much of a leg's way its skirt goes as they walk; all of it as they sit. */
const CARRIED = 0.74;
/** What falls behind as they sit, and lies on the seat, and how far up the neck the scarf is tied. */
const TIED: Place = [-0.03, 0.02, 0];

/** Where every joint is for a posture, and how it is turned from how they stand (`was`). */
function hungs(was: Posture, is: Posture): Record<Joint, Hung> {
  const limbs = (parts: "legs" | "arms", i: 0 | 1) => {
    const [a, b] = [was[parts][i], is[parts][i]];
    return [
      { at: point(b.root), turn: along([a.root, a.bend], [b.root, b.bend]) },
      { at: point(b.bend), turn: along([a.bend, a.end], [b.bend, b.end]) },
    ] as const;
  };
  const foot = (i: 0 | 1): Hung => ({ at: point(is.legs[i].end), turn: turned(0, is.tips[i]) });
  const waist = new Vector3(0, is.hips, is.aside);
  // The near shoulder ahead is a turn away from the near side.
  const chest = turned(-is.shoulders, is.lean);
  const long = was.head.at[1] - was.hips - 0.055;
  const tied = new Vector3(TIED[0], long + TIED[1], TIED[2]).applyQuaternion(chest).add(waist);
  const ways = is.legs.map(forward);
  /** A skirt goes before with the leg that leads, and behind with the one that trails. */
  const skirt = (i: 0 | 1, most: number): Hung => ({
    at: waist,
    turn: turned(0, -lerp(ways[i] ?? 0, most, 0.5) * lerp(CARRIED, 1, is.sit)),
  });
  const [lead, trail] = [Math.max(...ways), Math.min(...ways)];
  const [[thighN, shinN], [thighF, shinF]] = [limbs("legs", 0), limbs("legs", 1)];
  const [[upperN, foreN], [upperF, foreF]] = [limbs("arms", 0), limbs("arms", 1)];
  return {
    // The hips go against the shoulders.
    hips: { at: waist, turn: turned(is.shoulders * 0.6, 0) },
    chest: { at: waist, turn: chest },
    head: { at: point(is.head.at), turn: turned(is.head.turn, is.head.bent) },
    thighN,
    shinN,
    footN: foot(0),
    thighF,
    shinF,
    footF: foot(1),
    upperN,
    foreN,
    upperF,
    foreF,
    load: { at: point(is.held.at), turn: turned(is.held.turn, 0) },
    tail: { at: tied, turn: STRAIGHT },
    frontN: skirt(0, lead),
    frontF: skirt(1, lead),
    backN: skirt(0, trail),
    backF: skirt(1, trail),
  };
}

/** What a bone does to a point of the mould: turn it, and then move it. */
export interface Bone {
  readonly turn: Quaternion;
  readonly to: Vector3;
}

/** The skeleton of somebody of this build. */
export function skeleton(build: Build) {
  const was = standing(build);
  const mould = hungs(was, was);
  return {
    /** Where its joints were moulded. */
    mould,
    /** Every bone, in the order of `JOINTS`, for how they hold themselves. */
    bones: (is: Posture): readonly Bone[] => {
      const now = hungs(was, is);
      return JOINTS.map((joint) => {
        const { at, turn } = now[joint];
        const to = mould[joint].at.clone().applyQuaternion(turn).negate().add(at);
        to.x += is.surge;
        return { turn, to };
      });
    },
  };
}
