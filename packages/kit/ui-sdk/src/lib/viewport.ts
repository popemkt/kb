import { useLayoutEffect, useState, useSyncExternalStore } from "react";

/** One question about the screen, as a media query: its answer now, and a hook that follows it. */
function screenQuestion(media: string): {
  readonly now: () => boolean;
  readonly use: () => boolean;
} {
  const query = (): MediaQueryList | null =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia(media)
      : null;
  const subscribe = (onChange: () => void) => {
    const asked = query();
    asked?.addEventListener("change", onChange);
    return () => asked?.removeEventListener("change", onChange);
  };
  const now = () => query()?.matches === true;
  return { now, use: () => useSyncExternalStore(subscribe, now, () => false) };
}

/**
 * Below this width the sidebar cannot sit beside the page without pushing it
 * into a sideways scroll, so it floats over the page instead. It matches
 * Tailwind's `md` breakpoint, which the sidebar's `max-md:` classes use.
 */
const narrow = screenQuestion("(max-width: 767.98px)");

/** True while the viewport is narrower than the sidebar's docking breakpoint. */
export function useNarrowViewport(): boolean {
  return narrow.use();
}

const hoverless = screenQuestion("(hover: none)");

/**
 * Whether nothing hovers here: the device's main pointer is a finger. What a
 * mouse finds by hovering, and what a keyboard does by a chord, then needs a
 * way of its own (`Reveal`).
 */
export const nothingHovers = (): boolean => hoverless.now();

/** `nothingHovers`, followed: a tablet's trackpad may come and go. */
export function useNothingHovers(): boolean {
  return hoverless.use();
}

/**
 * The part of the page a person sees, in the coordinates `position: fixed`
 * places by. An on-screen keyboard and a pinch both make it smaller than the
 * window, and the window does not say so.
 */
export interface VisibleArea {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

/** The visible area now: what everything that floats over the page is placed in. */
export function visibleArea(): VisibleArea {
  const seen = window.visualViewport;
  const top = seen?.offsetTop ?? 0;
  const left = seen?.offsetLeft ?? 0;
  return {
    top,
    left,
    right: left + (seen?.width ?? window.innerWidth),
    bottom: top + (seen?.height ?? window.innerHeight),
  };
}

/** Call `onChange` whenever the visible area may have changed, until what this answers is called. */
export function followVisibleArea(onChange: () => void): () => void {
  const seen = window.visualViewport;
  window.addEventListener("resize", onChange);
  seen?.addEventListener("resize", onChange);
  seen?.addEventListener("scroll", onChange);
  return () => {
    window.removeEventListener("resize", onChange);
    seen?.removeEventListener("resize", onChange);
    seen?.removeEventListener("scroll", onChange);
  };
}

/** `visibleArea`, followed, as the box of a `position: fixed` element that fills it. */
export function useVisibleFrame() {
  const [{ top, right, bottom, left }, setArea] = useState(visibleArea);
  useLayoutEffect(() => {
    const follow = () => setArea(visibleArea());
    // A part whose code came late is drawn a while after it was rendered, and the keyboard may have opened between.
    follow();
    return followVisibleArea(follow);
  }, []);
  return { top, left, width: right - left, height: bottom - top };
}
