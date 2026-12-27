/**
 * Whether the page rests (DESIGN-UI.md → Page-head backdrops → A page at
 * rest): nothing has stirred it for `REST_AFTER_MS`. One clock for the
 * page, however many follow it. A stir writes down the time and nothing
 * more, and one timer, set again only when it runs out early, looks at that
 * time; so a pointer that moves all day costs a stretch one timer, and a page
 * at rest has none.
 */
import { useEffect, useRef } from "react";

/** How long after the last thing that stirred it a page rests. */
export const REST_AFTER_MS = 30_000;

/**
 * What a person does on the page (a finger's press is a pointer's, and its
 * drag a `touchmove` once the browser scrolls by it), and its window being
 * given another size, at which what it shows is drawn again.
 */
const STIRS = [
  "pointermove",
  "pointerdown",
  "keydown",
  "wheel",
  "touchmove",
  "scroll",
  "resize",
] as const;

/** Heard before anything can stop it, and never waited for by a scroll. */
const HEARD = { capture: true, passive: true } as const;

const followers = new Set<() => void>();
let stirredAt = 0;
let resting = false;
let timer: ReturnType<typeof setTimeout> | undefined;
let stopHearing: (() => void) | null = null;

function turn(rests: boolean): void {
  resting = rests;
  for (const tell of followers) tell();
}

function look(): void {
  const left = stirredAt + REST_AFTER_MS - performance.now();
  timer = left > 0 ? setTimeout(look, Math.ceil(left)) : undefined;
  if (timer === undefined) turn(true);
}

/**
 * Something happened on the page: it is awake, and rests `REST_AFTER_MS`
 * from now. What a person does is heard here; what the page itself knows of
 * (its activity, a look that changed, a scene that has arrived) is told.
 */
export function stirPage(): void {
  stirredAt = performance.now();
  if (!resting) return;
  timer = setTimeout(look, REST_AFTER_MS);
  turn(false);
}

/**
 * Stir the page each time one of `told` is another than it was: what the
 * page tells the art it draws, which shows it by moving.
 */
export function useStirs(told: readonly unknown[]): void {
  const seen = useRef(told);
  useEffect(() => {
    if (told.every((value, at) => Object.is(value, seen.current[at]))) return;
    seen.current = told;
    stirPage();
  });
}

/** Hear what stirs the page: a person's hand, and its tab being shown again. */
function hear(): () => void {
  const view = window;
  const page = view.document;
  const shown = () => {
    if (!page.hidden) stirPage();
  };
  for (const stir of STIRS) view.addEventListener(stir, stirPage, HEARD);
  page.addEventListener("visibilitychange", shown);
  return () => {
    for (const stir of STIRS) view.removeEventListener(stir, stirPage, HEARD);
    page.removeEventListener("visibilitychange", shown);
  };
}

export interface PageRest {
  /** Whether the page rests now. */
  readonly resting: () => boolean;
  readonly stop: () => void;
}

/**
 * Follow the page's rest until stopped; `onTurn` hears it begin and end.
 * What starts to follow is new on the page, so it stirs it. Nothing is heard
 * and no timer runs while nobody follows.
 */
export function followPageRest(onTurn: () => void): PageRest {
  if (followers.size === 0) {
    stopHearing = hear();
    timer = setTimeout(look, REST_AFTER_MS);
  }
  stirPage();
  followers.add(onTurn);
  return {
    resting: () => resting,
    stop: () => {
      if (!followers.delete(onTurn) || followers.size > 0) return;
      stopHearing?.();
      stopHearing = null;
      clearTimeout(timer);
      timer = undefined;
      resting = false;
    },
  };
}
