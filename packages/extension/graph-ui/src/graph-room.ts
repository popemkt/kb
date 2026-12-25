/**
 * The room a graph's frame leaves its drawing clear of the toolbar and the
 * legend that float over it. Most renderers pan, so a node under the legend
 * is brought out from under it; one that cannot (the treemap) starts its
 * drawing where the room does, `ROOM_TOP` down and `ROOM_LEFT` in.
 */
import { useEffect, useRef, type RefObject } from "react";

const ROOM_TOP = "--graph-room-top";
const ROOM_LEFT = "--graph-room-left";

/** What a drawing that cannot pan pads itself by, so it starts where the room does; the frame's own margin without one. */
export const CLEAR_OF_CHROME = {
  paddingTop: `var(${ROOM_TOP}, 12px)`,
  paddingLeft: `var(${ROOM_LEFT}, 12px)`,
} as const;

/** The frame's margin, and the space kept between its chrome and the drawing, CSS px. */
const MARGIN = 12;
const GAP = 8;

interface Box {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Where the drawing starts in a stage of `stage`'s size whose toolbar and
 * legend (none while nothing needs one) stand at its top: below them both, or
 * below the toolbar and beside the legend, whichever leaves it more.
 */
export function clearRoom(
  stage: { readonly width: number; readonly height: number },
  toolbar: Box,
  legend: Box | null,
): { readonly top: number; readonly left: number } {
  const under = (box: Box) => box.top + box.height + GAP;
  const beside = { top: under(toolbar), left: MARGIN };
  if (legend === null) return beside;
  const below = { top: Math.max(under(toolbar), under(legend)), left: MARGIN };
  const right = { top: beside.top, left: legend.left + legend.width + GAP };
  const area = ({ top, left }: typeof below) =>
    Math.max(0, stage.width - left) * Math.max(0, stage.height - top);
  return area(right) > area(below) ? right : below;
}

/** An element's box in its stage, whose chrome row it stands in. */
const boxIn = (row: HTMLElement, el: HTMLElement): Box => ({
  left: row.offsetLeft + el.offsetLeft,
  top: row.offsetTop + el.offsetTop,
  width: el.offsetWidth,
  height: el.offsetHeight,
});

/**
 * Keep the stage's room current as it, its toolbar or its legend changes
 * size. `row` holds the toolbar and then the legend, which comes and goes, so
 * after each render the observer follows whatever stands in it now.
 */
export function useGraphRoom(
  stage: RefObject<HTMLElement | null>,
  row: RefObject<HTMLElement | null>,
): void {
  const observer = useRef<ResizeObserver | null>(null);
  useEffect(() => {
    if (typeof ResizeObserver === "undefined") return undefined;
    observer.current = new ResizeObserver(() => {
      const chrome = row.current;
      if (stage.current === null || chrome === null) return;
      const [toolbar, legend] = [...chrome.children].filter((el) => el instanceof HTMLElement);
      if (toolbar === undefined) return;
      const { clientWidth: width, clientHeight: height, style } = stage.current;
      const held = legend === undefined ? null : boxIn(chrome, legend);
      const { top, left } = clearRoom({ width, height }, boxIn(chrome, toolbar), held);
      style.setProperty(ROOM_TOP, `${top}px`);
      style.setProperty(ROOM_LEFT, `${left}px`);
    });
    return () => observer.current?.disconnect();
  }, [stage, row]);
  useEffect(() => {
    const chrome = row.current;
    const watch = observer.current;
    if (stage.current === null || chrome === null || watch === null) return;
    // Observing what is observed already says nothing new; what has left the row is let go.
    watch.disconnect();
    for (const el of [stage.current, ...chrome.children]) watch.observe(el);
  });
}
