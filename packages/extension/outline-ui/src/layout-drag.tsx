import { type ReactNode, useRef, useEffectEvent, useLayoutEffect, useState } from "react";
import {
  destinations,
  fits,
  isDestination,
  rankAt,
  type Destination,
  type Place,
  type Placement,
  type RowLayout,
  type PlacementChange,
} from "./row-layout";
import { useLayoutSession } from "./row-layout-session";

interface Stop {
  place: Destination;
  before?: string | undefined;
}
type Target = Stop & { x: number; y: number; across?: boolean };
type Point = Pick<PointerEvent, "clientX" | "clientY">;

const item = "[data-row-part]";
const within = (target: EventTarget | null, selector: string) =>
  target instanceof window.Element ? target.closest<HTMLElement>(selector) : null;

/** The nearest gap between parts, including the ends of an empty slot. */
function gaps(box: Element, place: Destination, part: string, x: number, y: number): Target[] {
  const items = Array.from(box.querySelectorAll<HTMLElement>(item)).filter(
    (el) => el.dataset.rowPart !== part && el.dataset.rowPlace === place,
  );
  const result: Target[] = [];
  for (const el of items) {
    const b = el.getBoundingClientRect();
    if (!b.width) continue;
    result.push({ place, before: el.dataset.rowPart, x: b.left - 2, y: b.top + b.height / 2 });
    x = b.right + 2;
    y = b.top + b.height / 2;
  }
  result.push({ place, x, y });
  return result;
}

/** Read just the row under the pointer. Adjacent empty places need
 * distinct targets even if both take zero space in the reading layout. */
function targets(row: HTMLElement, part: Placement): Target[] {
  const words = row.querySelector(".kb-text-row") ?? row;
  const b = words.getBoundingClientRect();
  const line = row.getBoundingClientRect();
  const y = b.top + Math.min(b.height / 2, 12);
  const starts = {
    gutter: b.left - 32,
    before: b.left - 4,
    after: b.left + b.width / 2,
    right: b.right - 56,
    end: b.right - 24,
    rightGutter: b.right + 8,
  };
  const result: Target[] = [];
  for (const place of part.value.places) {
    if (place === "under" || place === "below") {
      result.push({
        x: b.left,
        y: place === "below" ? line.bottom - 1 : b.bottom - 1,
        place,
        across: true,
      });
    } else result.push(...gaps(row, place, part.id, starts[place], y));
  }
  return result;
}

function aim(e: Point, part: Placement) {
  const at = document.elementFromPoint(e.clientX, e.clientY);
  const zone = within(at, "[data-row-destination]");
  const dest = zone?.dataset.rowDestination;
  const line =
    within(at, "[data-field-row]") && "piece" in part.value
      ? within(at, "[data-field-row]")
      : within(at, "[data-row-line]");
  let marks: Target[] = [];
  if (zone && dest !== undefined && isDestination(dest)) {
    const b = zone.getBoundingClientRect();
    marks = gaps(zone, dest, part.id, b.left + 8, b.bottom - 16);
  } else if (line) marks = targets(line, part);
  const distance = ({ x, y, across }: Target) =>
    across === true
      ? Math.abs(e.clientY - y) * 60 + 5
      : Math.abs(e.clientX - x) + Math.abs(e.clientY - y) * 35;
  const hit = marks.toSorted((a, b) => distance(a) - distance(b))[0];
  return { marks: hit && !fits(part.value, hit.place) ? [] : marks, hit };
}

export interface Drag {
  part: Placement;
  marks: Target[];
  hit: Target | undefined;
  point: Point;
}

/** The preview can unmount the part. A touch keeps its original target,
 * but pointer events can follow the editor until lift. A swipe before
 * the hold completes still scrolls the page. */
function hold(
  e: PointerEvent,
  part: HTMLElement,
  bar: HTMLElement,
  start: (event: PointerEvent) => void,
) {
  let held = false;
  function preventScroll(event: TouchEvent) {
    if (held) event.preventDefault();
  }
  part.addEventListener("touchmove", preventScroll, { capture: true, passive: false });
  const timer = window.setTimeout(() => {
    held = true;
    if (e.target instanceof window.Element && e.target.hasPointerCapture(e.pointerId))
      bar.setPointerCapture(e.pointerId);
    start(e);
  }, 220);
  return () => {
    clearTimeout(timer);
    part.removeEventListener("touchmove", preventScroll, true);
  };
}

export function useDrag(
  layout: RowLayout,
  move: (part: Placement, to: Destination, before?: string | null) => void,
  choose: (part: string, el: HTMLElement) => void,
) {
  const [drag, show] = useState<Drag | null>(null);
  const currentLayout = useRef(layout);
  useLayoutEffect(() => {
    currentLayout.current = layout;
  });
  const apply = useEffectEvent(move);
  const pick = useEffectEvent(choose);
  useLayoutEffect(() => {
    const bar = document.querySelector<HTMLElement>("[data-arrange]");
    const page = bar?.nextElementSibling;
    if (!bar || !(page instanceof window.HTMLElement)) return undefined;
    const parts = () => currentLayout.current;
    const preview = previewIn(page, parts);
    const root = page.parentElement;
    const partAt = (el: Element | null) =>
      parts().placements.find((p) => p.id === el?.getAttribute("data-row-part"));
    let pressed: { start: PointerEvent; part: Placement } | null = null;
    let live: Drag | null = null;
    let releaseHold: (() => void) | undefined;
    let carried = false;
    function hover(e: PointerEvent) {
      if (!pressed) return;
      const { part } = pressed;
      carried = true;
      const { marks, hit } = aim(e, part);
      if (!live || hit?.place !== live.hit?.place || hit?.before !== live.hit?.before) {
        preview.show(
          hit && fits(part.value, hit.place)
            ? {
                target: parts().target,
                id: part.id,
                place: hit.place,
                rank: rankAt(parts().placements, part.id, hit.place, hit.before),
              }
            : undefined,
        );
      }
      live = { marks, part, point: e, hit };
      show(live);
    }
    function down(e: PointerEvent) {
      if (!e.isPrimary || e.button !== 0) return;
      carried = false;
      const el = within(e.target, item);
      const part = partAt(el);
      if (!el || !part || root?.contains(el) !== true) return;
      pressed = { part, start: e };
      if (e.pointerType === "touch" && bar) releaseHold = hold(e, el, bar, hover);
    }
    function cancel() {
      releaseHold?.();
      releaseHold = undefined;
      pressed = null;
      if (!live) return;
      live = null;
      preview.show();
      show(null);
    }
    function track(e: PointerEvent) {
      if (!pressed) return;
      const { start } = pressed;
      if (!live) {
        if (Math.hypot(start.clientX - e.clientX, start.clientY - e.clientY) < 5) return;
        if (start.pointerType === "touch") {
          cancel();
          return;
        }
      }
      hover(e);
    }
    function release() {
      const done = live;
      cancel();
      if (done?.hit) apply(done.part, done.hit.place, done.hit.before ?? null);
    }
    function click(e: MouseEvent) {
      const el = within(e.target, item);
      const part = partAt(el);
      if (!el || root?.contains(el) !== true || !part) return;
      if (!carried && page?.contains(el) !== true) return;
      e.preventDefault();
      e.stopPropagation();
      if (!carried || e.detail === 0) pick(part.id, el);
      carried = false;
    }
    function key(e: KeyboardEvent) {
      if (e.key === "Escape" && pressed) {
        cancel();
        e.preventDefault();
      } else pressKey(e, page, partAt(within(e.target, item)), pick, apply);
    }
    const signal = new AbortController();
    const opts = { signal: signal.signal, capture: true };
    window.addEventListener("pointerdown", down, opts);
    window.addEventListener("pointermove", track, opts);
    window.addEventListener("pointerup", release, opts);
    window.addEventListener("pointercancel", cancel, opts);
    window.addEventListener("keydown", key, opts);
    window.addEventListener("click", click, opts);
    freezePage(page, opts);
    useLayoutSession.setState({ preview });
    return () => {
      signal.abort();
      cancel();
    };
  }, []);
  return drag;
}

/** A drag changes no graph state. Only the rows in view need to draw its
 * tentative placement. A row coming into view gets the latest position. */
function previewIn(page: HTMLElement, parts: () => RowLayout) {
  let move: PlacementChange | undefined;
  const listeners = new Set<() => void>();
  const visible = new Set<Element>();
  const ids = new Set<string>();
  const refresh = () => listeners.forEach((f) => f());
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) visible.add(entry.target);
      else visible.delete(entry.target);
    }
    ids.clear();
    for (const el of visible) ids.add(el.getAttribute("data-node-id") ?? "");
    refresh();
  });
  return {
    target: parts().target,
    handle(id: string, place: Place, content: ReactNode) {
      const part = parts().placements.find((p) => p.id === id);
      if (!part || part.value.fixed === true) return content;
      return (
        <span
          role="button"
          tabIndex={0}
          aria-label={part.value.label}
          data-row-part={id}
          data-row-place={place}
          className="inline-flex max-w-full cursor-grab select-none items-center rounded-sm hover:bg-primary/10"
        >
          <span className="contents pointer-events-none" inert>
            {content}
          </span>
        </span>
      );
    },
    subscribe(f: () => void) {
      listeners.add(f);
      return () => listeners.delete(f);
    },
    read: (id: string) => (ids.has(id) ? move : undefined),
    show(next?: PlacementChange) {
      if (next && !move) {
        for (const row of page.querySelectorAll("[data-node-block]")) observer.observe(row);
      } else if (!next) {
        observer.disconnect();
        ids.clear();
        visible.clear();
      }
      move = next;
      refresh();
    },
  };
}

function pressKey(
  e: KeyboardEvent,
  page: Element | null | undefined,
  part: Placement | undefined,
  pick: (id: string, el: HTMLElement) => void,
  apply: (part: Placement, place: Destination) => void,
) {
  if (!part) return;
  if (e.key === "Enter" || e.key === " ") {
    const el = within(e.target, item);
    if (el && page?.contains(el) === true) {
      e.preventDefault();
      pick(part.id, el);
    }
    return;
  }
  if (!e.key.startsWith("Arrow")) return;
  e.preventDefault();
  const allowed = destinations.filter((place) => fits(part.value, place));
  const next = allowed.at(
    (allowed.indexOf(part.place) + (["ArrowLeft", "ArrowUp"].includes(e.key) ? -1 : 1)) %
      allowed.length,
  );
  if (next) apply(part, next);
}

function freezePage(page: HTMLElement, opts: AddEventListenerOptions) {
  function freeze(e: Event) {
    if (!within(e.target, item) && e.type === "focusin") within(e.target, "*")?.blur();
    if (e.type !== "pointerdown") e.preventDefault();
    e.stopPropagation();
  }
  for (const name of [
    "pointerdown",
    "mousedown",
    "click",
    "dblclick",
    "keydown",
    "contextmenu",
    "beforeinput",
    "focusin",
  ])
    page.addEventListener(name, freeze, opts);
}
