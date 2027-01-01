/**
 * `mountBackdrop`: the one way a GPU backdrop becomes a scene (DESIGN-UI.md
 * → Page-head backdrops → GPU scenes), on the scene kit's stage
 * (`mountScene`, Lab principle P4) as the lab's studies are.
 *
 * A backdrop supplies what is its own: its shader, what a frame does, its two
 * compositions (`framing.ts`) and how it spends quality. What every one of
 * them shares is here, once:
 *
 * - **The page's frame.** The shoulder tone curve and a side feather, so the
 *   ground meets the page around the frame to the level; the lens (a little
 *   aberration, a streak, grain); presence, the strength's opacity times the
 *   composition's, as how far the scene rises out of its ground.
 * - **The owner.** The declared pointer, polled each frame, and the activity
 *   (typing, a write, a move to another page) as the 2D scenes' eased
 *   signals (`../scene/reactions`). Input is an impulse into a running
 *   scene, never a restart: a backdrop reads `reactions.impulse` (every
 *   write, keystrokes gently, merged and throttled) or `reactions.stir` (the
 *   same without typing's share) in its frame. A scene is mounted once for
 *   its head: its clock (`clock`) only moves forward.
 * - **Whether it moves.** It stands still by the rule of every backdrop
 *   (`standsStill`), which the stage asks once it knows who draws it; the
 *   scene is built as the stage says, its still's seed with it.
 * - **Its cost.** The frame meter (`meterFrames`, `@kb/ui-sdk`) over the GPU's own
 *   time where the backend reports it (`gpuMs`), against the budget its
 *   contribution declares (`Backdrop.budget`), else over the frame
 *   interval; over budget, quality steps down and the backdrop spends less.
 *   The canvas carries what it measured (`data-gpu-ms`, `data-quality`) and
 *   its clock (`data-clock`).
 *
 * This module imports three (through `@kb/scene-gpu`), so only the GPU
 * scene registry’s lazy imports reach it (`scenes.ts`).
 */
import { SPEED_KNOB } from "@kb/backdrops";
import { knobValue, type KnobValues } from "@kb/model";
import type { BackdropDirection } from "@kb/appearance";
import type { SceneHandle, ScenePalette } from "@kb/scene";
import { mountScene, type SceneStage, type StageOptions, type TslNode } from "@kb/scene-gpu";
import { meterFrames, standsStill, type PointerSource } from "@kb/appearance-kit";
import type { BackdropBudget, Timing } from "@kb/ui-sdk";
import { sceneClock } from "../scene/clock";
import { startReactions, type PageEventKind, type Reactions } from "../scene/reactions";
import { anchorIn, framingAt, type Anchor, type Composition, type ContentBox } from "./framing";

/** What the page says about how a backdrop paints. */
export interface GpuLook {
  readonly palette: ScenePalette;
  readonly dark: boolean;
  /** The head's opacity at the chosen strength. */
  readonly presence: number;
  readonly direction: BackdropDirection;
  /** The URL of the art to draw in place of the scene's own (`BackdropProps.art`, read by `loadBackdropArt`); null, its own. */
  readonly art: string | null;
  /** The variant this load shows (`BackdropProps.variant`), by its local id; null for a backdrop with none. */
  readonly variant: string | null;
  /** Its knobs' values now (`BackdropProps.knobs`): a scene reads its own by the knob (`knobValue`). */
  readonly knobs: KnobValues;
}

export interface GpuBackdropInit extends GpuLook {
  /** Whether reduced motion is asked for; its build is told whether its stage stands still. */
  readonly reducedMotion: boolean;
  readonly timing: Timing;
  /** This mount's seed (`backdropSeed`); its build is told the still's where its stage stands still. */
  readonly seed: number;
  /** The seed of its still. */
  readonly stillSeed: number;
  readonly pointer: PointerSource;
  /** Where the head's content lies across the frame as it mounts. */
  readonly content: ContentBox;
  /** GPU time it may take a frame (`Backdrop.budget`). */
  readonly budget: BackdropBudget;
  /** A sample yields the page its turn after the assets arrive, before compiling. */
  readonly beforeFirstFrame?: () => Promise<void>;
}

/** A mounted GPU backdrop, as its React host drives it. */
export interface GpuBackdropScene extends SceneHandle {
  readonly setLook: (look: GpuLook) => void;
  /** A write landed (a keystroke while editing): an impulse, merged into the one under way. */
  readonly write: () => void;
  readonly navigate: () => void;
  /** Something happened on the page (`Reactions.notice`). */
  readonly notice: (kind: PageEventKind) => void;
  readonly setEditing: (editing: boolean) => void;
  /** The hero follows the content across the frame. True if its box changed. */
  readonly setContent: (content: ContentBox) => boolean;
  /** Seconds the scene has run since it mounted: it never goes back. */
  readonly clock: () => number;
}

export type GpuBackdropMount = (
  host: HTMLElement,
  init: GpuBackdropInit,
) => Promise<GpuBackdropScene>;

/**
 * The page's ground as a backdrop's shader paints with it. A dark page's
 * scene is light over `ground`, and the curve rolls its highlights off; a
 * light page's picture is composed in the page's own terms (`page` times a
 * shade) and goes through `paint`, or the curve washes it to white.
 */
export interface Grounds {
  readonly ground: TslNode<"vec3">;
  readonly page: TslNode<"vec3">;
  readonly paint: (shown: TslNode<"vec3">) => TslNode<"vec3">;
}

export const groundsOf = (stage: SceneStage): Grounds => ({
  ground: stage.ground,
  page: stage.colors.ground,
  paint: stage.paint,
});

/**
 * How a scene that is light on a dark page and ink on a light one meets each:
 * light blooms by `bloom` and fades into the ground as light adds; ink keeps
 * its depth at any strength, so it fades in display values, and nothing
 * blooms, or the white page would, a veil over the whole picture.
 */
export function lightOrInk(
  stage: Pick<SceneStage, "setFadeSpace" | "setBloom">,
  { dark }: Pick<GpuLook, "dark">,
  bloom: number,
) {
  stage.setBloom(dark ? bloom : 0);
  stage.setFadeSpace(dark ? "linear" : "display");
}

/** The frame as a backdrop lays itself out in it. */
export interface BackdropLayout {
  /** CSS pixels. */
  readonly width: number;
  readonly height: number;
  /** 1 at full detail, down to `MIN_QUALITY` while frames run over budget. */
  readonly quality: number;
  /** Where the hero stands, from the composition for this width and the content (`framing.ts`). */
  readonly anchor: Anchor;
  /** Where the head's content lies, CSS pixels from the frame's left: its text is there. */
  readonly content: ContentBox;
}

export interface BackdropParts {
  /** Its panel and its wide composition (`framing.ts`). */
  readonly panel: Composition;
  readonly wide: Composition;
  /** Advance by `dt` seconds (0 under reduced motion) and draw what it draws offscreen. */
  readonly frame: (dt: number, reactions: Reactions) => void;
  /**
   * Lay out for a new size or quality, and say where the hero was drawn, in
   * frame units (`Anchor`): from its anchor, and moved or made smaller only
   * where the frame obliged. Null for a field with no one hero.
   */
  readonly layout: (layout: BackdropLayout) => Anchor | null;
  readonly setLook: (look: GpuLook) => void;
  /**
   * Something happened on the page, which the frame reads (`Reactions.noticed`). A scene whose still
   * shows it asks the stage for that frame; one that shows it only as it moves leaves this out.
   */
  readonly noticed?: () => void;
  /** Release what the stage's scene traversal does not reach. */
  readonly dispose: () => void;
  /** What it needs before its first frame is shown (`SceneParts.ready`). */
  readonly ready?: Promise<unknown>;
}

/**
 * The stage a backdrop asks for beyond the kit's shared frame: its bloom and lens, its projection (a 40° perspective
 * unless it asks for another, as a flat technical drawing asks for an
 * orthographic one), how near and how far it sees, its depth of field if it has one, and how its frame fades into the
 * page: a painted, high-key scene fades as a CSS mask would (`fadeSpace`),
 * and one whose subject reaches low in the frame (a sea under its horizon)
 * may fade later than the frame's own (`FRAME_FEATHER`).
 */
export type BackdropStageOptions = Pick<
  StageOptions,
  "bloom" | "lens" | "fadeSpace" | "feather" | "focus" | "finish" | "near" | "far"
> &
  Partial<Pick<StageOptions, "projection">>;

/** How the frame's sides, top and bottom fade into the page's ground (shares of the frame). */
const FRAME_FEATHER = { sides: 0.12, top: 0.08, bottom: 0.5 } as const;

const MIN_QUALITY = 0.4;

/**
 * What a spec reads to see the hero hold its place and size whatever the
 * width (`data-hero`): heights right of the content's centre, heights up
 * from the frame's middle, and its scale.
 */
function reportHero(
  canvas: HTMLCanvasElement,
  hero: Anchor | null,
  { width, height, content }: Pick<BackdropLayout, "width" | "height" | "content">,
) {
  const centre = (content.left + content.width / 2 - width / 2) / height;
  if (hero === null) delete canvas.dataset.hero;
  else
    canvas.dataset.hero = [hero.x - centre, hero.y, hero.scale].map((v) => v.toFixed(3)).join(" ");
}

export async function mountBackdrop(
  host: HTMLElement,
  init: GpuBackdropInit,
  options: BackdropStageOptions,
  build: (stage: SceneStage, init: GpuBackdropInit) => BackdropParts,
): Promise<GpuBackdropScene> {
  const reactions = startReactions();
  let look: GpuLook = init;
  let width = 0;
  let height = 0;
  let content = init.content;
  // The scene's time at the owner's speed; the reactions and the meter keep the frame's own.
  const clock = sceneClock(knobValue(init.knobs, SPEED_KNOB));

  const { stage, parts, handle } = await mountScene(
    host,
    {
      ...options,
      projection: options.projection ?? { kind: "perspective", fov: 40 },
      palette: init.palette,
      timing: init.timing,
      reducedMotion: init.reducedMotion,
      still: standsStill,
      toneMapping: "shoulder",
      // GAP [[01M5STYVFCKQ7TZ8XBSGSRHRH9]] an opaque frame feathered to the flat ground, no alpha mode
      feather: options.feather ?? FRAME_FEATHER,
      gpuTiming: true,
    },
    (on) => {
      const still = on.reduced();
      const seed = still ? init.stillSeed : init.seed;
      const backdrop = build(on, { ...init, reducedMotion: still, seed });
      // Its first frame is already the page's look.
      backdrop.setLook(init);
      const canvas = on.renderer.domElement;
      canvas.dataset.backend = on.backend;
      const meter = meterFrames(canvas, init.budget, { floor: MIN_QUALITY });
      const relayout = () => {
        if (width < 2 || height < 2) return;
        const composition = framingAt(width, backdrop.panel, backdrop.wide);
        on.setPresence(look.presence * composition.presence);
        const anchor = anchorIn(composition, { width, height }, content);
        const hero = backdrop.layout({ width, height, quality: meter.quality(), anchor, content });
        reportHero(canvas, hero, { width, height, content });
      };
      const measure = (dt: number) => {
        const gpu = on.gpuMs();
        const lowered =
          gpu === null ? meter.record(dt * 1000, "interval") : meter.record(gpu, "gpu");
        // Lower detail while frames run over budget: the scene's cost to hold, not the page's to pay.
        if (lowered) relayout();
      };
      return {
        backdrop,
        relayout,
        frame: (dt: number) => {
          // The meter reads the previous frame. A quality change can resize
          // and clear a target, so lay out before drawing any pass the stage
          // will sample this frame.
          if (dt > 0) measure(dt);
          const at = init.pointer.now();
          if (at === null) reactions.clearPointer();
          else reactions.setPointer(at.x, at.y);
          reactions.update(dt);
          const moved = clock.advance(dt);
          // What a spec reads to see the scene carry on (`clock`), never start over.
          canvas.dataset.clock = clock.elapsed().toFixed(3);
          backdrop.frame(moved, reactions);
          return true;
        },
        resize: (w: number, h: number) => {
          width = w;
          height = h;
          relayout();
        },
        dispose: backdrop.dispose,
        ready: Promise.resolve(backdrop.ready).then(init.beforeFirstFrame),
      };
    },
  );
  const { backdrop, relayout } = parts;
  const setLook = (next: GpuLook) => {
    look = next;
    clock.setSpeed(knobValue(next.knobs, SPEED_KNOB));
    stage.setPalette(next.palette);
    backdrop.setLook(next);
    relayout();
  };

  return {
    ...handle,
    setLook,
    // What passes shows in the frames a moving scene goes on drawing; a still has none to show it in,
    // but for what its scene holds in one (`noticed`).
    write: reactions.write,
    navigate: reactions.navigate,
    setEditing: reactions.setEditing,
    notice: (kind) => {
      reactions.notice(kind);
      backdrop.noticed?.();
    },
    setContent: (next) => {
      if (next.left === content.left && next.width === content.width) return false;
      content = next;
      relayout();
      stage.invalidate();
      return true;
    },
    clock: () => clock.elapsed(),
  };
}
