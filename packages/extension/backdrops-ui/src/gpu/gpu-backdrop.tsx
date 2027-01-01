/**
 * The GPU backdrops' React host (DESIGN-UI.md → Page-head backdrops → GPU
 * scenes): it mounts a backdrop's scene through the scene host
 * (`@kb/scene`'s `attachScene`), keeps it given the page (the palette from
 * the tokens and the head's colour, the strength's opacity, the owner's
 * activity) and runs it only while it may play: not in a hidden tab, scrolled
 * out of view or on a page at rest (`watchPlayback`), and still under reduced
 * motion.
 * A machine that cannot start it gets the wash instead.
 *
 * The host stays mounted while its scene loads. Suspending the host here
 * would gate the scene's start on React revealing the boundary.
 */
import { type RefObject, useCallback, useContext, useEffect, useRef, useState } from "react";
import { SEED_KNOB } from "@kb/backdrops";
import { knobValue } from "@kb/model";
import { attachScene } from "@kb/scene";
import {
  HeldStill,
  type keptLoad,
  logWarn,
  readTiming,
  useAppearance,
  useLoadSeed,
  useReducedMotion,
  type Appearance,
} from "@kb/ui-sdk";
import { stirPage, watchPlayback, type BackdropProps } from "@kb/appearance-kit";
import { backdropSeed } from "../scene/seed";
import { readStagePalette } from "../scene/tokens";
import { useTellOwner } from "../scene/owner";
import { TintBackdrop } from "../tint-backdrop";
import type { ContentBox } from "./framing";
import { GpuHostElement, type SceneState } from "./host-element";
import { inTurn } from "./sample-turns";
import type { GpuBackdropInit, GpuBackdropMount, GpuBackdropScene, GpuLook } from "./gpu-scene";

/**
 * Where the head's content lies across the backdrop's frame (`BackdropFrame`,
 * `data-backdrop`), in the frame's own CSS pixels: the part of the frame its
 * holder covers. A frame bounded to the content is all content; one that
 * spans the scroll region holds the content somewhere inside it.
 */
function contentOf(el: HTMLElement): ContentBox {
  const frame = el.closest<HTMLElement>("[data-backdrop]");
  const holder = frame?.parentElement;
  if (!frame || !holder || frame.offsetWidth === 0) return { left: 0, width: el.clientWidth };
  const box = frame.getBoundingClientRect();
  const held = holder.getBoundingClientRect();
  // A card scales its frame: rectangles are in the page's pixels, the scene in the frame's.
  const scale = box.width / frame.offsetWidth;
  const left = Math.max(0, (held.left - box.left) / scale);
  const right = Math.min(frame.offsetWidth, (held.right - box.left) / scale);
  return right > left ? { left, width: right - left } : { left: 0, width: frame.offsetWidth };
}

/**
 * Follow the content from the moment the scene can take a measurement.
 * The frame can move without resizing: useBreakoutShift writes its offset
 * to the frame's style, possibly after the size observers have run.
 */
function watchContent(el: HTMLElement, scene: GpuBackdropScene): () => void {
  const frame = el.closest<HTMLElement>("[data-backdrop]");
  const holder = frame?.parentElement;
  if (!frame || !holder) return () => undefined;
  const measure = () => {
    if (scene.setContent(contentOf(el))) stirPage();
  };
  const size = new ResizeObserver(measure);
  size.observe(frame);
  size.observe(holder);
  const position = new window.MutationObserver(measure);
  position.observe(frame, { attributes: true, attributeFilter: ["style"] });
  measure();
  return () => {
    size.disconnect();
    position.disconnect();
  };
}

/** What a scene mounted later starts from: the page as it is now. */
interface Latest {
  editing: boolean;
  reducedMotion: boolean;
}

/** The init a scene mounted now in `el` starts from. */
function initNow(
  el: HTMLElement,
  look: GpuLook,
  { reducedMotion }: Latest,
  given: Pick<GpuBackdropInit, "pointer" | "budget" | "seed" | "stillSeed" | "beforeFirstFrame">,
): GpuBackdropInit {
  return { ...look, ...given, reducedMotion, timing: readTiming(), content: contentOf(el) };
}

/**
 * Keep the scene given the page's look (`GpuLook`): the palette from the
 * tokens and the head's colour, the scheme, the strength's opacity, the
 * direction, the art, the variant and the knobs, each change reaching the
 * scene already mounted (`setLook`), and the latest kept for a later mount.
 */
function useLook(
  mounted: RefObject<GpuBackdropScene | null>,
  { color, opacity, direction, art, variant, knobs }: BackdropProps,
  appearance: Appearance,
): RefObject<GpuLook | null> {
  const latest = useRef<GpuLook | null>(null);
  useEffect(() => {
    const look: GpuLook = {
      palette: readStagePalette(color),
      dark: appearance.dark,
      presence: opacity,
      direction,
      art,
      variant,
      knobs,
    };
    latest.current = look;
    mounted.current?.setLook(look);
  }, [mounted, appearance, art, color, direction, opacity, variant, knobs]);
  return latest;
}

export default function GpuBackdrop({
  scene,
  backdrop,
}: {
  scene: ReturnType<typeof keptLoad<GpuBackdropMount>>;
  backdrop: BackdropProps;
}) {
  const host = useRef<HTMLDivElement>(null);
  const mounted = useRef<GpuBackdropScene | null>(null);
  const appearance = useAppearance();
  const reducedMotion = useReducedMotion();
  // A sample's scene starts in its turn, a page head's at once (`inTurn`).
  const sample = useContext(HeldStill);
  const { color, opacity, activity, node, pointer, budget, knobs } = backdrop;
  // A pinned seed is a composition of its own: a new pin mounts the scene again.
  const pinned = knobValue(knobs, SEED_KNOB);
  const load = useLoadSeed();
  const [state, setState] = useState<SceneState | Error>("loading");
  const nodeId = node?.id;
  const { editing } = activity;
  // A load mounts its scene once: a change of look, motion or editing reaches
  // the scene it mounted, and never mounts another (only another backdrop does).
  const latest = useRef<Latest>({ editing, reducedMotion });
  const looked = useLook(mounted, backdrop, appearance);

  useEffect(() => {
    latest.current.reducedMotion = reducedMotion;
    mounted.current?.setReducedMotion(reducedMotion);
  }, [reducedMotion]);

  useEffect(() => {
    const el = host.current;
    const look = looked.current;
    if (el === null || look === null) return undefined;
    setState("loading");
    const turn = new AbortController();
    const start = async (beforeFirstFrame?: () => Promise<void>) => {
      const mount = await scene.load();
      // Gone while its scene loaded: nothing is mounted to be disposed.
      turn.signal.throwIfAborted();
      const seed = backdropSeed(load, false, pinned);
      const stillSeed = backdropSeed(load, true, pinned);
      return mount(
        el,
        initNow(el, look, latest.current, { pointer, budget, seed, stillSeed, beforeFirstFrame }),
      );
    };
    const pending = sample ? inTurn(start, turn.signal) : start();
    let unwatch: (() => void) | undefined;
    const detach = attachScene(
      el,
      pending,
      {
        onReady: (made) => {
          mounted.current = made;
          unwatch = watchContent(el, made);
          // The page may have changed while the scene loaded.
          if (looked.current !== null && looked.current !== look) made.setLook(looked.current);
          made.setReducedMotion(latest.current.reducedMotion);
          made.setEditing(latest.current.editing);
          stirPage();
          setState("ready");
        },
        onError: (error) => {
          // A missing chunk belongs to the retry boundary. GPU failures get the wash.
          if (scene.current() === null) {
            setState(error);
            return;
          }
          setState("unavailable");
          logWarn("header backdrop", error);
        },
      },
      watchPlayback,
    );
    return () => {
      turn.abort();
      unwatch?.();
      detach();
      mounted.current = null;
    };
  }, [scene, pointer, budget, load, pinned, looked, sample]);

  useEffect(() => {
    latest.current.editing = editing;
  }, [editing]);
  const hears = useCallback(() => mounted.current, []);
  useTellOwner(hears, activity, nodeId);

  if (state instanceof Error) throw state;
  return (
    <>
      {/* The wash is the fallback, never a placeholder: a load's one change is the scene's fade-in. */}
      {state === "unavailable" ? <TintBackdrop color={color} opacity={opacity} /> : null}
      <GpuHostElement ref={host} state={state} />
    </>
  );
}
