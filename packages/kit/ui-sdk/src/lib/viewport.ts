import { useSyncExternalStore } from "react";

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
