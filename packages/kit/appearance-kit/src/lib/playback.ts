/**
 * When a backdrop's animation runs (DESIGN-UI.md → Page-head backdrops): not
 * while the tab is hidden, the frame is scrolled out of view or the page
 * rests (`page-rest.ts`), and never while it stands still (`standsStill`).
 * It is stated here alone, so every animated backdrop pauses for the same
 * reasons, whether a script draws it (`watchPlayback`) or the page's CSS does
 * (`holdAmbient`).
 */
import { followPageRest, stirPage } from "./page-rest.ts";

/**
 * Whether a backdrop stands still: it draws its one good frame, and another
 * when something of it changes, and never runs. For either of two reasons:
 * the owner asked for reduced motion, or its GPU scene is drawn in
 * `software`: with no graphics card, the processor would draw every frame of
 * it, and the page would crawl for it.
 */
export function standsStill(reducedMotion: boolean, software: boolean): boolean {
  return reducedMotion || software;
}

export interface PlaybackWatch {
  /** Whether the animation should be running now. */
  readonly playing: () => boolean;
  readonly dispose: () => void;
}

/** Hear `element` given another size than it had; the size it is first seen at is none. */
function watchSize(element: Element, onChange: () => void): () => void {
  let seen: DOMRectReadOnly | null = null;
  const observer = new ResizeObserver(([entry]) => {
    const size = entry?.contentRect ?? null;
    const changed =
      seen !== null && size !== null && (size.width !== seen.width || size.height !== seen.height);
    seen = size;
    if (changed) onChange();
  });
  observer.observe(element);
  return () => observer.disconnect();
}

/**
 * Watch `element` for the reasons to pause; `onChange` hears every change of
 * whether the animation should run, and is not called for a change that
 * leaves the answer as it was. An element given another size is drawn again,
 * so that stirs the page, whatever resized it. `software` is asked each time,
 * since who draws a scene is known once it has a context. A scene on a stage
 * stands still by itself (`StageOptions.still`, which its mount hands
 * `standsStill`), so its host leaves both out and hands the scene host this
 * watch as it is.
 */
export function watchPlayback(
  element: Element,
  onChange: (playing: boolean) => void,
  reducedMotion = false,
  software: () => boolean = () => false,
): PlaybackWatch {
  let visible = true;
  let last: boolean | null = null;
  const update = () => {
    const now = playing();
    if (now === last) return;
    last = now;
    onChange(now);
  };
  const rest = followPageRest(update);
  const unwatchSize = watchSize(element, stirPage);
  const playing = () =>
    !standsStill(reducedMotion, software()) && !document.hidden && visible && !rest.resting();
  const observer = new IntersectionObserver(([entry]) => {
    visible = entry?.isIntersecting === true;
    update();
  });
  observer.observe(element);
  document.addEventListener("visibilitychange", update);
  return {
    playing,
    dispose: () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", update);
      unwatchSize();
      rest.stop();
    },
  };
}

/**
 * Hold the ambient loops a sheet runs inside `element` for the same reasons.
 * A loop says it is one with
 * `animation-play-state: var(--kb-ambient-play, running)`: it is paused where
 * it is, on its one clock, and goes on from there. A passing gesture says
 * nothing, so none is ever left half drawn. A ref: it answers its own end.
 */
export function holdAmbient(element: HTMLElement | null): (() => void) | undefined {
  if (element === null) return undefined;
  return watchPlayback(element, (playing) => {
    element.style.setProperty("--kb-ambient-play", playing ? "running" : "paused");
  }).dispose;
}
