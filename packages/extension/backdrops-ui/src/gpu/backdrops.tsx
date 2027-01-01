import { keptLoad, ViewErrorBoundary } from "@kb/ui-sdk";
import type { BackdropProps } from "@kb/appearance-kit";
import type { GpuSceneId } from "./scenes";
import GpuBackdrop from "./gpu-backdrop";
import { GpuHostElement } from "./host-element";

/** One load per scene, shared by the head and its samples. Only code lives beyond a mount. */
function gpuBackdrop(id: GpuSceneId) {
  const scene = keptLoad(async () => {
    const { SCENES } = await import("./scenes");
    return SCENES[id]();
  });
  return (props: BackdropProps) => {
    return (
      <ViewErrorBoundary fallback={<GpuHostElement state="unavailable" />}>
        <GpuBackdrop scene={scene} backdrop={props} />
      </ViewErrorBoundary>
    );
  };
}

/** The dark star in the nebula (`lens/`). */
export const LensBackdrop = gpuBackdrop("lens");

/** A black hole, Gargantua or Warp, one look a load (`black-hole/`). */
export const BlackHoleBackdrop = gpuBackdrop("blackHole");

/** The cel-shaded sea under anime clouds (`toon-sea/`). */
export const ToonSeaBackdrop = gpuBackdrop("toonSea");

/** Layered silk on a stage before a faint cosmos (`silk/`). */
export const SilkBackdrop = gpuBackdrop("silk");

/** Suspended glass octahedron and shards (DESIGN-UI.md → Floating geometry). */
export const FloatingGeometryBackdrop = gpuBackdrop("floatingGeometry");

export const GlasshouseBackdrop = gpuBackdrop("glasshouse");

/** Two great orbs floating in front of a deep blue field (`orbs/`). */
export const GradientOrbsBackdrop = gpuBackdrop("gradientOrbs");

/** kb's steel wolf medallion over smoke and embers, trembling when something happens (`medallion/`). */
export const WolfMedallionBackdrop = gpuBackdrop("wolfMedallion");

/** A vineyard lane painted in overlapping discs, dissolving into the page (`disc-field/`). */
export const DiscFieldBackdrop = gpuBackdrop("discField");

/** A long exposure of light, gathering in a burn and parting blue and gold (`light-trails/`). */
export const LightTrailsBackdrop = gpuBackdrop("lightTrails");

/** Celestial instruments in engraved metal in a living sky, one composition a load (`astral/`). */
export const AstralBackdrop = gpuBackdrop("astral");

/** Astral's instruments drawn as line, one composition a load (`astral-schematic/`). */
export const AstralSchematicBackdrop = gpuBackdrop("astralSchematic");

/** A railway stop on the water among rings, an hour later through each (`later/`). */
export const LaterBackdrop = gpuBackdrop("later");

/** Two lands round one bright line, where down is toward it from every side (`down-line/`). */
export const DownLineBackdrop = gpuBackdrop("down-line");

export const RainRelayBackdrop = gpuBackdrop("rainRelay");
/** A painterly gouache turquoise-to-marine ocean gliding steadily beneath an aerial view (`gliding/`). */
export const GlidingBackdrop = gpuBackdrop("gliding");

/** Konoha cyber-ramen alley: Ichiraku stall, shinobi bike, Hokage Mountain and daytime sunbeams (`ichiraku/`). */
export const IchirakuBackdrop = gpuBackdrop("ichiraku");

export const GlidingPaintBackdrop = gpuBackdrop("glidingPaint");

export const RedStringBackdrop = gpuBackdrop("redString");
