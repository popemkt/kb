import { useLayoutEffect, useState } from "react";
import { asElement, asInstance } from "./dom";

/**
 * The class that fades the edges of a scroller past which more of its
 * content lies, so what is cut there is seen to go on; `tokens.css` states
 * the rule. Which edges hide more is measured by `useEdgeFade` and published
 * as `data-more-start`, `data-more-end`, `data-more-above` and
 * `data-more-below`.
 */
export const EDGE_FADE_CLASS = "kb-edge-fade";

/** Which edges of a scroller hide more of its content. */
export interface ScrollEdges {
  readonly start: boolean;
  readonly end: boolean;
  readonly above: boolean;
  readonly below: boolean;
}

/** What `scrollEdgesOf` reads of a scroller: how far it is scrolled, and how large it and its content are. */
type Scroll = Pick<
  HTMLElement,
  "scrollLeft" | "scrollWidth" | "clientWidth" | "scrollTop" | "scrollHeight" | "clientHeight"
>;

/**
 * The edges past which `scroller` hides more of its content. A pixel's
 * slack is no more: a scroller at its end may stop a fraction short of it.
 */
export function scrollEdgesOf(scroller: Scroll): ScrollEdges {
  return {
    start: scroller.scrollLeft > 1,
    end: scroller.scrollLeft + scroller.clientWidth < scroller.scrollWidth - 1,
    above: scroller.scrollTop > 1,
    below: scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 1,
  };
}

/**
 * Bring what takes the focus in `scroller` clear of its edges' fades, by the
 * room the class keeps there (`scroll-padding`). A browser scrolls to what
 * takes the focus only when it hardly shows, and calls one half past an edge
 * shown. But what a press in it gives the focus to stays under the pointer:
 * moved, a double-click's second press, or a drag, would land on something
 * else. So from a press in it to the next key, or a press elsewhere, it is
 * marked `data-pressed`, and keeps no such room. It ends with `signal`.
 */
function showFocused(scroller: HTMLElement, signal: AbortSignal): void {
  const heard = ({ type, target }: Event) => {
    const pressed = type === "pointerdown" && scroller.contains(asElement(target) ?? null);
    scroller.toggleAttribute("data-pressed", pressed);
  };
  const show = ({ target }: FocusEvent) => {
    if (!scroller.hasAttribute("data-pressed"))
      asInstance(target, HTMLElement)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  };
  for (const act of ["pointerdown", "keydown"])
    scroller.ownerDocument.addEventListener(act, heard, { capture: true, signal });
  scroller.addEventListener("focusin", show, { signal });
}

/**
 * Measure which edges of a scroller hide more of its content, as it scrolls
 * and as it or its content changes size, and mark them on it for
 * `EDGE_FADE_CLASS`, and keep what takes the focus clear of them. The marks
 * are written straight to the element: a scroll moves many times a frame,
 * and nothing renders again while it does. Its children are the content
 * measured, so a scroller of a fixed size holds its rows in one box, which
 * grows with them. The ref it returns is a callback, so an element that
 * mounts later, or another in its place, is measured too.
 */
export function useEdgeFade(): (element: HTMLElement | null) => void {
  const [element, setElement] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (element === null) return undefined;
    const mark = (): void => {
      for (const [edge, more] of Object.entries(scrollEdgesOf(element)))
        element.toggleAttribute(`data-more-${edge}`, more);
    };
    mark();
    const gone = new AbortController();
    element.addEventListener("scroll", mark, { passive: true, signal: gone.signal });
    showFocused(element, gone.signal);
    const observer = new ResizeObserver(mark);
    observer.observe(element);
    for (const child of element.children) observer.observe(child);
    return () => {
      gone.abort();
      observer.disconnect();
    };
  }, [element]);
  return setElement;
}
