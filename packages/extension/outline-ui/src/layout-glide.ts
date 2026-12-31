import { Component } from "react";
import { prefersReducedMotion, readTiming } from "@kb/ui-sdk";
import type { RowLayout } from "./row-layout";

interface Mover {
  readonly el: HTMLElement;
  readonly box: DOMRect;
  /** The row it moves with. */
  readonly row?: string;
}

const running = new Set<Animation>();

/** Let `el`, in its new place already, glide there from `x`, `y` away. */
export function glideFrom(el: HTMLElement, x: number, y: number) {
  if (Math.hypot(x, y) < 1) return;
  const { quick, settle } = readTiming();
  const animation = el.animate(
    [{ transform: `translate(${x}px, ${y}px)` }, { transform: "none" }],
    {
      duration: quick * 1000,
      easing: `cubic-bezier(${settle.x1}, ${settle.y1}, ${settle.x2}, ${settle.y2})`,
    },
  );
  running.add(animation);
  animation.onfinish = () => running.delete(animation);
}

/** Put everything where it belongs at once, for a measurement of the page itself. */
export function stopGliding() {
  for (const animation of running) animation.cancel();
  running.clear();
}

/** The lines of the rows within a screen of this one, however many there are.
 * They follow each other down the page. Where some do not, as beside each
 * other in columns, one may be missed, and is then in its new place at once. */
function linesNear(page: Element | null) {
  const lines = [...(page?.querySelectorAll<HTMLElement>("[data-row-line]") ?? [])];
  let from = 0;
  let to = lines.length;
  while (from < to) {
    const middle = (from + to) >> 1;
    const bottom = lines[middle]?.getBoundingClientRect().bottom ?? 0;
    if (bottom < -window.innerHeight) from = middle + 1;
    else to = middle;
  }
  const found: Mover[] = [];
  for (const el of lines.slice(from)) {
    const box = el.getBoundingClientRect();
    if (box.top > window.innerHeight * 2) break;
    found.push({ el, box });
  }
  return found;
}

/** The page's own node and those of the rows within a screen of this one. */
export function rowsNear(page: Element | null) {
  const title = page?.querySelector<HTMLElement>("[data-zoomed-root-header]");
  return [
    title?.dataset.frameId,
    ...linesNear(page).map(
      ({ el }) => el.closest<HTMLElement>("[data-node-block]")?.dataset.nodeId,
    ),
  ];
}

/** The rows near the screen, their words and their parts, each under a name
 * that stays when a part is drawn anew in another place. */
function whereabouts() {
  const found = new Map<string, Mover>();
  const add = (key: string, el: HTMLElement, row?: string, box = el.getBoundingClientRect()) => {
    if (!found.has(key)) found.set(key, { el, box, row });
  };
  const editor = document.querySelector("[data-arrange]");
  for (const el of editor?.querySelectorAll<HTMLElement>("[data-row-part], [data-glides]") ?? [])
    add("example/" + (el.dataset.rowPart ?? el.dataset.glides), el);
  for (const { el: line, box } of linesNear(editor?.nextElementSibling ?? null)) {
    const row = line.parentElement?.dataset.instanceKey;
    if (row === undefined) continue;
    add(row, line, undefined, box);
    if (!near(box)) continue;
    for (const el of line.querySelectorAll<HTMLElement>("[data-row-part], .kb-text-row"))
      add(row + "/" + (el.dataset.rowPart ?? "words"), el, row);
  }
  return found;
}

/** Half a screen more, so that a row the change brings into view slides in too. */
function near(box: DOMRect | undefined) {
  const more = window.innerHeight / 2;
  return box !== undefined && box.bottom > -more && box.top < window.innerHeight + more;
}

/** Slide each thing from where it was. A part's own way is what its row's does not cover. */
function slide(before: ReadonlyMap<string, Mover>) {
  const after = whereabouts();
  const way = (key: string | undefined) => {
    const from = key === undefined ? undefined : before.get(key)?.box;
    const to = key === undefined ? undefined : after.get(key)?.box;
    if (!from || !to || from.width === 0 || to.width === 0) return undefined;
    return { x: from.left - to.left, y: from.top - to.top };
  };
  for (const [key, { el, box, row }] of after) {
    const own = way(key);
    if (!own || !(near(box) || near(before.get(key)?.box))) continue;
    glideFrom(el, own.x, own.y - (way(row)?.y ?? 0));
  }
}

interface Watched {
  /** The example's layout, with the change in the hand. */
  readonly layout: RowLayout;
}

/** What of a layout moves the page. An answer from the store that changes none of it moves nothing. */
const drawn = ({ placements, slots }: RowLayout) =>
  JSON.stringify([
    placements.map(({ id, place, order, when, show }) => [id, place, order, when, show]),
    [...slots],
  ]);

/**
 * Whatever changes the layout (a drag, a drop, a choice, Undo), what it
 * moves glides from where it was. React gives only a class the moment
 * between the old page and the new one.
 */
export class Glide extends Component<Watched> {
  override getSnapshotBeforeUpdate(previous: Watched) {
    if (drawn(previous.layout) === drawn(this.props.layout)) return null;
    // Where things are seen: one still on its way starts again from there.
    const before = prefersReducedMotion() ? null : whereabouts();
    stopGliding();
    return before;
  }
  override componentDidUpdate(
    _props: Watched,
    _state: unknown,
    before: ReadonlyMap<string, Mover> | null,
  ) {
    if (before) slide(before);
  }
  override componentWillUnmount() {
    stopGliding();
  }
  override render() {
    return null;
  }
}
