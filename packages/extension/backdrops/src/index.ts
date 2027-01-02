/**
 * The backdrops family's shared package (DESIGN.md → Extension families;
 * DESIGN-UI.md → Page-head backdrops): its declaration and the shared plugin
 * both hosts build their entries from. The backdrops themselves are page
 * ambience, so they live in the browser half, `@kb/backdrops-ui`.
 */
export {
  BLACK_HOLE_BACKDROP,
  DISC_FIELD_BACKDROP,
  FLOATING_GEOMETRY_BACKDROP,
  GLIDING_BACKDROP,
  GLIDING_PAINT_BACKDROP,
  GRADIENT_BACKDROP,
  GRADIENT_ORBS_BACKDROP,
  GLASSHOUSE_BACKDROP,
  RED_STRING_BACKDROP,
  ICHIRAKU_BACKDROP,
  LIGHT_TRAILS_BACKDROP,
  ASTRAL_BACKDROP,
  ASTRAL_SCHEMATIC_BACKDROP,
  LATER_BACKDROP,
  DOWN_LINE_BACKDROP,
  LENS_BACKDROP,
  ROOST_BACKDROP,
  RAIN_RELAY_BACKDROP,
  SILK_BACKDROP,
  SKY_BACKDROP,
  TOON_SEA_BACKDROP,
  UNICORN_BACKDROP,
  WOLF_MEDALLION_BACKDROP,
  backdropsExtension,
  backdropsPlugin,
} from "./extension.ts";
export { GLASSHOUSE } from "./knobs/glasshouse.ts";
export { CAMERA_SWAY_KNOB, MOVING_KNOBS, SEED_KNOB, SPEED_KNOB } from "./knobs.ts";
export { LENS_MASS_KNOB, LENS_HUE_KNOB, LENS_STARS_KNOB, LENS_KNOBS } from "./knobs/lens.ts";
export { TOON_SEA, TOON_SEA_KNOBS } from "./knobs/toon-sea.ts";
export { SILK_HUE_KNOB, SILK_IRIDESCENCE_KNOB, SILK_KNOBS } from "./knobs/silk.ts";
export {
  GEOMETRY_PARALLAX_KNOB,
  GEOMETRY_SHARDS_KNOB,
  GEOMETRY_CRUMPLE_KNOB,
  GEOMETRY_GOLD_KNOB,
  GEOMETRY_SWEEP_KNOB,
  GEOMETRY_DRIFT_KNOB,
  FLOATING_GEOMETRY_KNOBS,
} from "./knobs/floating-geometry.ts";
export {
  ORBS_HUE_KNOB,
  ORBS_SIZE_KNOB,
  ORBS_GLOW_KNOB,
  ORBS_MOTION,
  GRADIENT_ORBS_KNOBS,
} from "./knobs/gradient-orbs.ts";
export {
  MEDALLION_EMBERS_KNOB,
  MEDALLION_SMOKE_KNOB,
  MEDALLION_GLYPHS_KNOB,
  WOLF_MEDALLION_KNOBS,
} from "./knobs/wolf-medallion.ts";
export { LIGHT_TRAILS, TRAIL_PALETTES } from "./knobs/light-trails.ts";
export {
  DISC_FIELD_SIZE_KNOB,
  DISC_FIELD_SPRAY_KNOB,
  DISC_FIELD_WIND_KNOB,
  DISC_FIELD_KNOBS,
} from "./knobs/disc-field.ts";
export { SKY_FLOCK_KNOB, SKY_GLOW_KNOB, SKY_MOTES_KNOB, SKY_KNOBS } from "./knobs/sky.ts";
export { ROOST_BATS_KNOB, ROOST_WINDOW_KNOB, ROOST_KNOBS } from "./knobs/roost.ts";
export {
  BLACK_HOLE_TILT_KNOB,
  GARGANTUA_BEAMING_KNOB,
  GARGANTUA_HEAT_KNOB,
  WARP_STREAKS_KNOB,
  WARP_PULL_KNOB,
  BLACK_HOLE_KNOBS,
  GARGANTUA_KNOBS,
  WARP_KNOBS,
} from "./knobs/black-hole.ts";
export {
  ASTRAL_SIZE_KNOB,
  ASTRAL_LINE_KNOB,
  ASTRAL_STARS_KNOB,
  ASTRAL_KNOBS,
  ASTRAL_VARIANTS,
} from "./knobs/astral.ts";
export { DRAWN_VARIANTS } from "./knobs/drawn.ts";
export { LATER } from "./knobs/later.ts";
export { LINE } from "./knobs/down-line.ts";
export { GLIDING_KNOB_MAP, GLIDING_KNOBS, PAINT_METHOD } from "./knobs/gliding.ts";
export {
  ICHIRAKU_RAIN_KNOB,
  ICHIRAKU_NEON_KNOB,
  ICHIRAKU_INK_KNOB,
  ICHIRAKU_KNOBS,
} from "./knobs/ichiraku.ts";
export { BackdropStudioParams, BackdropStudioView } from "./view.ts";
export { THREAD_KNOBS, KNOT_KNOBS, LOOM_KNOBS } from "./knobs/red-string.ts";
