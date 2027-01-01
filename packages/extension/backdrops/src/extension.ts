/**
 * The backdrops family's declaration and its shared plugin (DESIGN.md →
 * Extension families). It contributes the page-head backdrops kb ships
 * (DESIGN-UI.md → Page-head backdrops): ambience every page head can show,
 * owned by no view family, so neither by the outline. It declares its
 * backdrops, so the seed derives each one's option under `sys.f.backdrop`,
 * and contributes them in its browser half. It declares one view, Backdrop
 * Studio (`BackdropStudioView`, DESIGN-UI.md → Backdrop Studio), where every
 * backdrop contributed, its own or another family's, is shown as a scene
 * of its own with its knobs; its shared plugin is its declaration's, on
 * both hosts. It is optional and on by default; switched off, page heads
 * show whatever other family contributes a backdrop, or none, and there
 * is no studio.
 */
import { declarationPlugin, defineExtension, viewDef } from "@kb/contracts";
import {
  BACKDROP_OPTIONS,
  BACKDROP_VARIANT_OPTIONS,
  backdropOptionId,
  backdropVariantOptions,
  knobFieldId,
  type SeedBackdrop,
} from "@kb/appearance";
import type { Plugin } from "@kb/plugin";
import { MOVING_KNOBS } from "./knobs.ts";
import { THREAD_KNOBS, KNOT_KNOBS, LOOM_KNOBS } from "./knobs/red-string.ts";
import { BackdropStudioView } from "./view.ts";
import { LENS_KNOBS } from "./knobs/lens.ts";
import { TOON_SEA_KNOBS } from "./knobs/toon-sea.ts";
import { SILK_KNOBS } from "./knobs/silk.ts";
import { FLOATING_GEOMETRY_KNOBS } from "./knobs/floating-geometry.ts";
import { GLASSHOUSE } from "./knobs/glasshouse.ts";
import { GRADIENT_ORBS_KNOBS } from "./knobs/gradient-orbs.ts";
import { WOLF_MEDALLION_KNOBS } from "./knobs/wolf-medallion.ts";
import { LIGHT_TRAILS } from "./knobs/light-trails.ts";
import { DISC_FIELD_KNOBS } from "./knobs/disc-field.ts";
import { SKY_KNOBS } from "./knobs/sky.ts";
import { ROOST_KNOBS } from "./knobs/roost.ts";
import { BLACK_HOLE_KNOBS, GARGANTUA_KNOBS, WARP_KNOBS } from "./knobs/black-hole.ts";
import { ASTRAL_KNOBS, ASTRAL_VARIANTS } from "./knobs/astral.ts";
import { DRAWN_VARIANTS } from "./knobs/drawn.ts";
import { LATER_KNOBS } from "./knobs/later.ts";
import { LINE_KNOBS } from "./knobs/down-line.ts";
import { GLIDING_KNOBS, PAINT_METHOD } from "./knobs/gliding.ts";
import { ICHIRAKU_KNOBS } from "./knobs/ichiraku.ts";

/** The Unicorn Studio scene over the tag/accent wash: the one a head shows while none is chosen. */
export const UNICORN_BACKDROP: SeedBackdrop = { id: "backdrops.unicorn", label: "Unicorn" };
/** The compact tag/accent wash alone. */
export const GRADIENT_BACKDROP: SeedBackdrop = { id: "backdrops.gradient", label: "Gradient" };

/** Bats against a moon glow by night, swallows against a sun glow by day: the open sky. */
export const SKY_BACKDROP: SeedBackdrop = {
  id: "backdrops.sky",
  label: "Sky",
  knobs: [...MOVING_KNOBS, ...SKY_KNOBS],
};

/** Two valves call the far bank; the watch lamp answers. */
export const RAIN_RELAY_BACKDROP: SeedBackdrop = {
  id: "backdrops.rain-relay",
  label: "Rain Relay",
  knobs: MOVING_KNOBS,
};

/** A house with bats hanging under its eaves: asleep by day, stirring and flying at night. */
export const ROOST_BACKDROP: SeedBackdrop = {
  id: "backdrops.roost",
  label: "Roost",
  knobs: [...MOVING_KNOBS, ...ROOST_KNOBS],
};

/** A dark star drifting through a seeded nebula and bending its light; a write is a lensed supernova. */
export const LENS_BACKDROP: SeedBackdrop = {
  id: "backdrops.lens",
  label: "Lens",
  knobs: [...MOVING_KNOBS, ...LENS_KNOBS],
};

/**
 * A black hole right of the title, in one of two looks, one drawn a load:
 * Gargantua, whose thick gas disk streams round it, its far side bent over
 * the shadow; and Warp, a streaked disk seen almost edge on and pulled
 * toward the hole into an arch and an echo (after the black hole of Bruno
 * Simon's Awwwards 2022 workshop). Both are made for either page. Warp is
 * shown vivid where no setting chooses a strength: the owner's pick.
 */
export const BLACK_HOLE_BACKDROP: SeedBackdrop = {
  id: "backdrops.black-hole",
  label: "Black hole",
  knobs: [...MOVING_KNOBS, ...BLACK_HOLE_KNOBS],
  variants: [
    { id: "gargantua", label: "Gargantua", knobs: GARGANTUA_KNOBS },
    { id: "warp", label: "Warp", strength: "vivid", knobs: WARP_KNOBS },
  ],
};

/** A cel-shaded sea under anime-game clouds; the pointer ripples it, the owner's activity splashes and glints. */
export const TOON_SEA_BACKDROP: SeedBackdrop = {
  id: "backdrops.toon-sea",
  label: "Toon sea",
  knobs: [...MOVING_KNOBS, ...TOON_SEA_KNOBS],
};

/** Layered silk ribbons on a stage before a faint cosmos; the owner's activity runs a shimmer along them. */
export const SILK_BACKDROP: SeedBackdrop = {
  id: "backdrops.silk",
  label: "Silk",
  knobs: [...MOVING_KNOBS, ...SILK_KNOBS],
};

/** Suspended glass octahedron and shards (DESIGN-UI.md → Floating geometry). */
export const FLOATING_GEOMETRY_BACKDROP: SeedBackdrop = {
  id: "backdrops.floating-geometry",
  label: "Floating geometry",
  knobs: [...MOVING_KNOBS, ...FLOATING_GEOMETRY_KNOBS],
};

export const GLASSHOUSE_BACKDROP: SeedBackdrop = {
  id: "backdrops.glasshouse",
  label: "Glasshouse",
  knobs: [...MOVING_KNOBS, ...Object.values(GLASSHOUSE)],
};

/** Two great orbs floating in front of a deep blue field, lit violet, pink and cream. */
export const GRADIENT_ORBS_BACKDROP: SeedBackdrop = {
  id: "backdrops.gradient-orbs",
  label: "Gradient orbs",
  knobs: [...MOVING_KNOBS, ...GRADIENT_ORBS_KNOBS],
};

/** kb's own steel wolf medallion over smoke and embers, a circle of five glyphs turning behind it; it trembles when something happens. */
export const WOLF_MEDALLION_BACKDROP: SeedBackdrop = {
  id: "backdrops.wolf-medallion",
  label: "Wolf medallion",
  knobs: [...MOVING_KNOBS, ...WOLF_MEDALLION_KNOBS],
};

/** Long-exposure light streaking across a deep navy field, gathering in a white-hot knot. */
export const LIGHT_TRAILS_BACKDROP: SeedBackdrop = {
  id: "backdrops.light-trails",
  label: "Light trails",
  knobs: [...MOVING_KNOBS, ...Object.values(LIGHT_TRAILS)],
};

/**
 * What both Astral backdrops declare: the family's speed and seed, the
 * instrument's knobs, and four compositions, one drawn a load, each made
 * for its scheme (a pin of another scheme draws it in that one's look).
 */
const ASTRAL_DECLARATION = {
  knobs: [...MOVING_KNOBS, ...ASTRAL_KNOBS],
  variants: ASTRAL_VARIANTS,
};

/** Celestial instruments in engraved metal, the four-point needle star at every scale, in a living sky. */
export const ASTRAL_BACKDROP: SeedBackdrop = {
  id: "backdrops.astral",
  label: "Astral",
  ...ASTRAL_DECLARATION,
};

/** Astral's four instruments drawn as line, in orthographic projection, moving. */
export const ASTRAL_SCHEMATIC_BACKDROP: SeedBackdrop = {
  id: "backdrops.astral-schematic",
  label: "Astral schematic",
  ...ASTRAL_DECLARATION,
};

/** A railway stop out on the water, among great rings: through each one it is an hour later. Drawn three ways. */
export const LATER_BACKDROP: SeedBackdrop = {
  id: "backdrops.later",
  label: "Later",
  knobs: [...MOVING_KNOBS, ...LATER_KNOBS],
  variants: DRAWN_VARIANTS,
};

/** A world that lies round a bright line, where down is toward the line from every side. Drawn three ways. */
export const DOWN_LINE_BACKDROP: SeedBackdrop = {
  id: "backdrops.down-line",
  label: "Down Is the Line",
  knobs: [...MOVING_KNOBS, ...LINE_KNOBS],
  variants: DRAWN_VARIANTS,
};

/** A vineyard lane painted in overlapping discs, dissolving into the page by its own spray. */
export const DISC_FIELD_BACKDROP: SeedBackdrop = {
  id: "backdrops.disc-field",
  label: "Disc field",
  knobs: [...MOVING_KNOBS, ...DISC_FIELD_KNOBS],
};

/** A painterly gouache turquoise-to-marine ocean gliding steadily beneath an aerial view. */
export const GLIDING_BACKDROP: SeedBackdrop = {
  id: "backdrops.gliding",
  label: "Gliding",
  knobs: [...MOVING_KNOBS, ...GLIDING_KNOBS],
};

/** Isolated paint comparison using the Gliding composition and its flight controls. */
export const GLIDING_PAINT_BACKDROP: SeedBackdrop = {
  id: "backdrops.gliding-paint",
  label: "Gliding · Paint study",
  knobs: [PAINT_METHOD, ...MOVING_KNOBS, ...GLIDING_KNOBS],
};

/** Konoha cyber-ramen alley: Blender-sculpted Ichiraku stall, shinobi bike, Hokage Mountain and daytime sunbeams. */
export const ICHIRAKU_BACKDROP: SeedBackdrop = {
  id: "backdrops.ichiraku",
  label: "Ichiraku",
  knobs: [...MOVING_KNOBS, ...ICHIRAKU_KNOBS],
};

export const RED_STRING_BACKDROP: SeedBackdrop = {
  id: "backdrops.red-string",
  label: "Red String of Fate",
  knobs: [...MOVING_KNOBS, ...Object.values(THREAD_KNOBS)],
  variants: [
    { id: "twilight", label: "Twilight Knot", knobs: Object.values(KNOT_KNOBS) },
    { id: "loom", label: "Celestial Loom", knobs: Object.values(LOOM_KNOBS) },
  ],
};

/** Every backdrop the family declares, in the order its options are listed. */
const BACKDROPS: readonly SeedBackdrop[] = [
  UNICORN_BACKDROP,
  GRADIENT_BACKDROP,
  SKY_BACKDROP,
  ROOST_BACKDROP,
  RAIN_RELAY_BACKDROP,
  LENS_BACKDROP,
  BLACK_HOLE_BACKDROP,
  TOON_SEA_BACKDROP,
  SILK_BACKDROP,
  FLOATING_GEOMETRY_BACKDROP,
  GRADIENT_ORBS_BACKDROP,
  GLASSHOUSE_BACKDROP,
  RED_STRING_BACKDROP,
  WOLF_MEDALLION_BACKDROP,
  LIGHT_TRAILS_BACKDROP,
  ASTRAL_BACKDROP,
  ASTRAL_SCHEMATIC_BACKDROP,
  LATER_BACKDROP,
  DOWN_LINE_BACKDROP,
  DISC_FIELD_BACKDROP,
  GLIDING_BACKDROP,
  ICHIRAKU_BACKDROP,
  GLIDING_PAINT_BACKDROP,
];

const GLASSHOUSE_SWAY = knobFieldId(
  backdropOptionId(GLASSHOUSE_BACKDROP.id),
  GLASSHOUSE.parallax.id,
);

export const backdropsExtension = defineExtension({
  name: "backdrops",
  label: "Backdrops",
  manifest: { description: "The page-head backdrops kb ships, such as Unicorn." },
  tags: ["backdrops"],
  optional: { byDefault: "on" },
  views: [viewDef(BackdropStudioView)],
  // Glasshouse named its camera's setting its own way; it has every backdrop's name for it now.
  retires: [{ from: GLASSHOUSE_SWAY, to: GLASSHOUSE_SWAY, text: "Glasshouse · Parallax" }],
  declaredOptions: [
    { kind: BACKDROP_OPTIONS, options: BACKDROPS },
    // Each backdrop's variants, derived from its key: declared once, where the backdrop is.
    { kind: BACKDROP_VARIANT_OPTIONS, options: backdropVariantOptions(BACKDROPS) },
  ],
});

/** The backdrops family's shared plugin: its declaration's, on either host. */
export function backdropsPlugin(): Plugin {
  return declarationPlugin(backdropsExtension);
}
