/**
 * Where the page's panes are scrolled, and putting it back once what they
 * show is tall enough: after a reload (`stores/reload`), and when Back or
 * Forward returns to a page (`keepEntryScroll`; DESIGN-UI.md → Panes and
 * layouts).
 */
import { getPath, historyEntry } from "@kb/ui-sdk";
import { useWorkspaceStore } from "@/stores/workspace.store";

const REGION = '[data-main-region="scroll"]';

/** The scroll regions (`PageFrame`) in `within`: the page's, one a pane, in the workspace's order, which a reload keeps. */
export const scrollRegions = (within: ParentNode = document): HTMLElement[] => [
  ...within.querySelectorAll<HTMLElement>(REGION),
];

interface Offset {
  readonly top: number;
  readonly left: number;
}

/** Scroll `region` to `to` if what it holds reaches that far; whether it does. */
export function scrollBack(region: HTMLElement | undefined, to: Offset): boolean {
  if (region === undefined || region.scrollHeight - region.clientHeight < to.top) return false;
  region.scrollTo({ top: to.top, left: to.left });
  return true;
}

/** Put back one thing; true once it is back. */
export type Putting = () => boolean;

/** Try each of `putting` a frame at a time until it is back, or `ms` are up, or `stopped` says so. */
export function putBack(
  putting: readonly Putting[],
  ms: number,
  stopped: () => boolean = () => false,
): void {
  let left = [...putting];
  const until = performance.now() + ms;
  const step = (): void => {
    if (stopped()) return;
    left = left.filter((put) => !put());
    if (left.length > 0 && performance.now() < until) requestAnimationFrame(step);
  };
  step();
}

/** How long a page returned to has to grow as tall as it was. */
const RETURN_MS = 5000;

/** What a person does to move the page themselves: from then it is not moved for them. */
const MOVES = ["wheel", "touchstart", "pointerdown", "keydown"] as const;

/** The focused pane's scroll region: the pane history steps through. */
function focusedRegion(): HTMLElement | undefined {
  const { focused } = useWorkspaceStore.getState();
  return scrollRegions().find(
    (region) => region.closest<HTMLElement>("[data-pane]")?.dataset.pane === focused,
  );
}

/** Whether `region` draws the page the address bar names, not still the one before it. */
const drawsPath = (region: HTMLElement | undefined) =>
  region?.closest("[data-pane-path]")?.getAttribute("data-pane-path") === getPath();

/**
 * Keep how far the focused pane was scrolled at each history entry this
 * page has shown, and put it back when Back or Forward returns there, until
 * the person moves the page themselves. Returns the uninstall.
 */
export function keepEntryScroll(target: Window = window): () => void {
  const offsets = new Map<string, Offset>();
  // One return at a time: a later one, or the person, takes over from it.
  let returning: symbol | null = null;
  const stop = () => {
    returning = null;
  };
  const onScroll = (e: Event) => {
    const region = focusedRegion();
    if (returning !== null || e.target !== region || !drawsPath(region)) return;
    offsets.set(historyEntry(), { top: region.scrollTop, left: region.scrollLeft });
  };
  const onReturn = () => {
    const to = offsets.get(historyEntry());
    const mine = Symbol("return");
    returning = to === undefined ? null : mine;
    if (to === undefined) return;
    const back = () => {
      const region = focusedRegion();
      const done = drawsPath(region) && scrollBack(region, to);
      if (done) returning = null;
      return done;
    };
    putBack([back], RETURN_MS, () => returning !== mine);
  };
  const { document: doc } = target;
  doc.addEventListener("scroll", onScroll, { capture: true, passive: true });
  target.addEventListener("popstate", onReturn);
  for (const move of MOVES) target.addEventListener(move, stop, { capture: true, passive: true });
  return () => {
    doc.removeEventListener("scroll", onScroll, { capture: true });
    target.removeEventListener("popstate", onReturn);
    for (const move of MOVES) target.removeEventListener(move, stop, { capture: true });
  };
}
