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

interface Edges {
  /** Distance in pixels from an edge and maximum pixels per frame. */
  band?: number;
  speed?: number;
}

/** How far to scroll a frame with the pointer at y inside the scroller. */
export function edgeStep(
  y: number,
  top: number,
  bottom: number,
  { band = 48, speed = 14 }: Edges = {},
): number {
  if (y < top + band) return -Math.ceil(speed * Math.min(1, (top + band - y) / band));
  if (y > bottom - band) return Math.ceil(speed * Math.min(1, (y - bottom + band) / band));
  return 0;
}

/** A held pointer can stay at the edge while the outline moves underneath. */
export function scrollAtEdge(
  scroller: HTMLElement | null,
  y: () => number,
  edges: Edges & { follow?: () => void },
) {
  if (!scroller) return undefined;
  let frame: number;
  const scroll = () => {
    const box =
      scroller === document.scrollingElement
        ? { top: 0, bottom: window.innerHeight }
        : scroller.getBoundingClientRect();
    const step = edgeStep(y(), box.top, box.bottom, edges);
    if (step !== 0) {
      scroller.scrollTop += step;
      edges.follow?.();
    }
    frame = window.requestAnimationFrame(scroll);
  };
  frame = window.requestAnimationFrame(scroll);
  return () => window.cancelAnimationFrame(frame);
}
