/** Shard count and the multipliers of the authored composition. */
import type { NumberKnob } from "@kb/model";
import { cameraSway } from "../knobs.ts";

function control(
  id: string,
  label: string,
  ...[min, max, initial = 1, step = 0.05]: [
    min: number,
    max: number,
    initial?: number,
    step?: number,
  ]
): NumberKnob {
  return { kind: "number", id, label, min, max, step, default: initial, unit: step < 1 ? "×" : "" };
}

export const GEOMETRY_CRUMPLE_KNOB = control("crumple", "Cut depth", 0.5, 1.5);
export const GEOMETRY_GOLD_KNOB = control("gold", "Gold light", 0.35, 1.65);
export const GEOMETRY_SWEEP_KNOB = control("sweep", "Sweep", 0, 2);
export const GEOMETRY_DRIFT_KNOB = control("drift", "Drift", 0, 1.5);

export const GEOMETRY_PARALLAX_KNOB = cameraSway(0.25);
export const GEOMETRY_SHARDS_KNOB = control("shards", "Shard count", 4, 32, 16, 1);

export const FLOATING_GEOMETRY_KNOBS = [
  GEOMETRY_SHARDS_KNOB,
  GEOMETRY_CRUMPLE_KNOB,
  GEOMETRY_GOLD_KNOB,
  GEOMETRY_SWEEP_KNOB,
  GEOMETRY_DRIFT_KNOB,
  GEOMETRY_PARALLAX_KNOB,
] as const;
