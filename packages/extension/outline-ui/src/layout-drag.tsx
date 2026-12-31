import { scrollAtEdge, scrollerOf } from "./drag-scroll";
import { cn, tabStopsIn } from "@kb/ui-sdk";
import { type ReactNode, useRef, useEffectEvent, useLayoutEffect, useState } from "react";
import { flushSync } from "react-dom";
import { stopGliding } from "./layout-glide";
import {
  destinations,
  fits,
  isDestination,
  leads,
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
interface Point {
  x: number;
  y: number;
}
type Target = Stop & Point & { across?: boolean };
type Pointer = Pick<PointerEvent, "clientX" | "clientY" | "pointerType">;

/** What is in the hand, and the layout it moves in. */
interface Carried {
  readonly part: Placement;
  readonly layout: RowLayout;
}

const item = "[data-row-part]";
const within = (target: EventTarget | null, selector: string) =>
  target instanceof window.Element ? target.closest<HTMLElement>(selector) : null;

/** The gaps between the parts of a place, from its start to its end. An
 * empty place has the one at `start`. There is none before a part that
 * always leads its place, and that part has only the first. */
function gaps(
  box: Element,
  place: Place,
  { part, layout }: Carried,
  start: Point,
  stacked = false,
): Target[] {
  const items = Array.from(box.querySelectorAll<HTMLElement>(item)).filter(
    (el) => el.dataset.rowPart !== part.id && el.dataset.rowPlace === place,
  );
  const leading = new Set(
    layout.placements.filter((p) => leads(layout, p, place)).map(({ id }) => id),
  );
  const result: Target[] = [];
  let { x, y } = start;
  for (const el of items) {
    const b = el.getBoundingClientRect();
    if (!b.width) continue;
    const before = el.dataset.rowPart;
    const middle = b.top + b.height / 2;
    if (before === undefined || !leading.has(before))
      result.push(
        stacked
          ? { place, before, x: b.left, y: b.top - 2, across: true }
          : { place, before, x: b.left - 4, y: middle },
      );
    x = stacked ? b.left : b.right + 2;
    y = stacked ? b.bottom + 2 : middle;
  }
  result.push({ place, x, y, across: stacked });
  return leads(layout, part, place) ? result.slice(0, 1) : result;
}

/** Where the last of the words ends, whatever box they are drawn in. */
function endOfWords(words: HTMLElement) {
  const text = document.createRange();
  text.selectNodeContents(words);
  const last = Array.from(text.getClientRects()).findLast((box) => box.width > 1);
  return last ?? words.getBoundingClientRect();
}

/** Two marks on a line are at least this far apart, so that each can be aimed at. */
const APART = 14;
/** How long the mark of a line of its own is. */
const ACROSS = 68;

/** Every place on a row where the part can land, as the row is without it.
 * Places with nothing in them stand where their first part would. */
function targets(row: HTMLElement, carried: Carried): Target[] {
  const { part } = carried;
  const words = row.querySelector<HTMLElement>(".kb-text-row") ?? row;
  const b = words.getBoundingClientRect();
  const line = row.getBoundingClientRect();
  const { right: edge } = (
    words === row ? row : (words.parentElement ?? row)
  ).getBoundingClientRect();
  const bullet = row.querySelector("[data-bullet-kind]")?.getBoundingClientRect();
  const last = endOfWords(words);
  const y = b.top + Math.min(b.height / 2, 12);
  const after = { x: last.right + 4, y: last.top + last.height / 2 };
  const end = row.querySelector(item + '[data-row-place="end"]')?.getBoundingClientRect();
  const starts: Record<Exclude<Place, "under" | "below">, Point> = {
    gutter: { x: (bullet?.left ?? b.left - 28) - 4, y },
    before: { x: b.left - 4, y },
    after,
    right: { x: (end ? end.left - 4 : edge) - (fits(part.value, "end") ? APART : 0), y },
    end: { x: edge, y },
    rightGutter: { x: edge + 8, y },
  };
  const own: Target[] = [];
  const inline: Target[] = [];
  for (const place of destinations) {
    if (place === "out" || !part.value.places.includes(place)) continue;
    if (place === "under" || place === "below") {
      const bottom = place === "below" ? line.bottom : b.bottom;
      own.push({ x: b.left, y: bottom - 1, place, across: true });
    } else inline.push(...gaps(row, place, carried, starts[place]));
  }
  // With nothing under the words, both lines would start in one place.
  const [under, below] = own;
  if (under && below && below.y - under.y < APART) {
    below.x += ACROSS + 8;
    below.y = under.y;
  }
  spread(inline.filter((mark) => Math.abs(mark.y - y) < 8));
  return [...inline, ...own];
}

/** Keep the marks of a line in reading order, apart and on the screen. */
function spread(marks: Target[]) {
  let least = -Infinity;
  for (const mark of marks) {
    mark.x = Math.max(mark.x, least);
    least = mark.x + APART;
  }
  let most = window.innerWidth - 8;
  for (const mark of marks.toReversed()) {
    mark.x = Math.min(mark.x, most);
    most = mark.x - APART;
  }
}

function measureLine(el: HTMLElement, carried: Carried, offset: number) {
  const boxes =
    "piece" in carried.part.value
      ? [...el.querySelectorAll<HTMLElement>("[data-field-row]")]
      : [el];
  const id = el.closest<HTMLElement>("[data-node-block]")?.dataset.nodeId;
  return boxes.map((box) => {
    const { top, bottom } = box.getBoundingClientRect();
    const marks = targets(box, carried).map((mark) => ({ ...mark, y: mark.y + offset }));
    return { id, top: top + offset, bottom: bottom + offset, marks };
  });
}

/** Keep the original gaps in the outline's coordinates. Measure a line
 * only on entry, before the first preview can change it. */
function pickup(page: HTMLElement, carried: Carried, pointer: () => Pointer, redraw: () => void) {
  stopGliding();
  const { part } = carried;
  const scroller = scrollerOf(page);
  const scroll = () => scroller?.scrollTop ?? 0;
  const start = scroll();
  const lines = [...page.querySelectorAll<HTMLElement>("[data-row-line]")].map((el) => ({
    el,
    height: el.style.height,
    box: el.getBoundingClientRect(),
  }));
  const saved = new Map<HTMLElement, ReturnType<typeof measureLine>>();
  let ids = new Set<string | undefined>();
  let inView = new Set<HTMLElement>();
  let offset = 0;
  function visible() {
    const active = lines.filter(
      ({ box }) => box.bottom >= offset && box.top <= window.innerHeight + offset,
    );
    const fresh = active.filter(({ el }) => !saved.has(el));
    // Hold each row's height first: the marks are measured without the part.
    for (const { el, box } of fresh) el.style.height = box.height + "px";
    const own = fresh.flatMap(({ el }) => [
      ...el.querySelectorAll<HTMLElement>('[data-row-part="' + CSS.escape(part.id) + '"]'),
    ]);
    for (const el of own) el.style.display = "none";
    for (const { el } of fresh) saved.set(el, measureLine(el, carried, offset));
    for (const el of own) el.style.removeProperty("display");
    // Only these fade the part in the hand. Each faded piece is a layer of
    // its own to the browser, and there is one on every row of the page.
    const now = new Set(active.map(({ el }) => el));
    for (const el of inView) if (!now.has(el)) delete el.dataset.inView;
    for (const el of now) if (!inView.has(el)) el.dataset.inView = "";
    inView = now;
    const rows = active.flatMap(({ el }) => saved.get(el) ?? []);
    ids = new Set(rows.map((r) => r.id));
    return rows;
  }
  let rows = visible();
  // The fixed dock is also a destination. Keep its controls clear of
  // the scroll zone so picking up or putting down a part stays still.
  const stop = scrollAtEdge(scroller, () => pointer().clientY, { speed: 4, band: 12 });
  window.addEventListener("scroll", redraw, true);
  return {
    scrollBy(delta: number) {
      if (scroller) scroller.scrollTop += delta;
    },
    get ids() {
      return ids;
    },
    release() {
      stop?.();
      window.removeEventListener("scroll", redraw, true);
      for (const { el, height } of lines) if (saved.has(el)) el.style.height = height;
      for (const el of inView) delete el.dataset.inView;
    },
    at(e: Pointer) {
      const dy = scroll() - start;
      if (dy !== offset) {
        offset = dy;
        rows = visible();
      }
      const over = document.elementFromPoint(e.clientX, e.clientY);
      const zone = within(over, "[data-row-destination]");
      const dest = zone?.dataset.rowDestination;
      if (zone && dest !== undefined && isDestination(dest)) return inZone(e, carried, zone, dest);
      if (within(over, "[data-arrange]")) return { marks: [], hit: undefined, row: undefined };
      const y = e.clientY + dy;
      const away = (r: { top: number; bottom: number }) => Math.max(r.top - y, y - r.bottom, 0);
      const row = rows.toSorted((a, b) => away(a) - away(b))[0];
      const marks = row?.marks.map((mark) => ({ ...mark, y: mark.y - dy })) ?? [];
      return { marks, hit: nearest(e, marks), row: row?.id };
    },
  };
}

function nearest(e: Pointer, marks: Target[]) {
  // Below the words is nearer to what is under them than to what is beside them.
  const distance = ({ x, y, across }: Target) =>
    across === true
      ? Math.max((y - e.clientY) * 60, (e.clientY - y) * 20) + 5
      : Math.abs(e.clientX - x) + Math.abs(e.clientY - y) * 35;
  const aside = ({ x }: Target) => Math.abs(e.clientX - x - ACROSS / 2);
  return marks.toSorted((a, b) => distance(a) - distance(b) || aside(a) - aside(b))[0];
}

/** Over a slot or the list of what is off the row. The list keeps its own
 * order, so there is only being in it. */
function inZone(e: Pointer, carried: Carried, zone: HTMLElement, place: Destination) {
  const { left, top } = (zone.lastElementChild ?? zone).getBoundingClientRect();
  const stacked = zone.dataset.stacked !== undefined;
  const empty = { x: left + (stacked ? 0 : 2), y: top + (stacked ? 2 : 12) };
  const marks = place === "out" ? [] : gaps(zone, place, carried, empty, stacked);
  const hit = nearest(e, marks) ?? { place, ...empty };
  return {
    marks: marks.filter((mark) => mark === hit && fits(carried.part.value, place)),
    hit,
    row: undefined,
  };
}

export interface Drag {
  row: string | undefined;
  part: Placement;
  marks: Target[];
  hit: Target | undefined;
  point: Pointer;
}

function newTarget(previous: Drag | null, hit: Target | undefined, row: string | undefined) {
  return (
    !previous ||
    hit?.place !== previous.hit?.place ||
    hit?.before !== previous.hit?.before ||
    (hit !== undefined &&
      onOwnLine(hit.place) &&
      (row !== previous.row || hit.y !== previous.hit?.y))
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

/** The bar holds the pointer during a drag, so its cursor shows wherever the
 * pointer goes. A rule for the cursor of everything would style every row
 * again. The bar's own element has no box, and so no cursor. */
function gripOf(bar: HTMLElement) {
  const holder = bar.querySelector<HTMLElement>(":scope > div") ?? bar;
  return {
    take: (pointer: number) => {
      holder.setPointerCapture(pointer);
      holder.style.cursor = "grabbing";
    },
    letGo: (pointer: number) => {
      if (holder.hasPointerCapture(pointer)) holder.releasePointerCapture(pointer);
      holder.style.removeProperty("cursor");
    },
  };
}

/** The preview can unmount the part. A touch keeps its original target,
 * but pointer events can follow the editor until lift. A swipe before
 * the hold completes still scrolls the page. */
function hold(
  e: PointerEvent,
  part: HTMLElement,
  take: (pointer: number) => void,
  start: (event: PointerEvent) => void,
  pan: (dy: number) => void,
) {
  let held = false;
  let second: Touch | undefined;
  function preventScroll(event: TouchEvent) {
    if (held) event.preventDefault();
  }
  // Let another finger move the outline without handing the gesture to
  // the browser, which would cancel the pointer holding the part.
  function panWithSecondFinger(event: TouchEvent) {
    if (!held || event.touches.length < 2) return;
    const touch = event.changedTouches[0];
    if (!touch) return;
    if (event.type === "touchstart") {
      second = touch;
    } else if (second?.identifier === touch.identifier) {
      event.preventDefault();
      pan(second.clientY - touch.clientY);
      second = touch;
    }
  }
  part.addEventListener("touchmove", preventScroll, { capture: true, passive: false });
  window.addEventListener("touchstart", panWithSecondFinger, true);
  window.addEventListener("touchmove", panWithSecondFinger, { capture: true, passive: false });
  const timer = window.setTimeout(() => {
    held = true;
    if (e.target instanceof window.Element && e.target.hasPointerCapture(e.pointerId))
      take(e.pointerId);
    start(e);
  }, 220);
  return () => {
    clearTimeout(timer);
    part.removeEventListener("touchmove", preventScroll, true);
    window.removeEventListener("touchstart", panWithSecondFinger, true);
    window.removeEventListener("touchmove", panWithSecondFinger, true);
  };
}

interface Act {
  readonly show: (drag: Drag | null) => void;
  readonly pick: (part: string, el: HTMLElement) => void;
  readonly apply: (part: Placement, to: Destination, before?: string | null) => void;
}

/** Carry the parts of a page and its bar with the pointer, until the returned
 * function is called. */
function dragIn(
  bar: HTMLElement,
  page: HTMLElement,
  parts: () => RowLayout,
  { show, pick, apply }: Act,
) {
  const grip = gripOf(bar);
  const preview = previewIn(parts);
  let picked: ReturnType<typeof pickup> | undefined;
  const root = page.parentElement;
  const partAt = (el: Element | null) =>
    parts().placements.find((p) => p.id === el?.getAttribute("data-row-part"));
  let pressed: { start: PointerEvent; part: Placement } | null = null;
  let live: Drag | null = null;
  let releaseHold: (() => void) | undefined;
  let carried = false;
  let change: PlacementChange | undefined;

  function hover(e: Pointer) {
    if (!pressed) return;
    const { part } = pressed;
    carried = true;
    const pointer = () => live?.point ?? e;
    picked ??= pickup(page, { part, layout: parts() }, pointer, () => hover(pointer()));
    const visible = picked.ids;
    const next = { part, point: e, ...picked.at(e) };
    const { hit, row } = next;
    const { ids } = picked;
    const moved = newTarget(live, hit, row);
    if (moved) change = changeFor(parts(), part, hit);
    live = next;
    if (!moved && visible === ids) {
      show(next);
      return;
    }
    // The rows and the marks change in one frame, and what moves glides.
    flushSync(() => {
      preview.show(change, ids, hit && onOwnLine(hit.place) ? { hit, row } : undefined);
      show(next);
    });
  }
  function down(e: PointerEvent) {
    if (pressed || !e.isPrimary || e.button !== 0) return;
    carried = false;
    const el = within(e.target, item);
    const part = partAt(el);
    if (!el || !part || root?.contains(el) !== true) return;
    pressed = { part, start: e };
    if (e.pointerType === "touch")
      releaseHold = hold(e, el, grip.take, hover, (dy) => picked?.scrollBy(dy));
  }
  function cancel(commit: (reset: () => void) => void = flushSync) {
    releaseHold?.();
    releaseHold = undefined;
    if (pressed) grip.letGo(pressed.start.pointerId);
    pressed = null;
    if (!live) return;
    live = null;
    commit(() => {
      preview.show();
      show(null);
    });
    // Only now, so that what the drop moves glides from where it was seen.
    picked?.release();
    picked = undefined;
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
      grip.take(e.pointerId);
    }
    hover(e);
  }
  function release(e: PointerEvent) {
    if (e.pointerId !== pressed?.start.pointerId) return;
    const done = live;
    const hit = e.type === "pointerup" ? picked?.at(e).hit : undefined;
    cancel();
    if (!done || !hit || (hit.place === "out" && done.part.place === "out")) return;
    apply(done.part, hit.place, hit.before ?? null);
  }
  function click(e: MouseEvent) {
    const dropped = carried && e.detail !== 0;
    carried = false;
    const el = within(e.target, item);
    const part = partAt(el);
    if (!el || !part || (dropped ? root : page)?.contains(el) !== true) return;
    e.preventDefault();
    e.stopPropagation();
    if (!dropped) pick(part.id, el);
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
    cancel((reset) => reset());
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
    return dragIn(bar, sibling, () => currentLayout.current, { show, pick, apply });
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
    handle(
      on: string,
      { id, place, quiet }: { id: string; place: Place; quiet: boolean },
      content: ReactNode,
    ) {
      const part = parts().placements.find((p) => p.id === id);
      if (!part || part.value.fixed === true) return content;
      const floating =
        overlay?.row === on && move?.id === id && place === move.place ? overlay.hit : undefined;
      return (
        <span
          role="button"
          tabIndex={-1}
          data-quiet={quiet || undefined}
          style={floating && { top: floating.y + 3, left: floating.x, opacity: 1 }}
          aria-label={part.value.label}
          data-row-part={id}
          data-row-place={place}
          className={cn(
            "inline-flex max-w-full cursor-grab select-none items-center data-quiet:opacity-45",
            // Its edge takes no room, and stays within its own row, clear of the next.
            "after:pointer-events-none after:absolute after:-inset-x-0.5 after:inset-y-px after:rounded-sm after:border after:border-dashed after:border-foreground/25 hover:after:border-2 hover:after:border-solid hover:after:border-primary",
            // On a card of its own over the row below, which keeps its place.
            floating
              ? "pointer-events-none fixed z-10 rounded-sm bg-popover px-1 shadow-raised"
              : "relative",
          )}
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
