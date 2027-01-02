/**
 * Where the caret goes by ↑ and ↓ (DESIGN-UI.md → Outline editor, "A caret
 * stays a caret"): from text to text, over whatever holds none. A row's text,
 * its description and its typed values are texts. A picked value, a box, a
 * date and a row whose text cannot be written are not, and the selection
 * reaches those. What a row shows is read off the page as it is drawn, as the
 * order of its values is (`value-slot-nav`).
 */
import {
  browserHost,
  nodeOfInstance,
  pageTitleInstanceKey,
  rowIsDocument,
  rowTextReadOnlyReason,
  schemaOf,
} from "@kb/ui-sdk";
import { drawnAt } from "./drawn-at";
import { outlineNodes, useOutlineStore } from "./outline.store";
import { outlineHostOf, pageHostOf } from "./outline-hosts";
import { titleBefore } from "./row-after";
import { SECTION_HOST, SECTION_ROOT } from "./section-lines";
import { caretSlots, type CaretLine } from "./value-slot-nav";

/** Puts the caret in a text, nearest the column `x` it came from. */
export type Arrive = (x: number | null) => void;

/** A text of a row: a value's, by its slot, or the row's own (null). */
interface Stop {
  readonly slot: Element | null;
  readonly arrive: (x: number | null, line: CaretLine) => void;
}

/** The column a walk by ↑ and ↓ began in, while it goes on. */
let column: number | null = null;
/**
 * The window's width as the walk began: a column is a place on a page that
 * wide. It is compared at each step, since a key can come before the
 * `resize` event does. The height is no matter (a phone's keyboard changes it).
 */
let width = 0;

const ENDS_WALK = ["keydown", "pointerdown"] as const;

/** Any other key or a press ends the walk. */
function endWalk(event: Event): void {
  if (event instanceof KeyboardEvent && (event.key === "ArrowUp" || event.key === "ArrowDown"))
    return;
  column = null;
  for (const name of ENDS_WALK) window.removeEventListener(name, endWalk, true);
}

/**
 * `x`, or the column the walk began in: a short or a set-in text on the way
 * does not move it, and a window of another width does.
 */
function columnFrom(x: number | null): number | null {
  if (window.innerWidth !== width) column = null;
  if (x === null || column !== null) return column;
  column = x;
  width = window.innerWidth;
  for (const name of ENDS_WALK) window.addEventListener(name, endWalk, true);
  return x;
}

/** The node whose text instance `instanceKey` is: a row's, or the title's of the page `host` draws. */
function nodeAt(instanceKey: string, host: string) {
  const root = outlineHostOf(host)?.root ?? browserHost().graph.state().rootNodeId;
  const isTitle = instanceKey === pageTitleInstanceKey(root, host);
  return { nodeId: isTitle ? root : nodeOfInstance(instanceKey), isTitle };
}

/** The row's own text, unless it is only read, or is a document, whose source a press opens. */
function textStop(instanceKey: string, host: string): Stop[] {
  const { nodeId, isTitle } = nodeAt(instanceKey, host);
  const graph = browserHost().graph.state();
  const node = outlineNodes().get(nodeId);
  const virtual = (id: string) => graph.index?.isVirtual(id) ?? false;
  if (node === undefined || (isTitle && host !== pageHostOf(host))) return [];
  if (rowTextReadOnlyReason(nodeId, node, schemaOf(graph), virtual) !== null) return [];
  if (isTitle && rowIsDocument(node, schemaOf(graph))) return [];
  const arrive: Stop["arrive"] = (x, line) => {
    const store = useOutlineStore.getState();
    const at = x === null ? (line === "first" ? 0 : "end") : { x, line };
    store.activateNode(nodeId, at, instanceKey);
  };
  return [{ slot: null, arrive }];
}

/** The words of a row as they are drawn, read or edited. */
function wordsOf(instanceKey: string, host: string): Element | null {
  const row = drawnAt(instanceKey);
  if (row === null)
    return host === pageHostOf(host) ? document.querySelector("[data-zoom-title-editor]") : null;
  return row.matches(".kb-text-row")
    ? row
    : row.querySelector(".kb-text-row:not([data-value-slot] *)");
}

/** Whether `slot` is drawn beside a row's words, whose box is `words`: it may wrap to more lines than they do. */
function isBeside(slot: Element, words: DOMRect | undefined): boolean {
  if (words === undefined || words.height === 0) return false;
  const { top, bottom } = slot.getBoundingClientRect();
  // Two boxes one under the other may touch.
  const touch = 4;
  return top < words.bottom - touch && bottom > words.top + touch;
}

const fieldOf = (slot: Element) =>
  slot.closest("[data-field-values]")?.getAttribute("data-field-values");

/** The texts of a row, top to bottom, and those standing on the lines of its words. */
function textsOf(instanceKey: string, host: string) {
  const words = wordsOf(instanceKey, host)?.getBoundingClientRect();
  const slots = caretSlots(instanceKey);
  const beside = slots.filter(({ slot }) => isBeside(slot, words));
  const under = slots.filter((stop) => !beside.includes(stop));
  return { down: [...textStop(instanceKey, host), ...under], beside };
}

/** The rows host `host` draws: none for a section's outline that is not made. */
const rowsOf = (host: string) =>
  outlineHostOf(host) === undefined ? [] : useOutlineStore.getState().getVisibleInstances(host);

/** A row, a page's title or a section's fields, and the outline host that draws it. */
type Place = readonly [instanceKey: string, host: string];

/**
 * What the outlines drawn by sections of the page of `host` start with, in
 * the order they are drawn: their fields, whether the outline is made or not.
 */
function sectionHeads(host: string): Place[] {
  return [...document.querySelectorAll(`[${SECTION_HOST}]`)].flatMap((el): Place[] => {
    const own = el.getAttribute(SECTION_HOST) ?? "";
    if (pageHostOf(own) !== pageHostOf(host)) return [];
    return [[pageTitleInstanceKey(el.getAttribute(SECTION_ROOT) ?? "", own), own]];
  });
}

/** The place above or below another: of its own outline, else of the one the page draws next to it. */
function placeBeside([instanceKey, host]: Place, step: -1 | 1): Place | undefined {
  const store = useOutlineStore.getState();
  const heads = sectionHeads(host);
  const at = heads.findIndex(([, own]) => own === host);
  const head = heads[at];
  const isHead = instanceKey === head?.[0];
  if (step === 1) {
    const next =
      isHead || nodeAt(instanceKey, host).isTitle
        ? rowsOf(host)[0]
        : store.getNextVisibleInstance(instanceKey);
    return next ? [next.instanceKey, host] : heads[at + 1];
  }
  const above = store.getPreviousVisibleInstance(instanceKey) ?? titleBefore(instanceKey);
  if (above) return [above.instanceKey, host];
  if (!isHead) return head;
  const before = heads[at - 1];
  const over = before?.[1] ?? pageHostOf(host);
  const last = rowsOf(over).at(-1);
  if (last) return [last.instanceKey, over];
  const root = outlineHostOf(over)?.root ?? browserHost().graph.state().rootNodeId;
  return before ?? [pageTitleInstanceKey(root, over), over];
}

/**
 * The text above or below the caret in row `instanceKey`, drawn by outline
 * host `host`: `from` is the slot the caret is in, or null in the row's own
 * text. A value beside a row's words is passed over, as the end of their line
 * is, unless the caret is in one: then a column of them is gone down, a
 * table's say. Null where no text follows, and the caret stays.
 */
export function caretBeside(
  instanceKey: string,
  host: string,
  from: Element | null,
  step: -1 | 1,
): Arrive | null {
  const own = textsOf(instanceKey, host);
  const inBeside = own.beside.some(({ slot }) => slot === from);
  const here = own.down.findIndex(({ slot }) => slot === (inBeside ? null : from));
  let stops = step === 1 ? own.down.slice(here + 1) : own.down.slice(0, Math.max(here, 0));
  let beside: readonly Stop[] = [];
  let place: Place = [instanceKey, host];
  for (;;) {
    const next = stops.at(step === 1 ? 0 : -1);
    const across =
      inBeside && from !== null && (next === undefined || next.slot === null)
        ? beside.find(({ slot }) => slot !== null && fieldOf(slot) === fieldOf(from))
        : undefined;
    const stop = across ?? next;
    if (stop !== undefined) return (x) => stop.arrive(columnFrom(x), step === 1 ? "first" : "last");
    const further = placeBeside(place, step);
    if (further === undefined) return null;
    place = further;
    ({ down: stops, beside } = textsOf(...place));
  }
}
