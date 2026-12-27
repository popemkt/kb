/**
 * The graph renderers' one label layout (DESIGN-UI.md → Graph → Look and
 * motion): labels are placed in priority order, and a label that would
 * overlap a drawn node or a label already placed is left out. Priority is
 * stated once here — the node in focus first, then what a search names, then
 * the best-connected, then a stable order by id — so a hub such as "kb" is labelled before the leaves
 * around it in every renderer that draws labels.
 */
export interface GraphLabelBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What decides a label's place in the queue. */
export interface GraphLabelRank {
  readonly id: string;
  readonly degree: number;
  /** 0–1: how much the node is in focus (selected, else hovered). */
  readonly focus?: number;
  /** A search names it (`namedMatches`). */
  readonly matched?: boolean;
}

/** Label priority: focus, then a search's match, then degree, then id. Sort ascending with it. */
export function byLabelPriority(a: GraphLabelRank, b: GraphLabelRank): number {
  return (
    (b.focus ?? 0) - (a.focus ?? 0) ||
    Number(b.matched ?? false) - Number(a.matched ?? false) ||
    b.degree - a.degree ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

/** Whether two boxes overlap (CSS pixels). */
export function graphBoxesOverlap(a: GraphLabelBox, b: GraphLabelBox): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

/** Whether `box` overlaps any of `occupied` (CSS pixels). */
export function overlapsGraphLabel(
  box: GraphLabelBox,
  occupied: readonly GraphLabelBox[],
): boolean {
  return occupied.some((other) => graphBoxesOverlap(box, other));
}

/** Reserve labels in priority order in CSS pixels, independently of renderer. */
export function reserveGraphLabel(box: GraphLabelBox, occupied: GraphLabelBox[]): boolean {
  if (overlapsGraphLabel(box, occupied)) return false;
  occupied.push(box);
  return true;
}

/** The widest a graph label is laid out, CSS pixels: a node's label, a tree's column. */
export const GRAPH_LABEL_WIDTH = 220;

/** Text space is measured in screen pixels, independently of node importance. */
export function fitGraphLabel(
  label: string,
  measure: (text: string) => number,
  maxWidth = GRAPH_LABEL_WIDTH,
): string {
  const line = label.replace(/\s+/g, " ").trim() || "untitled";
  if (measure(line) <= maxWidth) return line;
  const chars = Array.from(line);
  let low = 0,
    high = chars.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (measure(chars.slice(0, mid).join("") + "…") <= maxWidth) low = mid;
    else high = mid - 1;
  }
  return chars.slice(0, low).join("") + "…";
}
