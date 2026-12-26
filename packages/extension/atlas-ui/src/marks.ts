/**
 * Where the points are on a page, and what each contribution draws there,
 * measured from the marks its components carry (`pointMark`,
 * `contributionMark`): the page is the picture, so a point that moves, or one
 * an extension just declared, is found where it is.
 */
import { useEffect, useMemo, useState } from "react";
import {
  CONTRIBUTION_MARK_SELECTOR,
  contributionsMarkedOn,
  POINT_MARK_SELECTOR,
  pointsMarkedOn,
  type MarkedContribution,
} from "@kb/ui-sdk";

export interface Box {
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

/** One contribution, and a box on screen it draws. */
interface Piece extends MarkedContribution {
  readonly box: Box;
}

/** What a page draws of the points now: where each is, and what is added there. */
export interface Drawing {
  readonly marks: readonly Mark[];
  readonly pieces: readonly Piece[];
}

/** A point looked at, or one contribution at it. */
export interface Place {
  readonly point: string;
  readonly id?: string;
}

export interface Badge {
  readonly point: string;
  readonly number: number;
  readonly x: number;
  readonly y: number;
}

const NOTHING_DRAWN: Drawing = { marks: [], pieces: [] };

/** A box as much of it as the window shows, or null when none of it does. */
function shown(box: Box, width: number, height: number): Box | null {
  const x = Math.max(0, box.x);
  const y = Math.max(0, box.y);
  const right = Math.min(width, box.x + box.width);
  const bottom = Math.min(height, box.y + box.height);
  return right - x < 4 || bottom - y < 4 ? null : { x, y, width: right - x, height: bottom - y };
}

const hasRoom = (box: Box) => box.width > 0 || box.height > 0;

/**
 * An element's box, or, for one that is laid out as nothing (`display:
 * contents`), the box around its children's. Theirs, not their text's: a
 * name cut short still measures as long as it is written.
 */
export function boxOf(element: Element): Box {
  const own = element.getBoundingClientRect();
  if (hasRoom(own)) return own;
  const held = [...element.children].map(boxOf).filter(hasRoom);
  if (held.length === 0) {
    const text = element.ownerDocument.createRange();
    text.selectNodeContents(element);
    return text.getBoundingClientRect();
  }
  const x = Math.min(...held.map((box) => box.x));
  const y = Math.min(...held.map((box) => box.y));
  return {
    x,
    y,
    width: Math.max(...held.map((box) => box.x + box.width)) - x,
    height: Math.max(...held.map((box) => box.y + box.height)) - y,
  };
}

/** Rows this close count as one line, so marks beside each other number left to right. */
const LINE = 24;

const byPlace = (a: Box, b: Box) =>
  Math.floor(a.y / LINE) - Math.floor(b.y / LINE) || a.x - b.x || a.y - b.y;

/** What `doc` draws of the points on its screen, the marks in reading order. */
function readDrawing(doc: Document): Drawing {
  const view = doc.defaultView;
  if (view === null) return NOTHING_DRAWN;
  const onScreen = (selector: string) =>
    [...doc.querySelectorAll(selector)].flatMap((element) => {
      if (element.closest("[inert]") !== null) return [];
      const box = shown(boxOf(element), view.innerWidth, view.innerHeight);
      return box === null ? [] : [{ element, box }];
    });
  const found = new Map<string, Box[]>();
  for (const { element, box } of onScreen(POINT_MARK_SELECTOR))
    for (const point of pointsMarkedOn(element))
      found.set(point, [...(found.get(point) ?? []), box]);
  return {
    marks: [...found]
      .map(([point, boxes]) => ({ point, boxes: boxes.toSorted(byPlace) }))
      .toSorted((a, b) => {
        const [first, second] = [a.boxes[0], b.boxes[0]];
        return first === undefined || second === undefined ? 0 : byPlace(first, second);
      }),
    pieces: onScreen(CONTRIBUTION_MARK_SELECTOR).flatMap(({ element, box }) =>
      contributionsMarkedOn(element).map((shownThere) => ({ ...shownThere, box })),
    ),
  };
}

/**
 * A numbered badge for each mark, on the top right corner of its first box,
 * where a box's own text seldom is, in `scale`d pixels; one that would cover
 * another moves left of it. A badge covers only past the very `x - size` the
 * next one is moved to, so a fraction's rounding cannot leave the moved one
 * covering still, to be moved for ever.
 */
export function placeBadges(marks: readonly Mark[], scale: number, size: number): readonly Badge[] {
  const placed: Badge[] = [];
  marks.forEach(({ point, boxes }, index) => {
    const box = boxes[0];
    if (box === undefined) return;
    // On a corner of a small box, inside one with room for it.
    const over = box.height * scale > size * 4 ? -2 : size / 2;
    const y = Math.max(0, box.y * scale - over);
    let x = (box.x + box.width) * scale - size;
    const covers = () =>
      placed.find(
        (other) => x > other.x - size && x < other.x + size && Math.abs(other.y - y) < size,
      );
    for (let hit = covers(); hit !== undefined; hit = covers()) x = hit.x - size;
    placed.push({ point, number: index + 1, x, y });
  });
  return placed;
}

/** The smallest thing drawn at (`x`, `y`): a contribution before the point that holds it. */
export function placeAt({ marks, pieces }: Drawing, x: number, y: number): Place | null {
  const drawn: readonly { readonly place: Place; readonly box: Box }[] = [
    ...pieces.map(({ point, id, box }) => ({ place: { point, id }, box })),
    ...marks.flatMap(({ point, boxes }) => boxes.map((box) => ({ place: { point }, box }))),
  ];
  return (
    drawn
      .filter(
        ({ box }) => x >= box.x && y >= box.y && x <= box.x + box.width && y <= box.y + box.height,
      )
      .toSorted((a, b) => a.box.width * a.box.height - b.box.width * b.box.height)[0]?.place ?? null
  );
}

/** Where `place` is drawn: a contribution's own boxes, or every box of its point. */
export function boxesOf({ marks, pieces }: Drawing, { point, id }: Place): readonly Box[] {
  return id === undefined
    ? (marks.find((mark) => mark.point === point)?.boxes ?? [])
    : pieces.filter((piece) => piece.point === point && piece.id === id).map(({ box }) => box);
}

/** What `doc` draws of the points, measured again whenever it changes, scrolls or is resized. */
function useDrawing(doc: Document | null): Drawing {
  const [drawing, setDrawing] = useState(NOTHING_DRAWN);
  useEffect(() => {
    const view = doc?.defaultView;
    if (doc === null || view === null || view === undefined) return undefined;
    let frame = 0;
    let last = "";
    const measure = () => {
      frame = 0;
      const next = readDrawing(doc);
      const read = JSON.stringify(next);
      if (read === last) return;
      last = read;
      setDrawing(next);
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
      setDrawing(NOTHING_DRAWN);
    };
  }, [doc]);
  return drawing;
}

/** What `doc` draws, with the points on its screen in reading order and the number each is given. */
export function useNumbered(doc: Document | null): {
  readonly drawing: Drawing;
  readonly marked: readonly string[];
  readonly numbers: ReadonlyMap<string, number>;
} {
  const drawing = useDrawing(doc);
  return useMemo(() => {
    const marked = drawing.marks.map(({ point }) => point);
    return { drawing, marked, numbers: new Map(marked.map((point, i) => [point, i + 1])) };
  }, [drawing]);
}
