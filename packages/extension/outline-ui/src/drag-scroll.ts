/** The element the outline scrolls in: the nearest ancestor that scrolls. */
export function scrollerOf(el: Element): HTMLElement | null {
  const view = el.ownerDocument.defaultView;
  if (view === null) return null;
  for (let at = el.parentElement; at !== null; at = at.parentElement) {
    const { overflowY } = view.getComputedStyle(at);
    if ((overflowY === "auto" || overflowY === "scroll") && at.scrollHeight > at.clientHeight) {
      return at;
    }
  }
  return document.scrollingElement instanceof HTMLElement ? document.scrollingElement : null;
}

/** How near an edge of the scroller the pointer scrolls it, and how fast at most, px a frame. */
const EDGE = 48;
const MAX_STEP = 14;

/** How far to scroll a frame with the pointer at `y` in `top`..`bottom`. */
export function edgeStep(y: number, top: number, bottom: number, speed = MAX_STEP): number {
  if (y < top + EDGE) return -Math.ceil((speed * (top + EDGE - y)) / EDGE);
  if (y > bottom - EDGE) return Math.ceil((speed * (y - (bottom - EDGE))) / EDGE);
  return 0;
}

/** A held pointer can stay at the edge while the outline moves underneath. */
export function scrollAtEdge(
  scroller: HTMLElement | null,
  y: () => number,
  { follow, speed = MAX_STEP }: { follow?: () => void; speed?: number },
) {
  if (!scroller) return undefined;
  let frame: number;
  const scroll = () => {
    const box =
      scroller === document.scrollingElement
        ? { top: 0, bottom: window.innerHeight }
        : scroller.getBoundingClientRect();
    const step = edgeStep(y(), box.top, box.bottom, speed);
    if (step !== 0) {
      scroller.scrollTop += step;
      follow?.();
    }
    frame = window.requestAnimationFrame(scroll);
  };
  frame = window.requestAnimationFrame(scroll);
  return () => window.cancelAnimationFrame(frame);
}
