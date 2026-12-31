import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { stopGliding } from "./layout-glide";

/** What a press takes up: a key of the row, by where it stands, or a spare one, by its id. */
export interface Taken {
  readonly id: string;
  /** Where it stands in the row; null for a spare one. */
  readonly from: number | null;
}

/** A key in the hand, and where it would go: counted without it, null for off the row. */
export interface Carry extends Taken {
  readonly to: number | null;
  readonly x: number;
  readonly y: number;
  readonly byFinger: boolean;
}

/** This far above the row, or beside it, still means the row. */
const REACH = 44;
/** A finger's width of a key: what one more takes in the row. */
const KEY = 46;

const piecesIn = (row: HTMLElement) => [...row.querySelectorAll<HTMLElement>("[data-key-at]")];

/**
 * Measure the row once, as it is without the key taken up, so that what is
 * aimed at stays where it is while the row shows the result. It is given the
 * line one more key may need first, so that it does not grow under the hand.
 */
function aimIn(row: HTMLElement, { from }: Taken): (x: number, y: number) => number | null {
  stopGliding();
  const all = piecesIn(row);
  const own = from === null ? undefined : all.find((el) => el.dataset.keyAt === String(from));
  const last = all.at(-1)?.getBoundingClientRect();
  const more =
    from === null && last !== undefined && last.right + KEY > row.getBoundingClientRect().right;
  row.style.minHeight = `${row.offsetHeight + (more ? KEY : 0)}px`;
  const home = own?.getBoundingClientRect();
  if (own) own.style.display = "none";
  const { top, right, bottom, left } = row.getBoundingClientRect();
  const others = all
    .filter((el) => el !== own)
    .map((el) => {
      const box = el.getBoundingClientRect();
      const at = Number(el.dataset.keyAt);
      const after = from !== null && at > from;
      // Its place closes up without it. Half of that keeps it at home until a neighbour is really passed.
      const half = after ? (home?.width ?? 0) / 2 : 0;
      return {
        at: after ? at - 1 : at,
        x: box.x + box.width / 2 + half,
        y: box.y + box.height / 2,
      };
    });
  own?.style.removeProperty("display");
  return (x, y) => {
    if (y < top - REACH || y > bottom + REACH / 4 || x < left - REACH || x > right + REACH)
      return null;
    if (home && x >= home.left && x <= home.right && y >= home.top && y <= home.bottom) return from;
    const near = others.toSorted((a, b) => Math.abs(a.y - y) - Math.abs(b.y - y))[0];
    if (!near) return 0;
    const line = others.filter((other) => Math.abs(other.y - near.y) < KEY / 2);
    const next = line.find((other) => x < other.x);
    return next?.at ?? (line.at(-1)?.at ?? -1) + 1;
  };
}

interface Act {
  readonly show: (carry: Carry | null) => void;
  readonly drop: (carry: Carry) => void;
  readonly tap: (taken: Taken) => void;
}

/**
 * Carry the keys in `dock`, which hold `order`, with the pointer: how to put
 * back the one in the hand, and how to stop.
 */
function carryIn(
  dock: HTMLElement,
  order: readonly string[],
  { show, drop, tap }: Act,
): { readonly cancel: () => void; readonly stop: () => void } {
  let pressed: {
    readonly taken: Taken;
    readonly start: PointerEvent;
    /** A swipe from here scrolls: a finger holds the key a moment to take it up. */
    readonly hold: boolean;
  } | null = null;
  let live: Carry | null = null;
  let aim: ReturnType<typeof aimIn> | undefined;
  let timer = 0;
  const row = () => dock.querySelector<HTMLElement>("[data-key-row]");
  const signal = new AbortController();

  function hover({ clientX: x, clientY: y, pointerType }: PointerEvent) {
    const el = row();
    if (!pressed || !el) return;
    aim ??= aimIn(el, pressed.taken);
    live = { ...pressed.taken, to: aim(x, y), x, y, byFinger: pointerType !== "mouse" };
    show(live);
  }
  function letGo() {
    clearTimeout(timer);
    row()?.style.removeProperty("min-height");
    pressed = null;
    live = null;
    aim = undefined;
  }
  function cancel() {
    const held = live;
    letGo();
    if (held) show(null);
  }
  function down(e: PointerEvent) {
    const el = e.target instanceof Element ? e.target.closest<HTMLElement>("[data-key-id]") : null;
    if (pressed || !e.isPrimary || e.button !== 0 || !el) return;
    const { keyId = "", keyAt } = el.dataset;
    const from = keyAt === undefined ? null : Number(keyAt);
    const scrolls = from === null || el.closest("[data-scrolls]") !== null;
    const hold = e.pointerType === "touch" && scrolls;
    const taken = { id: from === null ? keyId : (order[from] ?? keyId), from };
    pressed = { taken, start: e, hold };
    dock.setPointerCapture(e.pointerId);
    if (hold) timer = window.setTimeout(() => hover(e), 220);
  }
  function track(e: PointerEvent) {
    if (pressed?.start.pointerId !== e.pointerId) return;
    if (live) return hover(e);
    const { start, hold } = pressed;
    if (Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY) < 6) return;
    if (hold) cancel();
    else hover(e);
  }
  function release(e: PointerEvent) {
    if (pressed?.start.pointerId !== e.pointerId) return;
    const { taken } = pressed;
    const held = live;
    letGo();
    if (held) drop(held);
    else tap(taken);
  }
  const all = { signal: signal.signal };
  dock.addEventListener("pointerdown", down, all);
  dock.addEventListener("pointermove", track, all);
  dock.addEventListener("pointerup", release, all);
  dock.addEventListener("pointercancel", cancel, all);
  // What is in the hand moves alone: the list under it no longer scrolls.
  const still = (e: Event) => {
    if (live) e.preventDefault();
  };
  dock.addEventListener("touchmove", still, { ...all, passive: false });
  return {
    cancel,
    stop: () => {
      signal.abort();
      cancel();
    },
  };
}

/**
 * The key in the hand in the element the ref is on. `drop` and `tap` say what
 * becomes of one. It was taken from `order`, as the row is stored: when that
 * changes under the hand, it goes back.
 */
export function useCarriedKey(order: string, act: Pick<Act, "drop" | "tap">) {
  const dock = useRef<HTMLDivElement>(null);
  const [carry, show] = useState<Carry | null>(null);
  const drop = useEffectEvent((held: Carry) => {
    show(null);
    act.drop(held);
  });
  const tap = useEffectEvent((taken: Taken) => act.tap(taken));
  const hand = useRef<ReturnType<typeof carryIn>>(null);
  useLayoutEffect(() => {
    if (dock.current) hand.current = carryIn(dock.current, order.split(" "), { show, drop, tap });
    return () => hand.current?.stop();
  }, [order]);
  return { dock, carry, putBack: () => hand.current?.cancel() };
}
