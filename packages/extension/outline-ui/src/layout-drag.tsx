import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { rowsNear, stopGliding } from "./layout-glide";
import type { Preview } from "./layout-preview";
import {
  fits,
  isDestination,
  moveIn,
  positions,
  type Destination,
  type Hand,
  type Placement,
  type PlacementChange,
} from "./row-layout";
import { useLayoutSession } from "./row-layout-session";

type Pointer = Pick<PointerEvent, "clientX" | "clientY" | "pointerType">;

interface Spot {
  readonly place: Destination;
  /** The part it lands before, or null for the end of the place. Off the row there is no order. */
  readonly before?: string | null;
}

export interface Drag {
  readonly part: Placement;
  readonly point: Pointer;
  /** Where it would land. Nothing away from the example row and the list below it. */
  readonly spot: Spot | undefined;
}

type Changes = readonly PlacementChange[];

const item = "[data-row-part]";
const within = (target: EventTarget | null, selector: string) =>
  target instanceof window.Element ? target.closest<HTMLElement>(selector) : null;

/** Away from a place by this much, upwards or downwards, counts as three times as far sideways. */
const STEEP = 3;
/** These places grow to the left, towards the words. */
const LEFTWARDS: ReadonlySet<Destination> = new Set(["right", "end"]);
/** This close to the example row still means the example row. */
const REACH = 40;

/** Measure the places once, as they are without the part, so that what is
 * aimed at stays where it is while the example shows the result. */
function pickup(editor: HTMLElement, { layout }: Hand, part: Placement) {
  stopGliding();
  const example = editor.querySelector<HTMLElement>("[data-example]");
  const dock = editor.querySelector<HTMLElement>('[data-row-destination="out"]');
  if (!example || !dock) return () => undefined;
  const own = example.querySelector<HTMLElement>('[data-row-part="' + CSS.escape(part.id) + '"]');
  // Its own place closes up without it, by as much as the part is wide. Half of
  // that keeps it where it was until the pointer really passes a neighbour.
  const half = (own?.getBoundingClientRect().width ?? 0) / 2;
  const home = own?.closest("[data-row-destination]")?.getBoundingClientRect();
  if (own) own.style.display = "none";
  const { top, right, bottom, left } = example.getBoundingClientRect();
  const wells = [...example.querySelectorAll<HTMLElement>("[data-row-destination]")].flatMap(
    (well) => {
      const place = well.dataset.rowDestination;
      if (place === undefined || !isDestination(place) || !fits(part.value, place)) return [];
      const at = new Map(
        [...well.querySelectorAll<HTMLElement>(item)].map((el) => [
          el.dataset.rowPart,
          el.getBoundingClientRect(),
        ]),
      );
      const gaps = positions(layout, part, place).map(({ before }) => ({
        before: before?.id ?? null,
        box: before && at.get(before.id),
      }));
      const box = well.getBoundingClientRect();
      if (!home || place !== part.place) return [{ place, gaps, box }];
      // Its own place still reaches as far as it did with the part, and comes
      // before a neighbour that has moved up into that room.
      const [from, to] = [Math.min(box.left, home.left), Math.max(box.right, home.right)];
      return [{ place, gaps, box: new DOMRect(from, box.top, to - from, box.height) }];
    },
  );
  own?.style.removeProperty("display");
  return ({ clientX: x, clientY }: Pointer): Spot | undefined => {
    const list = dock.getBoundingClientRect();
    const listed = x >= list.left && x <= list.right;
    if (listed && clientY >= list.top && clientY <= list.bottom) return { place: "out" };
    // The page can scroll below, or take the editor along on a low window.
    const y = clientY + top - example.getBoundingClientRect().top;
    if (y < top - REACH || y > bottom + REACH) return undefined;
    if (x < left - REACH || x > right + REACH) return undefined;
    const away = ({ box }: (typeof wells)[number]) =>
      Math.max(box.left - x, 0, x - box.right) + STEEP * Math.max(box.top - y, 0, y - box.bottom);
    const [well] = wells.toSorted(
      (a, b) =>
        away(a) - away(b) || Number(b.place === part.place) - Number(a.place === part.place),
    );
    if (!well) return undefined;
    const boxes = well.gaps.flatMap((gap) => gap.box ?? []);
    const line = Math.max(
      Math.min(
        y,
        ...boxes
          .map((box) => box.bottom)
          .toSorted((a, b) => b - a)
          .slice(0, 1),
      ),
      Math.min(...boxes.map((box) => box.top)),
    );
    const shift = well.place === part.place ? half : 0;
    const on = LEFTWARDS.has(well.place) ? x + shift : x - shift;
    const next = well.gaps.find(
      ({ box }) => !box || line < box.top || (line <= box.bottom && on < box.left + box.width / 2),
    );
    return { place: well.place, before: (next ?? well.gaps.at(-1))?.before ?? null };
  };
}

interface Act {
  readonly preview: Preview | undefined;
  readonly hand: () => Hand;
  readonly show: (drag: Drag | null) => void;
  readonly draft: (changes: Changes | undefined) => void;
  readonly drop: (part: Placement, spot: Spot) => Promise<unknown> | undefined;
}

/** Hold the pointer, so that its cursor shows wherever it goes and a part
 * drawn anew in another place loses nothing. */
function grab(editor: HTMLElement, { pointerId }: PointerEvent, on: boolean) {
  editor.style.cursor = on ? "grabbing" : "";
  try {
    if (on) editor.setPointerCapture(pointerId);
    else editor.releasePointerCapture(pointerId);
  } catch {
    // The pointer is gone already. Its last event says so to the listeners.
  }
}

/** The click that ends a drag is not a press of what is under it. Returns what says a drag ended. */
function withoutItsClick(all: AddEventListenerOptions) {
  let dropped = false;
  window.addEventListener("pointerdown", () => (dropped = false), all);
  window.addEventListener(
    "click",
    (e) => {
      if (dropped && e.detail !== 0) {
        e.preventDefault();
        e.stopPropagation();
      }
      dropped = false;
    },
    all,
  );
  return () => {
    dropped = true;
  };
}

/** Carry the parts of the example row and of the list below it with the
 * pointer, until the returned function is called. */
function dragIn(editor: HTMLElement, { preview, hand, show, draft, drop }: Act) {
  const page = editor.closest("[data-arrange]")?.nextElementSibling ?? null;
  let pressed: { readonly start: PointerEvent; readonly part: Placement } | null = null;
  let aim: ReturnType<typeof pickup> | undefined;
  let live: Drag | null = null;
  let changes: Changes | undefined;
  let timer = 0;
  const signal = new AbortController();
  const all = { signal: signal.signal, capture: true };
  const ended = withoutItsClick(all);

  /** The example and the rows near the screen show the change in one frame. */
  function follow(next: Changes | undefined) {
    changes = next;
    preview?.show(next, new Set(rowsNear(page)));
    draft(next);
  }
  function hover(point: Pointer) {
    if (!pressed) return;
    const { part } = pressed;
    aim ??= pickup(editor, hand(), part);
    const spot = aim(point);
    const moved = !live || live.spot?.place !== spot?.place || live.spot?.before !== spot?.before;
    const next = { part, point, spot };
    live = next;
    if (!moved) return show(next);
    flushSync(() => {
      follow(spot && moveIn(hand(), part, spot.place, spot.before));
      show(next);
    });
  }
  function lift(e: PointerEvent) {
    grab(editor, e, true);
    hover(e);
  }
  function letGo() {
    clearTimeout(timer);
    if (pressed) grab(editor, pressed.start, false);
    pressed = null;
    live = null;
    aim = undefined;
  }
  function cancel() {
    if (!pressed) return;
    const held = live;
    letGo();
    if (!held) return;
    flushSync(() => {
      follow(undefined);
      show(null);
    });
  }
  /** Once a finger holds a part, the browser must not take the touch to scroll. */
  const hold = (e: Event) => {
    if (live) e.preventDefault();
  };
  function down(e: PointerEvent) {
    if (pressed || !e.isPrimary || e.button !== 0) return;
    const el = within(e.target, item);
    const part = hand().layout.placements.find((p) => p.id === el?.dataset.rowPart);
    if (!el || !part) return;
    pressed = { part, start: e };
    // A swipe before this scrolls the list. The part keeps its touch until lift.
    if (e.pointerType !== "touch") return;
    timer = window.setTimeout(() => lift(e), 220);
    // Its touches keep going to what was pressed, even once the part is drawn
    // anew elsewhere and what was pressed is gone from the page.
    e.target?.addEventListener("touchmove", hold, { signal: signal.signal, passive: false });
  }
  function track(e: PointerEvent) {
    if (!pressed || pressed.start.pointerId !== e.pointerId) return;
    if (live) {
      hover(e);
      return;
    }
    const { start } = pressed;
    if (Math.hypot(start.clientX - e.clientX, start.clientY - e.clientY) < 5) return;
    if (start.pointerType === "touch") cancel();
    else lift(e);
  }
  function release(e: PointerEvent) {
    if (!pressed || pressed.start.pointerId !== e.pointerId) return;
    if (!live || !live.spot || e.type !== "pointerup") {
      if (live) ended();
      cancel();
      return;
    }
    const { part, spot } = live;
    const drawn = changes;
    ended();
    letGo();
    flushSync(() => show(null));
    // The draft stays until the saved layout says the same, so nothing jumps back.
    const settle = () => {
      if (changes === drawn) follow(undefined);
    };
    void Promise.resolve(drop(part, spot)).finally(settle);
  }
  function key(e: KeyboardEvent) {
    if (e.key !== "Escape" || !pressed) return;
    e.preventDefault();
    e.stopPropagation();
    cancel();
  }
  editor.addEventListener("pointerdown", down, all);
  window.addEventListener("pointermove", track, all);
  window.addEventListener("pointerup", release, all);
  window.addEventListener("pointercancel", release, all);
  window.addEventListener("keydown", key, all);
  // Rows that come into view during a drag follow it too.
  const scrolled = () => {
    if (live && changes) preview?.show(changes, new Set(rowsNear(page)));
  };
  window.addEventListener("scroll", scrolled, all);
  return () => {
    signal.abort();
    letGo();
    preview?.show();
  };
}

/** The part in the hand, and the change the example shows for it. */
export function useDrag(
  hand: Hand,
  move: (part: Placement, to: Destination, before?: string | null) => Promise<unknown> | undefined,
) {
  const editor = useRef<HTMLDivElement>(null);
  const [drag, show] = useState<Drag | null>(null);
  const [changes, draft] = useState<Changes>();
  const current = useRef(hand);
  useLayoutEffect(() => {
    current.current = hand;
  });
  const drop = useEffectEvent((part: Placement, { place, before }: Spot) =>
    move(part, place, before),
  );
  useLayoutEffect(
    () =>
      editor.current
        ? dragIn(editor.current, {
            preview: useLayoutSession.getState()?.preview,
            hand: () => current.current,
            show,
            draft,
            drop,
          })
        : undefined,
    [],
  );
  return { editor, drag, changes };
}
