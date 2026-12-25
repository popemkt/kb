/**
 * kb's scrollbars (DESIGN-UI.md → Cross-surface polish, "A scrollbar takes no
 * room"). The browser's own are hidden everywhere (`index.css`), so whether a
 * scroller overflows never changes how wide its content is, and one thumb per
 * axis is drawn over the scroller a person is using instead: while it
 * scrolls, while the pointer is at its edge, and while the thumb is dragged.
 *
 * Every scroller gets it by scrolling, an extension's too: none declares
 * anything. The thumbs are the document's, not the scroller's, so each
 * follows its scroller on screen while it shows, and goes when the scroller
 * is covered, scrolled out of view or gone. It is measured only while it
 * shows and written straight to the page, so a scroll renders nothing.
 */
import { asInstance } from "@kb/ui-sdk";

const AXES = ["y", "x"] as const;
type Axis = (typeof AXES)[number];

/** How near a scroller's edge the pointer brings up its thumb (px). */
const EDGE = 12;
/** The thumb's thickness, clear space included (`index.css`), and its least length, so a long page's is still a thing to grab. */
const THICK = 10;
const LEAST_THUMB = 24;
/** How long a thumb stays once nothing holds it. */
const SETTLE_MS = 1000;

/** A scroller along one axis: what it shows, what it holds, and where it is. */
interface Extent {
  readonly view: number;
  readonly content: number;
  readonly at: number;
}

const extentOf = (scroller: HTMLElement, axis: Axis): Extent =>
  axis === "y"
    ? { view: scroller.clientHeight, content: scroller.scrollHeight, at: scroller.scrollTop }
    : { view: scroller.clientWidth, content: scroller.scrollWidth, at: scroller.scrollLeft };

/** How long the thumb is, where it starts, and how far the content goes for each pixel it is dragged. */
export function thumbOf({ view, content, at }: Extent): {
  readonly length: number;
  readonly start: number;
  readonly perPixel: number;
} {
  const length = Math.min(view, Math.max(LEAST_THUMB, (view * view) / Math.max(content, 1)));
  const travel = Math.max(1, view - length);
  const reach = Math.max(1, content - view);
  return { length, start: (at / reach) * travel, perPixel: reach / travel };
}

/** Whether a person can scroll `element` along `axis`. */
function scrolls(element: HTMLElement, axis: Axis): boolean {
  const { view, content } = extentOf(element, axis);
  if (view === 0 || content <= view + 1) return false;
  const style = getComputedStyle(element);
  return /auto|scroll/u.test(axis === "y" ? style.overflowY : style.overflowX);
}

/** A scroller's content box on screen, and how much a zoomed ancestor scales it. */
function boxOf(scroller: HTMLElement) {
  const outer = scroller.getBoundingClientRect();
  const scale = scroller.offsetWidth === 0 ? 1 : outer.width / scroller.offsetWidth;
  return {
    left: outer.left + scroller.clientLeft * scale,
    top: outer.top + scroller.clientTop * scale,
    right: outer.left + (scroller.clientLeft + scroller.clientWidth) * scale,
    bottom: outer.top + (scroller.clientTop + scroller.clientHeight) * scale,
    scale,
  };
}

/** The innermost scroller along `axis` whose edge the point is at, from `target` out. */
function atEdge(target: Element | null, axis: Axis, x: number, y: number): HTMLElement | null {
  for (let element = target; element !== null; element = element.parentElement) {
    const scroller = asInstance(element, HTMLElement);
    if (scroller === undefined || !scrolls(scroller, axis)) continue;
    const { right, bottom } = boxOf(scroller);
    const from = axis === "y" ? right - x : bottom - y;
    return from >= 0 && from <= EDGE ? scroller : null;
  }
  return null;
}

/** A wheel's delta in pixels, whatever unit it came in. */
function wheelPixels({ deltaMode, deltaX, deltaY }: WheelEvent, page: number) {
  const unit = deltaMode === 1 ? 16 : deltaMode === 2 ? page : 1;
  return { left: deltaX * unit, top: deltaY * unit };
}

/** The document's thumb along `axis`. */
class Thumb {
  readonly bar = document.createElement("div");
  readonly #axis: Axis;
  #scroller: HTMLElement | null = null;
  #settling: ReturnType<typeof setTimeout> | undefined;
  #frame = 0;
  #held = false;
  #dragged = false;

  constructor(axis: Axis) {
    this.#axis = axis;
    this.bar.className = "kb-scroll-thumb";
    this.bar.setAttribute("aria-hidden", "true");
    this.bar.addEventListener("wheel", (event) => this.#wheel(event), { passive: true });
    document.body.append(this.bar);
  }

  /** Show it over `scroller`, until nothing has held it for a while. */
  show(scroller: HTMLElement): void {
    if (this.#dragged && scroller !== this.#scroller) return;
    this.#scroller = scroller;
    if (this.#frame === 0) this.#follow();
    this.#settle();
  }

  /** Whether the pointer keeps it: at its scroller's edge, or on it. */
  hold(held: boolean): void {
    if (held === this.#held) return;
    this.#held = held;
    this.#settle();
  }

  /** Scroll by dragging it, from a press on it to the release. */
  drag(press: PointerEvent): void {
    const scroller = this.#scroller;
    if (scroller === null || press.button !== 0) return;
    const { perPixel } = thumbOf(extentOf(scroller, this.#axis));
    const { scale } = boxOf(scroller);
    const from = { x: press.clientX, y: press.clientY };
    const { scrollTop, scrollLeft } = scroller;
    const move = (next: PointerEvent) => {
      if (this.#axis === "y")
        scroller.scrollTop = scrollTop + ((next.clientY - from.y) / scale) * perPixel;
      else scroller.scrollLeft = scrollLeft + ((next.clientX - from.x) / scale) * perPixel;
    };
    const ended = new AbortController();
    const end = () => {
      ended.abort();
      this.#dragged = false;
      this.bar.removeAttribute("data-dragging");
      this.#settle();
    };
    this.#dragged = true;
    this.bar.setAttribute("data-dragging", "true");
    this.bar.setPointerCapture(press.pointerId);
    this.bar.addEventListener("pointermove", move, { signal: ended.signal });
    this.bar.addEventListener("pointerup", end, { signal: ended.signal });
    this.bar.addEventListener("pointercancel", end, { signal: ended.signal });
  }

  #settle(): void {
    clearTimeout(this.#settling);
    if (!this.#held && !this.#dragged) this.#settling = setTimeout(() => this.#hide(), SETTLE_MS);
  }

  #hide(): void {
    cancelAnimationFrame(this.#frame);
    this.#frame = 0;
    this.#scroller = null;
    this.bar.removeAttribute("data-shown");
  }

  /** Keep it where its scroller is, each frame it shows. */
  #follow(): void {
    const scroller = this.#scroller;
    if (scroller === null || !this.#place(scroller)) {
      this.#hide();
      return;
    }
    this.bar.setAttribute("data-shown", "true");
    this.#frame = requestAnimationFrame(() => this.#follow());
  }

  /** Put it at its scroller's edge; false where there is no such edge to see. */
  #place(scroller: HTMLElement): boolean {
    if (!scroller.isConnected || !scrolls(scroller, this.#axis)) return false;
    const { length, start } = thumbOf(extentOf(scroller, this.#axis));
    const { left, top, right, bottom, scale } = boxOf(scroller);
    const upright = this.#axis === "y";
    const x = upright ? right - THICK - 1 : left + start * scale;
    const y = upright ? top + start * scale : bottom - THICK - 1;
    const width = upright ? THICK : length * scale;
    const height = upright ? length * scale : THICK;
    const seen = document
      .elementsFromPoint(x + width / 2, y + height / 2)
      .find((element) => !element.classList.contains("kb-scroll-thumb"));
    if (!this.#dragged && (seen === undefined || !scroller.contains(seen))) return false;
    this.bar.style.width = `${width}px`;
    this.bar.style.height = `${height}px`;
    this.bar.style.transform = `translate(${x}px, ${y}px)`;
    return true;
  }

  #wheel(event: WheelEvent): void {
    this.#scroller?.scrollBy(wheelPixels(event, this.#scroller.clientHeight));
  }
}

/**
 * Draw the page's scrollbars, once, before anything else listens to it: what
 * is pressed on a thumb is the thumb's alone, so dragging the scrollbar of an
 * open popover is not a press outside it, and takes no focus.
 */
export function startScrollbars(): void {
  const thumbs = AXES.map((axis) => ({ axis, thumb: new Thumb(axis) }));
  const pressed = (event: Event) => thumbs.find(({ thumb }) => thumb.bar === event.target)?.thumb;

  const scrolled = (event: Event) => {
    const scroller = asInstance(event.target, HTMLElement);
    if (scroller === undefined) return;
    for (const { axis, thumb } of thumbs) if (scrolls(scroller, axis)) thumb.show(scroller);
  };

  let pointer: PointerEvent | null = null;
  const look = () => {
    const at = pointer;
    pointer = null;
    if (at === null || pressed(at) !== undefined) return;
    const target = asInstance(at.target, Element) ?? null;
    for (const { axis, thumb } of thumbs) {
      const scroller = atEdge(target, axis, at.clientX, at.clientY);
      thumb.hold(scroller !== null);
      if (scroller !== null) thumb.show(scroller);
    }
  };
  const moved = (event: PointerEvent) => {
    if (event.pointerType === "touch" || event.buttons !== 0) return;
    if (pointer === null) requestAnimationFrame(look);
    pointer = event;
  };

  const press = (event: Event) => {
    const thumb = pressed(event);
    if (thumb === undefined) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event instanceof PointerEvent && event.type === "pointerdown") thumb.drag(event);
  };

  window.addEventListener("scroll", scrolled, { capture: true, passive: true });
  // Over a frame inside the page the pointer is heard arriving, not moving.
  for (const kind of ["pointermove", "pointerover"] as const)
    window.addEventListener(kind, moved, { capture: true, passive: true });
  document.documentElement.addEventListener("pointerleave", () => {
    for (const { thumb } of thumbs) thumb.hold(false);
  });
  for (const kind of ["pointerdown", "mousedown", "click"] as const)
    window.addEventListener(kind, press, { capture: true });
}
