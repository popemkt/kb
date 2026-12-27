/**
 * What a press on an element becomes, told apart in one place for an
 * element that offers a menu, a drag, or both (a row's bullet):
 *
 * - its menu: a right click (the platform's context-menu event, which a
 *   keyboard's menu key raises too), or a finger held still on it for
 *   `LONG_PRESS_MS`, which every phone can make;
 * - its carry: the press handed on to be dragged, a mouse's or a pen's as
 *   it goes down, a finger's once it is held. Before that a finger's
 *   travel is the page's, so a swipe that starts on the element scrolls;
 *   a press that is carried never scrolls the page.
 *
 * A hold opens the menu while the finger is still down, so the rest of
 * that touch is the element's: the page does not scroll under it, and the
 * context menu and the click the platform raises as the finger lifts are
 * swallowed wherever they land, on the element or on the menu that has
 * opened over it. So a press never both opens the menu and does what a tap
 * does, nor closes what it opened.
 */
import { useCallback, useEffect, useRef } from "react";
import { LONG_PRESS_MS, pastSlop, pointerKind, type PointerKind } from "./pointer-slop";

/** A press an element may be dragged by: what pressed, where, and on what. */
export interface CarryPress {
  readonly pointerId: number;
  readonly kind: PointerKind;
  readonly x: number;
  readonly y: number;
  readonly element: HTMLElement;
}

/** What an element's press may become. */
interface PressOffers {
  readonly menu?: (() => void) | undefined;
  readonly carry?: ((press: CarryPress) => void) | undefined;
}

/** What an element spreads to hear the gesture. */
interface PressGesture {
  readonly ref: React.RefCallback<HTMLElement>;
  readonly onContextMenu: (e: React.MouseEvent) => void;
  readonly onPointerDown: (e: React.PointerEvent<HTMLElement>) => void;
  readonly onPointerMove: (e: React.PointerEvent) => void;
  readonly onPointerUp: () => void;
  readonly onPointerCancel: () => void;
}

/** How long after the finger lifts its click may still arrive, ms. */
const LIFT_CLICK_MS = 400;

/** An event that is the hold's, not the page's. */
function swallow(e: Event): void {
  e.preventDefault();
  e.stopPropagation();
}

/** Swallow the page's clicks and context menus until the returned function is called. */
function swallowTouchEnd(): () => void {
  window.addEventListener("click", swallow, true);
  window.addEventListener("contextmenu", swallow, true);
  return () => {
    window.removeEventListener("click", swallow, true);
    window.removeEventListener("contextmenu", swallow, true);
  };
}

/**
 * Once the finger has lifted, `end` the hold: as the next press goes down,
 * whose click is its own (Undo on the message a drop leaves, say), or when
 * the lift's click can no longer come.
 */
function endAfterLift(end: () => void): void {
  const done = () => {
    clearTimeout(timer);
    window.removeEventListener("pointerdown", done, true);
    end();
  };
  const timer = setTimeout(done, LIFT_CLICK_MS);
  window.addEventListener("pointerdown", done, true);
}

/** Whether a press is a plain one: the primary button, with no modifier that makes its click another's. */
const isPlain = (e: React.PointerEvent): boolean =>
  e.button === 0 && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey;

/** A press that is down: the page's to scroll by until it is `mine`, the element's. */
interface Down {
  readonly press: CarryPress;
  readonly mine: boolean;
  /** What gives it up: the wait for its hold, or the rest of its touch. */
  readonly end: () => void;
}

/** The gesture's handlers, each press answered through what the element `offers`. */
export function usePressGesture({ menu, carry }: PressOffers): PressGesture {
  const down = useRef<Down | null>(null);

  const hold = (press: CarryPress) => {
    down.current?.end();
    down.current = { press, mine: true, end: swallowTouchEnd() };
    menu?.();
    carry?.(press);
  };
  const lift = () => {
    const at = down.current;
    down.current = null;
    if (at?.mine === true) endAfterLift(at.end);
    else at?.end();
  };
  // Unmounted mid-press: no menu opens for a row that is gone, and nothing stays swallowed.
  useEffect(() => () => down.current?.end(), []);
  // A press of the element's moves what it holds, not the page. The browser
  // asks before the first move whether anything may refuse its scroll, so the
  // listener stands on the element from the start, and is not a passive one,
  // as every touch listener React adds is.
  const ref = useCallback((element: HTMLElement | null) => {
    if (element === null) return undefined;
    const refuseScroll = (e: TouchEvent) => {
      if (down.current?.mine === true && e.cancelable) e.preventDefault();
    };
    element.addEventListener("touchmove", refuseScroll, { passive: false });
    return () => element.removeEventListener("touchmove", refuseScroll);
  }, []);

  return {
    ref,
    onContextMenu: (e) => {
      e.preventDefault();
      e.stopPropagation();
      const at = down.current;
      // A phone may call a hold its context menu a moment before the timer does.
      if (at !== null && !at.mine) hold(at.press);
      else menu?.();
    },
    onPointerDown: (e) => {
      const press: CarryPress = {
        pointerId: e.pointerId,
        kind: pointerKind(e.pointerType),
        x: e.clientX,
        y: e.clientY,
        element: e.currentTarget,
      };
      // One press at a time: the newest.
      down.current?.end();
      if (press.kind === "touch") {
        const timer = setTimeout(() => hold(press), LONG_PRESS_MS);
        down.current = { press, mine: false, end: () => clearTimeout(timer) };
        return;
      }
      const carried = carry !== undefined && isPlain(e);
      // A pen scrolls as a finger does, unless what it carries keeps it.
      down.current = carried ? { press, mine: true, end: () => {} } : null;
      if (carried) carry(press);
    },
    onPointerMove: (e) => {
      const at = down.current;
      if (at === null || at.mine) return;
      if (!pastSlop(e.clientX - at.press.x, e.clientY - at.press.y, "touch")) return;
      at.end();
      down.current = null;
    },
    onPointerUp: lift,
    onPointerCancel: lift,
  };
}
