import { CatmullRomCurve3, Euler, Matrix4, Vector3 } from "three/webgpu";
import { clamp, damp, smoothstep } from "../scene/math";
import type { Air, Pattern, Point } from "./silk";

type Flexible = "tip" | "hanging" | "fibre";
type Motion = Flexible | "body" | "fringe" | "pendant" | "veil";
interface Joint {
  motion: Motion;
  parent: number | undefined;
  at: Point;
  pivot: Vector3;
  phase: number;
  angle: number;
  rate: number;
  matrix: Matrix4;
  link?: { t: number; end: Point; rest: number };
}

/** Rest coordinates are fitted before articulation. A pivot shared by two
 * meshes therefore stays shared when the standing part or tip is shortened. */
export function fitPoint(out: Vector3, x: number, y: number, z: number, fit: Pattern) {
  const extra = Math.min(0, y - 25) * 2.5 + Math.max(0, y - 300) * 3.1;
  return out.set(x + Math.max(0, -125 - x) * fit.hem, y + extra * (1 / fit.sy - 1), z);
}

function pull(a: Air, x: number, y: number, reach: number) {
  const distance = Math.hypot(x - a.x, y - a.y);
  return a.push * (1 - smoothstep(18, reach, distance));
}

function curvature(j: Joint, a: Air, gust: number, pressure: number, brush: number) {
  const { motion, phase, link } = j;
  const { wind: t, force: wind } = a;
  let lean = 0;
  if (!link) throw Error("Missing cord link");
  const { t: along, rest } = link;
  const give = smoothstep(0, 0.24, along);
  if (motion === "tip") {
    // Interpolate tangent angles under weight and drag, never
    // positions. Every link keeps its length. A gust straightens
    // the belly before the lighter cut end catches up.
    const down = 0.06 + 0.52 * Math.exp(-5 * along);
    const lift = 1 - Math.max(0, 1 - pressure) ** 1.6;
    const open = Math.min(0.74, Math.max(0, pressure - 1));
    const arc = Math.sin(along * Math.PI * 2 - 0.2);
    // At low pressure the hanging cord makes one arc. The return bend
    // develops only once the gust has carried the lower half outward.
    const swept = 0.57 + 0.69 * (1 - Math.exp(-5 * along));
    const curl = smoothstep(0.34, 0.96, pressure);
    const load = (1 - lift) * (down - rest) + lift * (1 - curl) * (swept - rest);
    const tension = open * (0.26 + (1.33 - rest) * 0.59);
    lean =
      smoothstep(0, 0.06, along) * load +
      give *
        (tension + wind * 0.093 * arc * Math.sin(t * 1.63 + 0.6) - brush * (0.11 + arc * 0.085));
  } else if (motion === "hanging") {
    lean =
      give *
      ((0.09 - rest) * Math.max(0, 1 - wind) +
        (wind * gust * 0.102 - pull(a, -65, 271, 107) * 0.098) * along);
  } else {
    const fall = 1 - smoothstep(0.1, 0.96, pressure);
    const fan = 0.28 * gust + 0.19 * Math.sin(phase + t * 1.47 + along * 2.6);
    lean = (0.1 - rest) * fall + (1 - fall) * (fan * along - brush * 0.19 + (pressure - 1) * 0.36);
  }
  return lean;
}

// Swing around a fixed point. Each child inherits its parent's entire
// rigid transform, including the axial turn and camera displacement.
export function armature() {
  const joints: Joint[] = [];
  const rotation = new Euler();
  const shift = new Vector3();
  function attach(motion: Motion, at: Point, parent?: number, phase = 0) {
    return (
      joints.push({
        motion,
        parent,
        at,
        phase,
        angle: 0,
        rate: 6,
        pivot: new Vector3(),
        matrix: new Matrix4(),
      }) - 1
    );
  }
  function chain(motion: Flexible, points: Point[], parent: number, phase = 0) {
    const links = motion === "fibre" ? 14 : motion === "tip" ? 36 : 16;
    const joint = joints.length;
    const curve = new CatmullRomCurve3(points.map((p) => new Vector3(...p)));
    const path = curve.getSpacedPoints(links);
    for (let i = 0; i < links; i++) {
      const start = path[i],
        end = path[i + 1];
      if (!start || !end) throw Error("Missing cord section");
      const index = attach(motion, start.toArray(), i ? joint + i - 1 : parent, phase);
      const link = joints[index];
      if (link) {
        const t = i / (links - 1);
        link.link = { t, end: end.toArray(), rest: 0 };
        link.rate =
          motion === "tip" ? 6.3 - 3.7 * t : motion === "hanging" ? 5.4 - 2.1 * t : 3.9 - 2 * t;
      }
    }
    return { joint, links };
  }
  function fit(pattern: Pattern) {
    for (const j of joints) {
      fitPoint(j.pivot, ...j.at, pattern);
      if (j.link) {
        fitPoint(shift, ...j.link.end, pattern).sub(j.pivot);
        j.link.rest = Math.atan2(-shift.x, shift.y);
      }
    }
  }
  function pose(a: Air) {
    const wind = a.force;
    const t = a.wind;
    const pressure = wind * (1 + 0.23 * Math.sin(1.14 * t) + 0.15 * Math.sin(t * 0.66 + 1.2));
    const brush = pull(a, -190, 214, 224);
    for (const j of joints) {
      const { motion, pivot, phase } = j;
      const parent = j.parent === undefined ? undefined : joints[j.parent];
      const gust = Math.sin(t * 1.09 + phase) * 0.69 + Math.sin(t * 0.77 + phase * 1.7) * 0.31;
      let lean = 0,
        turn = 0,
        slide = 0,
        rate = j.rate;
      switch (motion) {
        case "body":
          turn = a.twist;
          lean = -a.swing / 154;
          slide = a.camera * 0.52;
          break;
        case "tip":
        case "hanging":
        case "fibre": {
          lean = curvature(j, a, gust, pressure, brush);
          break;
        }
        case "fringe":
          lean = wind * gust * 0.018 + a.swing * 0.0045 - pull(a, 0, 300, 90) * 0.055;
          break;
        case "pendant":
        case "veil": {
          const depth = clamp(0.56 + pivot.z * 0.0045, 0.1, 1.18);
          slide = a.camera * depth;
          const near = 1 - smoothstep(18, 98, Math.abs(a.x - pivot.x - slide));
          lean = gust * wind * 0.024 - a.push * near * (motion === "veil" ? 0.059 : 0.043);
          rate = 4 + depth * 2.1;
          break;
        }
        default:
          throw Error("Unknown joint");
      }
      j.angle = a.settle ? lean : damp(j.angle, lean, rate * a.stiffness, a.dt);
      // The link target above is relative to the body. Apply only
      // the difference from the parent link at the shared pivot.
      if (motion === "fibre" && j.link && parent) {
        const fan = smoothstep(0, 0.31, j.link.t);
        j.angle = parent.angle + fan * (j.angle - parent.angle);
      }
      const bend = j.link && parent?.link ? j.angle - parent.angle : j.angle;
      j.matrix.makeRotationFromEuler(rotation.set(0, turn, bend, "ZYX"));
      shift.copy(pivot).applyMatrix4(j.matrix).negate().add(pivot);
      shift.x += slide;
      j.matrix.setPosition(shift);
      if (parent) j.matrix.premultiply(parent.matrix);
    }
  }
  return { attach, chain, fit, pose, joints };
}

export type Rig = ReturnType<typeof armature>;
