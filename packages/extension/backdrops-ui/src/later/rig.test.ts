import { readFileSync } from "node:fs";
import { Matrix4, Vector3 } from "three/webgpu";
import { describe, expect, it } from "vitest";
import { WHO } from "./clock";
import { BUILD, posture, standing, type Place } from "./posture";
import { JOINTS, skeleton, type Joint } from "./rig";

const NAMES = ["her", "him"] as const;

/** Where the model's own joints are, read out of the file as it is shipped. */
function moulded(name: (typeof NAMES)[number]): ReadonlyMap<string, Vector3> {
  const file = readFileSync(new URL("./folk.glb", import.meta.url));
  const long = file.readUInt32LE(12);
  const told = JSON.parse(file.subarray(20, 20 + long).toString("utf8"));
  const { skin } = told.nodes.find((node: { name: string }) => node.name === name);
  const { joints, inverseBindMatrices } = told.skins[skin];
  const view = told.bufferViews[told.accessors[inverseBindMatrices].bufferView];
  const from = 28 + long + (view.byteOffset ?? 0);
  return new Map(
    joints.map((node: number, i: number) => {
      const bind = Array.from({ length: 16 }, (_, k) => file.readFloatLE(from + i * 64 + k * 4));
      const at = new Vector3().setFromMatrixPosition(new Matrix4().fromArray(bind).invert());
      return [String(told.nodes[node].name).replace(/[._]\d+$/, ""), at];
    }),
  );
}

describe("their skeletons", () => {
  it("have their joints where the model has them", () => {
    for (const name of NAMES) {
      const model = moulded(name);
      const { mould } = skeleton(BUILD[name]);
      expect([...model.keys()].toSorted()).toEqual([...JOINTS].toSorted());
      for (const joint of JOINTS) {
        const at = model.get(joint);
        expect(at?.distanceTo(mould[joint].at), `${name}'s ${joint}`).toBeLessThan(0.002);
      }
    }
  });

  it("leave the model as it was moulded when they only stand", () => {
    for (const name of NAMES) {
      const { bones } = skeleton(BUILD[name]);
      for (const { turn, to } of bones(standing(BUILD[name]))) {
        expect(to.length()).toBeLessThan(1e-6);
        expect(Math.abs(turn.w)).toBeCloseTo(1, 6);
      }
    }
  });

  it("bring every limb to where the posture has its joints", () => {
    for (const name of NAMES) {
      const { bones, mould } = skeleton(BUILD[name]);
      for (const hour of [17.22, 17.38, 17.44, 18.5, 19.97, 20.1]) {
        const held = posture(BUILD[name], WHO[name](hour), 0.3, 12);
        const now = bones(held);
        /** Where a joint goes when a bone has it. */
        const taken = (joint: Joint, by: Joint) => {
          const bone = now[JOINTS.indexOf(by)];
          if (!bone) throw new Error(by);
          return mould[joint].at.clone().applyQuaternion(bone.turn).add(bone.to);
        };
        const from = (to: Vector3, [x, y, z]: Place) =>
          to.distanceTo(new Vector3(x + held.surge, y, z));
        for (const [i, side] of (["N", "F"] as const).entries()) {
          const [leg, arm] = [held.legs[i], held.arms[i]];
          if (!leg || !arm) throw new Error(side);
          // A joint is in one place, whichever of the two bones that meet there one asks.
          for (const by of [`thigh${side}`, `shin${side}`] as const) {
            expect(from(taken(`shin${side}`, by), leg.bend), `${name} ${hour}`).toBeLessThan(0.05);
          }
          expect(from(taken(`foot${side}`, `shin${side}`), leg.end)).toBeLessThan(0.06);
          expect(from(taken(`fore${side}`, `upper${side}`), arm.bend)).toBeLessThan(0.06);
        }
      }
    }
  });
});
