/**
 * The GPU backdrops as the plugin contributes them: each is the GPU host
 * (`gpu-backdrop.tsx`) behind `lazy()`, the first of its two lazy
 * boundaries. While it loads, the host's element stands in, empty and
 * `loading` (`host-element.tsx`), so a frame shows from its first render
 * that the GPU host draws it. Nothing is painted meanwhile: the wash is only
 * the fallback of a machine that cannot start the scene.
 */
import { lazy, LazyPart } from "@kb/ui-sdk";
import type { BackdropProps } from "@kb/appearance-kit";
import type { GpuSceneId } from "./gpu-backdrop";
import { GpuHostElement } from "./host-element";

const GpuBackdrop = lazy(() => import("./gpu-backdrop"));

function GpuBackdropHost({ scene, backdrop }: { scene: GpuSceneId; backdrop: BackdropProps }) {
  return (
    <LazyPart fallback={<GpuHostElement state="loading" />}>
      <GpuBackdrop scene={scene} backdrop={backdrop} />
    </LazyPart>
  );
}

/** The dark star in the nebula (`lens/`). */
export function LensBackdrop(props: BackdropProps) {
  return <GpuBackdropHost scene="lens" backdrop={props} />;
}

/** A black hole, Gargantua or Warp, one look a load (`black-hole/`). */
export function BlackHoleBackdrop(props: BackdropProps) {
  return <GpuBackdropHost scene="blackHole" backdrop={props} />;
}

/** The cel-shaded sea under anime clouds (`toon-sea/`). */
export function ToonSeaBackdrop(props: BackdropProps) {
  return <GpuBackdropHost scene="toonSea" backdrop={props} />;
}

/** Layered silk on a stage before a faint cosmos (`silk/`). */
export function SilkBackdrop(props: BackdropProps) {
  return <GpuBackdropHost scene="silk" backdrop={props} />;
}

/** Suspended glass octahedron and shards (DESIGN-UI.md → Floating geometry). */
export function FloatingGeometryBackdrop(props: BackdropProps) {
  return <GpuBackdropHost scene="floatingGeometry" backdrop={props} />;
}

export function GlasshouseBackdrop(props: BackdropProps) {
  return <GpuBackdropHost scene="glasshouse" backdrop={props} />;
}

/** Two great orbs floating in front of a deep blue field (`orbs/`). */
export function GradientOrbsBackdrop(props: BackdropProps) {
  return <GpuBackdropHost scene="gradientOrbs" backdrop={props} />;
}

/** kb's steel wolf medallion over smoke and embers, trembling when something happens (`medallion/`). */
export function WolfMedallionBackdrop(props: BackdropProps) {
  return <GpuBackdropHost scene="wolfMedallion" backdrop={props} />;
}

/** A vineyard lane painted in overlapping discs, dissolving into the page (`disc-field/`). */
export function DiscFieldBackdrop(props: BackdropProps) {
  return <GpuBackdropHost scene="discField" backdrop={props} />;
}

/** A long exposure of light, gathering in a burn and parting blue and gold (`light-trails/`). */
export function LightTrailsBackdrop(props: BackdropProps) {
  return <GpuBackdropHost scene="lightTrails" backdrop={props} />;
}

/** Celestial instruments in engraved metal in a living sky, one composition a load (`astral/`). */
export function AstralBackdrop(props: BackdropProps) {
  return <GpuBackdropHost scene="astral" backdrop={props} />;
}

/** Astral's instruments drawn as line, one composition a load (`astral-schematic/`). */
export function AstralSchematicBackdrop(props: BackdropProps) {
  return <GpuBackdropHost scene="astralSchematic" backdrop={props} />;
}

/** A railway stop on the water among rings, an hour later through each (`later/`). */
export function LaterBackdrop(props: BackdropProps) {
  return <GpuBackdropHost scene="later" backdrop={props} />;
}

export function RainRelayBackdrop(props: BackdropProps) {
  return <GpuBackdropHost scene="rainRelay" backdrop={props} />;
}
/** A painterly gouache turquoise-to-marine ocean gliding steadily beneath an aerial view (`gliding/`). */
export function GlidingBackdrop(props: BackdropProps) {
  return <GpuBackdropHost scene="gliding" backdrop={props} />;
}

/** Konoha cyber-ramen alley: Ichiraku stall, shinobi bike, Hokage Mountain and daytime sunbeams (`ichiraku/`). */
export function IchirakuBackdrop(props: BackdropProps) {
  return <GpuBackdropHost scene="ichiraku" backdrop={props} />;
}

export function GlidingPaintBackdrop(props: BackdropProps) {
  return <GpuBackdropHost scene="glidingPaint" backdrop={props} />;
}

export function RedStringBackdrop(props: BackdropProps) {
  return <GpuBackdropHost scene="redString" backdrop={props} />;
}
