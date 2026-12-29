/**
 * The pointer over a frame, as one declared input (DESIGN-UI.md → Page-head
 * backdrops). A frame that is `pointer-events: none` receives no pointer
 * events, so the one listener sits on the smallest ancestor whose box covers
 * the frame, and reports the pointer relative to the frame, or none when it
 * is outside it. A reader polls `now()` in its own loop: the source never
 * re-renders anyone, however the pointer moves, and `now()` reads no layout,
 * so polling it every frame forces none.
 */
import { useState } from "react";

export interface PointerPlace {
  /** The frame's own CSS pixels from its top-left corner, however a transform above it scales it on screen. */
  readonly x: number;
  readonly y: number;
}

type Press = (at: PointerPlace) => void;
type RepeatAt = (at: PointerPlace) => boolean;

export interface PointerSource {
  /** Where the pointer is over the frame now; null when it is not over it. */
  readonly now: () => PointerPlace | null;
  /** A primary click or tap in blank space. A repeatable target receives
   * every click without waiting for a double-click. The page keeps the event. */
  readonly onPress?: (hear: Press, repeatAt?: RepeatAt) => () => void;
}

/** The nearest ancestor of `frame` whose box covers the frame's own, else the document element. */
export function coveringAncestor(frame: HTMLElement): HTMLElement {
  const box = frame.getBoundingClientRect();
  for (let up = frame.parentElement; up !== null; up = up.parentElement) {
    const outer = up.getBoundingClientRect();
    if (
      outer.left <= box.left &&
      outer.top <= box.top &&
      outer.right >= box.right &&
      outer.bottom >= box.bottom
    ) {
      return up;
    }
  }
  return frame.ownerDocument.documentElement;
}

/** A pointer never over the frame: what a frame that hears no owner is handed (a card, a studio not interacting). */
export const NO_POINTER: PointerSource = { now: () => null };

/** How many screen pixels one of the frame's own CSS pixels is, on each axis. */
export interface FrameScale {
  readonly x: number;
  readonly y: number;
}

const UNSCALED: FrameScale = { x: 1, y: 1 };

/**
 * The place `client` has over `box`, or null outside it, in the frame's own
 * pixels: a frame a transform scales (Backdrop Studio's zoom) is drawn at
 * its own size, so its scene reads the pointer at that size too.
 */
export function placeOver(
  box: Pick<DOMRect, "left" | "top" | "width" | "height">,
  client: { readonly x: number; readonly y: number },
  scale: FrameScale = UNSCALED,
): PointerPlace | null {
  const x = client.x - box.left;
  const y = client.y - box.top;
  return x < 0 || y < 0 || x > box.width || y > box.height
    ? null
    : { x: x / scale.x, y: y / scale.y };
}

/** The scale a transform above `frame` draws it at: its box on screen over its own size. */
export function scaleOf(frame: HTMLElement, box: DOMRect): FrameScale {
  const { offsetWidth, offsetHeight } = frame;
  return offsetWidth > 0 && offsetHeight > 0 && box.width > 0 && box.height > 0
    ? { x: box.width / offsetWidth, y: box.height / offsetHeight }
    : UNSCALED;
}

/** A pointer source that is followed until it is stopped. */
export interface PointerTracker extends PointerSource {
  readonly stop: () => void;
}

/**
 * Follow the pointer over `frame` until stopped. The frame's box is measured
 * when the pointer moves, when anything scrolls, and when the size of the
 * frame, of what covers it or of the page changes, so a shift above it that
 * moves it (content added, a panel opening) is measured too; `now()` reads
 * only that measure. A change of size also resolves again what covers it,
 * since the layout around it moved. A move that changes no size (an
 * ancestor's transform) is measured at the pointer's next move.
 */
export function trackPointerOver(
  frame: HTMLElement,
  pressed?: Press,
  repeatAt?: RepeatAt,
): PointerTracker {
  let client: { x: number; y: number } | null = null;
  let box = frame.getBoundingClientRect();
  let scale = scaleOf(frame, box);
  let cover: HTMLElement | null = null;
  const measure = () => {
    box = frame.getBoundingClientRect();
    scale = scaleOf(frame, box);
  };
  const move = (event: PointerEvent) => {
    client = { x: event.clientX, y: event.clientY };
    measure();
  };
  const leave = () => {
    client = null;
  };
  // The frame is inert. Accept only a bare ancestor under it, never
  // a sibling (including unmarked controls, text, panels or an editor).
  // Only a repeatable target takes precedence over the backdrop actions.
  let pending: ReturnType<typeof setTimeout> | undefined;
  const press = (event: MouseEvent) => {
    clearTimeout(pending);
    if (
      pressed === undefined ||
      event.defaultPrevented ||
      event.button !== 0 ||
      event.altKey ||
      event.metaKey ||
      event.shiftKey ||
      event.ctrlKey ||
      event.detail < 1 ||
      !(event.target instanceof HTMLElement) ||
      !event.target.contains(frame)
    )
      return;
    measure();
    const at = placeOver(box, { x: event.clientX, y: event.clientY }, scale);
    if (at === null) return;
    const deliver = () => {
      if (cover !== null && !event.defaultPrevented) pressed(at);
    };
    if (repeatAt?.(at) === true) queueMicrotask(deliver);
    else if (event.detail === 1) pending = setTimeout(deliver, 215);
  };
  const unlisten = () => {
    clearTimeout(pending);
    cover?.removeEventListener("click", press);
    cover?.removeEventListener("pointermove", move);
    cover?.removeEventListener("pointerleave", leave);
  };
  const observer =
    typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(() => {
          measure();
          listen();
        });
  const listen = () => {
    const next = coveringAncestor(frame);
    if (next === cover) return;
    unlisten();
    if (cover !== null && cover !== root) observer?.unobserve(cover);
    if (pressed !== undefined) next.addEventListener("click", press, { passive: true });
    next.addEventListener("pointermove", move, { passive: true });
    next.addEventListener("pointerleave", leave, { passive: true });
    observer?.observe(next);
    cover = next;
  };
  const root = frame.ownerDocument.documentElement;
  observer?.observe(frame);
  observer?.observe(root);
  listen();
  const view = frame.ownerDocument.defaultView;
  view?.addEventListener("scroll", measure, { capture: true, passive: true });
  return {
    now: () => (client === null ? null : placeOver(box, client, scale)),
    stop: () => {
      observer?.disconnect();
      view?.removeEventListener("scroll", measure, { capture: true });
      unlisten();
      cover = null;
      client = null;
    },
  };
}

/**
 * A pointer source, and `attach`, the ref of the frame it is over: one passive
 * listener, on what covers it, while the frame is mounted. A callback ref, so
 * a frame that mounts after the hook first runs (a slot that renders nothing
 * until a backdrop is contributed) is followed from the moment it attaches.
 */
export function usePointerOver(): readonly [
  source: PointerSource,
  attach: (frame: HTMLElement | null) => (() => void) | undefined,
  repeatAt: RepeatAt,
] {
  // The tracker is the source's own, held in the closure both share.
  const [pointer] = useState(() => {
    let tracker: PointerTracker | null = null;
    const listeners = new Map<Press, RepeatAt | undefined>();
    const repeatAt: RepeatAt = (at) => {
      for (const hit of listeners.values()) if (hit?.(at) === true) return true;
      return false;
    };
    const source: PointerSource = {
      now: () => tracker?.now() ?? null,
      onPress: (hear, hit) => {
        listeners.set(hear, hit);
        return () => listeners.delete(hear);
      },
    };
    const attach = (frame: HTMLElement | null) => {
      if (frame === null) return undefined;
      const tracking = trackPointerOver(
        frame,
        (at) => {
          for (const hear of listeners.keys()) hear(at);
        },
        repeatAt,
      );
      tracker = tracking;
      return () => {
        tracking.stop();
        if (tracker === tracking) tracker = null;
      };
    };
    return [source, attach, repeatAt] as const;
  });
  return pointer;
}
