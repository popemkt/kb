/**
 * The room a graph's frame leaves its drawing clear of the toolbar and the
 * legend that float over it (`clearRooms`). Most renderers pan, so a node
 * under the legend is brought out from under it; one that cannot (the treemap)
 * draws in the largest clear room, which the frame keeps on its stage.
 */
import { clearRooms, coveredBy } from "@kb/ui-sdk";
import { useEffect, useRef, type RefObject } from "react";

/** The frame's margin, and the space kept between its chrome and the drawing, CSS px. */
const MARGIN = 12;
const GAP = 8;

const ROOM_TOP = "--graph-room-top";
const ROOM_RIGHT = "--graph-room-right";
const ROOM_LEFT = "--graph-room-left";

/** What a drawing that cannot pan pads itself by, so it stands in the room; the frame's own margin without one. */
export const CLEAR_OF_CHROME = {
  paddingTop: `var(${ROOM_TOP}, ${MARGIN}px)`,
  paddingRight: `var(${ROOM_RIGHT}, ${MARGIN}px)`,
  paddingLeft: `var(${ROOM_LEFT}, ${MARGIN}px)`,
} as const;

type Room = ReturnType<typeof clearRooms>[number];

const areaOf = ({ left, top, right, bottom }: Room) => (right - left) * (bottom - top);

/**
 * How far in from a stage of `size` its largest room clear of the `covered`
 * boxes stands. They stand along its top, so the room reaches its foot.
 */
export function drawingRoom(
  { width, height }: { readonly width: number; readonly height: number },
  covered: readonly Room[],
): { readonly top: number; readonly right: number; readonly left: number } {
  const whole = { left: MARGIN, top: MARGIN, right: width - MARGIN, bottom: height - MARGIN };
  const [largest = whole] = clearRooms(whole, covered, GAP).toSorted(
    (a, b) => areaOf(b) - areaOf(a),
  );
  return { top: largest.top, right: width - largest.right, left: largest.left };
}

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
      const drawn = stage.current;
      if (drawn === null) return;
      const size = { width: drawn.clientWidth, height: drawn.clientHeight };
      const { top, right, left } = drawingRoom(size, coveredBy(drawn));
      drawn.style.setProperty(ROOM_TOP, `${top}px`);
      drawn.style.setProperty(ROOM_RIGHT, `${right}px`);
      drawn.style.setProperty(ROOM_LEFT, `${left}px`);
    });
    return () => observer.current?.disconnect();
  }, [stage]);
  useEffect(() => {
    const chrome = row.current;
    const watch = observer.current;
    if (stage.current === null || chrome === null || watch === null) return;
    // Observing what is observed already says nothing new; what has left the row is let go.
    watch.disconnect();
    for (const el of [stage.current, ...chrome.children]) watch.observe(el);
  });
}
