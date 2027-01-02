import type { GpuBackdropMount } from "./gpu-scene";

/** Each GPU backdrop's scene, behind the second lazy boundary. */
export const SCENES = {
  rainRelay: () => import("../relay/relay-scene").then((m) => m.mountRelay),
  lens: () => import("../lens/lens-scene").then((m) => m.mountLens),
  blackHole: () => import("../black-hole/black-hole-scene").then((m) => m.mountBlackHole),
  toonSea: () => import("../toon-sea/toon-sea-scene").then((m) => m.mountToonSea),
  silk: () => import("../silk/silk-scene").then((m) => m.mountSilk),
  floatingGeometry: () =>
    import("../floating-geometry/floating-geometry-scene").then((m) => m.mountFloatingGeometry),
  glasshouse: () => import("../glasshouse/glasshouse-scene").then((m) => m.mountGlasshouse),
  gradientOrbs: () => import("../orbs/orbs-scene").then((m) => m.mountGradientOrbs),
  redString: () => import("../red-string/scene").then((m) => m.mountRedString),
  wolfMedallion: () => import("../medallion/medallion-scene").then((m) => m.mountWolfMedallion),
  lightTrails: () => import("../light-trails/light-trails-scene").then((m) => m.mountLightTrails),
  astral: () => import("../astral/astral-scene").then((m) => m.mountAstral),
  astralSchematic: () =>
    import("../astral-schematic/schematic-scene").then((m) => m.mountAstralSchematic),
  later: () => import("../later/later-scene").then((m) => m.mountLater),
  "down-line": () => import("../down-line/line-scene").then((m) => m.mountLine),
  discField: () => import("../disc-field/disc-field-scene").then((m) => m.mountDiscField),
  glidingPaint: () => import("../gliding/paint-study").then((m) => m.mountPaintStudy),
  gliding: () => import("../gliding/gliding-scene").then((m) => m.mountGliding),
  ichiraku: () => import("../ichiraku/ichiraku-scene").then((m) => m.mountIchiraku),
} satisfies Record<string, () => Promise<GpuBackdropMount>>;

export type GpuSceneId = keyof typeof SCENES;
