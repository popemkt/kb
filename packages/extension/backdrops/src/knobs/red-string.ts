import { amount, cameraSway } from "../knobs.ts";

export const THREAD_KNOBS = {
  wind: amount("wind", "Breeze"),
  tension: amount("tension", "Tension", 0.35, 2.5),
  brush: amount("brush", "Pointer brush"),
  parallax: cameraSway(0.65, 2),
  pulse: amount("pulse", "Write light"),
};
export const KNOT_KNOBS = {
  turn: amount("turn", "Knot turn"),
  rim: amount("rim", "Silk lustre"),
  focus: amount("focus", "Lens blur", 0.45, 1.75),
};
export const LOOM_KNOBS = {
  gauge: amount("gauge", "Thread weight", 0.4, 2),
  stars: amount("stars", "Starlight"),
  water: amount("water", "Reflections"),
};
