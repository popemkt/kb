/**
 * Where the points are on a page, measured from the marks its components
 * carry (`pointMark`): the page is the picture, so a point that moves, or
 * one an extension just declared, is found where it is.
 */
import { useEffect, useState } from "react";
import { POINT_MARK_SELECTOR, pointsMarkedOn } from "@kb/ui-sdk";

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** One point, and every box on screen it is drawn in. */
export interface Mark {
  readonly point: string;
  readonly boxes: readonly Box[];
}

export interface Badge {
  readonly point: string;
  readonly number: number;
  readonly x: number;
  readonly y: number;
}

/** A box as much of it as the window shows, or null when none of it does. */
function shown(box: Box, width: number, height: number): Box | null {
  const x = Math.max(0, box.x);
  const y = Math.max(0, box.y);
  const right = Math.min(width, box.x + box.width);
  const bottom = Math.min(height, box.y + box.height);
  return right - x < 4 || bottom - y < 4 ? null : { x, y, width: right - x, height: bottom - y };
}

/** Rows this close count as one line, so marks beside each other number left to right. */
const LINE = 24;

const byPlace = (a: Box, b: Box) =>
  Math.floor(a.y / LINE) - Math.floor(b.y / LINE) || a.x - b.x || a.y - b.y;

/** The marks on screen in `doc`, in reading order. */
function readMarks(doc: Document): readonly Mark[] {
  const view = doc.defaultView;
  if (view === null) return [];
  const found = new Map<string, Box[]>();
  for (const element of doc.querySelectorAll(POINT_MARK_SELECTOR)) {
    if (element.closest("[inert]") !== null) continue;
    const box = shown(element.getBoundingClientRect(), view.innerWidth, view.innerHeight);
    if (box === null) continue;
    for (const point of pointsMarkedOn(element))
      found.set(point, [...(found.get(point) ?? []), box]);
  }
  return [...found]
    .map(([point, boxes]) => ({ point, boxes: boxes.toSorted(byPlace) }))
    .toSorted((a, b) => {
      const [first, second] = [a.boxes[0], b.boxes[0]];
      return first === undefined || second === undefined ? 0 : byPlace(first, second);
    });
}

/**
 * A numbered badge for each mark, at the corner of its first box, in
 * `scale`d pixels; one that would cover another moves right of it. A badge
 * covers up to the very `x + size` the next one is moved to, so a fraction's
 * rounding cannot leave the moved one covering still, to be moved for ever.
 */
export function placeBadges(marks: readonly Mark[], scale: number, size: number): readonly Badge[] {
  const placed: Badge[] = [];
  marks.forEach(({ point, boxes }, index) => {
    const box = boxes[0];
    if (box === undefined) return;
    const y = box.y * scale;
    let x = box.x * scale;
    const covers = () =>
      placed.find(
        (other) => x < other.x + size && other.x < x + size && Math.abs(other.y - y) < size,
      );
    for (let hit = covers(); hit !== undefined; hit = covers()) x = hit.x + size;
    placed.push({ point, number: index + 1, x, y });
  });
  return placed;
}

/** The point whose smallest box holds (`x`, `y`): what a press there is about. */
export function markAt(marks: readonly Mark[], x: number, y: number): string | null {
  const held = marks.flatMap(({ point, boxes }) =>
    boxes
      .filter(
        (box) => x >= box.x && y >= box.y && x <= box.x + box.width && y <= box.y + box.height,
      )
      .map((box) => ({ point, area: box.width * box.height })),
  );
  return held.toSorted((a, b) => a.area - b.area)[0]?.point ?? null;
}

/** The marks on screen in `doc`, measured again whenever it changes, scrolls or is resized. */
export function useMarks(doc: Document | null): readonly Mark[] {
  const [marks, setMarks] = useState<readonly Mark[]>([]);
  useEffect(() => {
    const view = doc?.defaultView;
    if (doc === null || view === null || view === undefined) return undefined;
    let frame = 0;
    let last = "";
    const measure = () => {
      frame = 0;
      const next = readMarks(doc);
      const read = JSON.stringify(next);
      if (read === last) return;
      last = read;
      setMarks(next);
    };
    const ask = () => {
      if (frame === 0) frame = view.requestAnimationFrame(measure);
    };
    const observer = new MutationObserver(ask);
    observer.observe(doc.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["class", "style", "inert"],
    });
    const moves = ["scroll", "transitionend"] as const;
    for (const move of moves) doc.addEventListener(move, ask, true);
    view.addEventListener("resize", ask);
    ask();
    return () => {
      if (frame !== 0) view.cancelAnimationFrame(frame);
      observer.disconnect();
      for (const move of moves) doc.removeEventListener(move, ask, true);
      view.removeEventListener("resize", ask);
      setMarks([]);
    };
  }, [doc]);
  return marks;
}
