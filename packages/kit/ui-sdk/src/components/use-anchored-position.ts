import { useLayoutEffect, useState, type CSSProperties } from "react";
import { isTextEntry } from "../lib/dom";
import { followVisibleArea, visibleArea, type VisibleArea } from "../lib/viewport";

/** The gap between an anchor and what floats from it, unless its opener says otherwise, and the visible area's margin. */
const GAP = 4;
const MARGIN = 8;
/** Below the anchor is the reading direction: flip only when there is less room than this. */
const ROOM_TO_STAY = 180;
/** With less than this on both sides a panel shows too little to use, so it covers the anchor. */
const LEAST_ROOM = 120;

/** What is on the page, read at each placing: a ref, or a lookup (`anchorAt`). */
interface OnPage {
  readonly current: HTMLElement | null;
}

/** An anchor no ref holds, found on the page each time it is asked for, so one drawn again is still found. */
export const anchorAt = (find: () => HTMLElement | null): OnPage => ({
  get current() {
    return find();
  },
});

/** How a panel stands by its anchor, and how far off it, CSS pixels. */
interface Standing {
  /**
   * Under its anchor, or above or over it where that is where it fits: a
   * menu by its button, a list by its field. Or beside it, for an anchor
   * that is one of a column (a tool in a strip), whose neighbours an
   * unfolded panel would cover.
   */
  readonly side?: "under" | "beside";
  readonly gap?: number;
}

type Side = "below" | "above" | "over" | "beside";

/** Where a panel was put, and by what: the edges of its anchor and of the visible area. */
interface Placed {
  readonly by: string;
  readonly side: Side;
  readonly top: number;
}

/** Whether the person is typing in `part` of the page. */
const typedIn = (part: HTMLElement): boolean =>
  isTextEntry(document.activeElement) && part.contains(document.activeElement);

/**
 * The side of its anchor a panel `height` tall goes on: below it, or above
 * it when it does not fit below, the room there is short and there is more
 * above. Over it when it fits neither and neither has room to speak of,
 * unless the anchor `holds` the words being typed. A panel as tall as its
 * room may have been cut to it, so it does not count as fitting.
 */
function sideOf(height: number, below: number, above: number, holds: boolean): Side {
  const fits = (room: number) => height < Math.floor(room);
  const flip = !fits(below) && below < ROOM_TO_STAY && above > below;
  const room = flip ? above : below;
  if (room < LEAST_ROOM && !fits(room) && !holds) return "over";
  return flip ? "above" : "below";
}

/** Where a panel `width` wide starts across: at its anchor's left edge, or off its right one, or its left one where the right has no room. */
function leftOf(at: DOMRect, width: number, area: VisibleArea, side: Side, gap: number): number {
  const last = area.right - MARGIN - width;
  if (side !== "beside") return at.left;
  return at.right + gap <= last ? at.right + gap : at.left - gap - width;
}

/**
 * Puts `panel` by `anchor` inside `area`, as `standing` says, no taller than
 * the room it has. Once above or over its anchor (`was`) it stays there
 * until the anchor or the area moves, and while the person types in it its
 * top does not go down: the filter of a menu stays put as the list under it
 * gets shorter.
 */
function placeBy(
  anchor: HTMLElement,
  panel: HTMLElement,
  area: VisibleArea,
  was: Placed | null,
  standing: Required<Standing>,
): { readonly placed: Placed; readonly style: CSSProperties } {
  const at = anchor.getBoundingClientRect();
  const { gap } = standing;
  const { offsetHeight: height, offsetWidth: width } = panel;
  const start = area.top + MARGIN;
  const end = area.bottom - MARGIN;
  const under = at.bottom + gap;
  const below = end - under;
  const above = at.top - gap - start;
  const by = [at.top, at.bottom, area.top, area.bottom].join(" ");
  const kept = was?.by === by && was.side !== "below" ? was : null;
  const side =
    standing.side === "beside"
      ? "beside"
      : (kept?.side ?? sideOf(height, below, above, typedIn(anchor)));
  const all = end - start;
  const room = { below, above, over: all, beside: all }[side];
  const maxHeight = Math.max(0, Math.min(room, all));
  const shown = Math.min(height, maxHeight);
  const wanted = { below: under, above: at.top - gap - shown, over: under, beside: at.top }[side];
  const inside = Math.max(start, Math.min(wanted, end - shown));
  const top = kept !== null && typedIn(panel) ? Math.min(kept.top, inside) : inside;
  const across = leftOf(at, width, area, side, gap);
  const left = Math.max(area.left + MARGIN, Math.min(across, area.right - MARGIN - width));
  return { placed: { by, side, top }, style: { position: "fixed", top, left, maxHeight } };
}

/**
 * Places a floating panel (a menu, a picker's list, a calendar) by its
 * anchor inside what the person can see (`visibleArea`), as `placeBy` says,
 * and again whenever the anchor, the panel or that area moves or changes
 * size. `position: fixed`, so a scrolling or clipping ancestor (a table cell,
 * a board column) neither clips nor shifts it. One with a transform or a
 * backdrop filter would (it is what a fixed box is placed in), so a panel
 * opened from such a surface is rendered beside it, not in it.
 *
 * Until it has measured — on the server, or in the commit that opens it —
 * this returns undefined and the panel keeps its in-flow fallback placement.
 * The browser never paints that commit, so a panel need not hide in it, and
 * one that does cannot take the focus as it opens.
 */
export function useAnchoredPosition(
  anchor: OnPage,
  floating: OnPage,
  open: boolean,
  { side = "under", gap = GAP }: Standing = {},
): CSSProperties | undefined {
  const [style, setStyle] = useState<CSSProperties | undefined>(undefined);

  useLayoutEffect(() => {
    if (!open) return undefined;
    let was: Placed | null = null;
    const place = () => {
      const by = anchor.current;
      const panel = floating.current;
      if (by === null || panel === null) return;
      const { placed, style: next } = placeBy(by, panel, visibleArea(), was, { side, gap });
      was = placed;
      setStyle(next);
    };
    place();
    // The panel's own size changes with what it shows (a list narrowing).
    const observer =
      typeof ResizeObserver === "undefined" || floating.current === null
        ? null
        : new ResizeObserver(place);
    if (observer !== null && floating.current !== null) observer.observe(floating.current);
    const unfollow = followVisibleArea(place);
    window.addEventListener("scroll", place, true);
    return () => {
      observer?.disconnect();
      unfollow();
      window.removeEventListener("scroll", place, true);
    };
  }, [anchor, floating, open, side, gap]);

  return open ? style : undefined;
}
