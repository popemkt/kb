import { tabStopsIn } from "@kb/ui-sdk";
import { type ReactNode, useRef, useEffectEvent, useLayoutEffect, useState } from "react";
import {
  destinations,
  fits,
  isDestination,
  rankAt,
  onOwnLine,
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

/** The rows are the targets as they stood at pickup. Read them together,
 * then keep each line's space until a drop or cancellation. */
function pickup(page: HTMLElement, part: Placement) {
  const lines = [...page.querySelectorAll<HTMLElement>("[data-row-line]")]
    .map((el) => ({
      el,
      height: el.style.height,
      box: el.getBoundingClientRect(),
    }))
    .filter(({ box }) => box.bottom >= 0 && box.top <= window.innerHeight);
  const rows = lines.flatMap(({ el }) => {
    const boxes =
      "piece" in part.value ? [...el.querySelectorAll<HTMLElement>("[data-field-row]")] : [el];
    const id = el.closest<HTMLElement>("[data-node-block]")?.dataset.nodeId;
    return boxes.map((box) => ({
      id,
      box: box.getBoundingClientRect(),
      marks: targets(box, part),
    }));
  });
  for (const { el, box } of lines) el.style.height = box.height + "px";
  return {
    ids: new Set(rows.map((r) => r.id)),
    release() {
      for (const { el, height } of lines) el.style.height = height;
    },
    at(e: Point) {
      const zone = within(
        document.elementFromPoint(e.clientX, e.clientY),
        "[data-row-destination]",
      );
      const dest = zone?.dataset.rowDestination;
      if (zone && dest !== undefined && isDestination(dest)) {
        const b = zone.getBoundingClientRect();
        return aim(e, part, gaps(zone, dest, part.id, b.left + 8, b.bottom - 16));
      }
      const row = rows.find(
        ({ box }) =>
          e.clientY >= box.top &&
          e.clientY < box.bottom &&
          e.clientX >= box.left - 40 &&
          e.clientX <= box.right + 40,
      );
      return aim(e, part, row?.marks ?? [], row?.id);
    },
  };
}

function aim(e: Point, part: Placement, marks: Target[], row?: string) {
  const distance = ({ x, y, across }: Target) =>
    across === true
      ? Math.abs(e.clientY - y) * 60 + 5
      : Math.abs(e.clientX - x) + Math.abs(e.clientY - y) * 35;
  const hit = marks.toSorted((a, b) => distance(a) - distance(b))[0];
  return { marks: hit && !fits(part.value, hit.place) ? [] : marks, hit, row };
}

export interface Drag {
  row: string | undefined;
  part: Placement;
  marks: Target[];
  hit: Target | undefined;
  point: Point;
}

function newTarget(previous: Drag | null, hit: Target | undefined, row: string | undefined) {
  return (
    !previous ||
    hit?.place !== previous.hit?.place ||
    hit?.before !== previous.hit?.before ||
    (hit !== undefined && onOwnLine(hit.place) && row !== previous.row)
  );
}

function changeFor(layout: RowLayout, part: Placement, hit?: Target) {
  if (!hit || !fits(part.value, hit.place)) return undefined;
  return {
    target: layout.target,
    id: part.id,
    place: hit.place,
    rank: rankAt(layout.placements, part.id, hit.place, hit.before),
  };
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
    const sibling = bar?.nextElementSibling;
    if (!bar || !(sibling instanceof window.HTMLElement)) return undefined;
    const page = sibling;
    const parts = () => currentLayout.current;
    const preview = previewIn(parts);
    let picked: ReturnType<typeof pickup> | undefined;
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
      picked ??= pickup(page, part);
      const { marks, hit, row } = picked.at(e);
      const own = hit !== undefined && onOwnLine(hit.place);
      if (newTarget(live, hit, row))
        preview.show(changeFor(parts(), part, hit), picked.ids, own ? { hit, row } : undefined);
      live = { marks, part, point: e, hit, row };
      show(live);
    }
    function down(e: PointerEvent) {
      if (pressed || !e.isPrimary || e.button !== 0) return;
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
      picked?.release();
      picked = undefined;
      preview.show();
      show(null);
    }
    function track(e: PointerEvent) {
      if (!pressed || pressed.start.pointerId !== e.pointerId) return;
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
    function release(e: PointerEvent) {
      if (e.pointerId !== pressed?.start.pointerId) return;
      const done = live;
      cancel();
      if (e.type === "pointerup" && done?.hit)
        apply(done.part, done.hit.place, done.hit.before ?? null);
    }
    function click(e: MouseEvent) {
      const el = within(e.target, item);
      const part = partAt(el);
      if (!el || root?.contains(el) !== true || !part) return;
      const suppress = carried && e.detail !== 0;
      carried = false;
      if (!suppress && !page.contains(el)) return;
      e.preventDefault();
      e.stopPropagation();
      if (!suppress) pick(part.id, el);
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
    window.addEventListener("pointercancel", release, opts);
    window.addEventListener("keydown", key, opts);
    window.addEventListener("click", click, opts);
    freezePage(page, bar, opts);
    useLayoutSession.setState({ preview });
    return () => {
      signal.abort();
      cancel();
    };
  }, []);
  return drag;
}

/** Only visible rows preview an inline edit. A separate line is a
 * translucent overlay at one target, never part of the page flow. */
function previewIn(parts: () => RowLayout) {
  let move: PlacementChange | undefined;
  let ids: ReadonlySet<string | undefined> | undefined;
  let overlay: { hit: Target; row: string | undefined } | undefined;
  const listeners = new Set<() => void>();
  return {
    target: parts().target,
    handle(id: string, place: Place, content: ReactNode) {
      const part = parts().placements.find((p) => p.id === id);
      if (!part || part.value.fixed === true) return content;
      return (
        <span
          role="button"
          tabIndex={-1}
          style={
            overlay && move?.id === id && place === move.place
              ? {
                  position: "fixed",
                  top: overlay.hit.y,
                  left: overlay.hit.x,
                  opacity: 0.65,
                  zIndex: 10,
                  pointerEvents: "none",
                }
              : undefined
          }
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
    read: (id: string) =>
      (overlay ? id === overlay.row : ids?.has(id) === true) ? move : undefined,
    show(next?: PlacementChange, visible?: typeof ids, marker?: typeof overlay) {
      move = next;
      ids = visible;
      overlay = marker;
      for (const notify of listeners) notify();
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

function freezePage(page: HTMLElement, bar: HTMLElement, opts: AddEventListenerOptions) {
  // As in RowTree, the last part visited represents the whole page. Keep
  // note controls out of the editor's sequence, including in a second pane.
  let last: HTMLElement | null = null;
  window.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "Tab") return;
      const active = document.activeElement;
      if (!bar.contains(active) && !page.contains(active)) return;
      const stop = last?.isConnected === true ? last : page.querySelector<HTMLElement>(item);
      // Enter on a slot or dock part keeps the arrows available. Its
      // options follow the opener, regardless of where the panel mounts.
      const panel = bar.querySelector<HTMLElement>("[data-layout-options]");
      const opener = bar.querySelector(
        '[data-row-part][aria-pressed="true"], [data-slot][aria-pressed="true"]',
      );
      const places = [...tabStopsIn(bar)].flatMap<HTMLElement | null>((el) => {
        if (!panel || !opener) return el;
        if (el === opener) return [el, ...tabStopsIn(panel)];
        return panel.contains(el) ? [] : el;
      });
      places.push(stop);
      const at = places.findIndex((el) => el === active);
      const direction = e.shiftKey ? -1 : 1;
      for (let i = 1; i <= places.length; i++) {
        const next = places.at((at + i * direction) % places.length);
        if (!next || next === active) continue;
        next.focus();
        // The phone sheet's closed controls cannot take focus.
        if (document.activeElement === next) {
          e.preventDefault();
          return;
        }
      }
    },
    opts,
  );
  function freeze(e: Event) {
    if (e.type === "focusin") last = within(e.target, item) ?? last;
    if (
      e instanceof KeyboardEvent &&
      (e.key === "Tab" || e.ctrlKey || e.metaKey || e.key === "Escape")
    )
      return;
    if (e.type !== "pointerdown" && e.type !== "focusin") e.preventDefault();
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
