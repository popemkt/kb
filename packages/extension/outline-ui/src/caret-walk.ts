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
/** The window's width as the walk began: its height is no matter (a phone's keyboard changes it). */
let width = 0;

const ENDS_WALK = ["keydown", "pointerdown", "resize"] as const;

/** Any other key, a press, or a window of another width ends the walk. */
function endWalk(event: Event): void {
  if (event instanceof KeyboardEvent && (event.key === "ArrowUp" || event.key === "ArrowDown"))
    return;
  if (event.type === "resize" && window.innerWidth === width) return;
  column = null;
  for (const name of ENDS_WALK) window.removeEventListener(name, endWalk, true);
}

/** `x`, or the column the walk began in: a short or a set-in text on the way does not move it. */
function columnFrom(x: number | null): number | null {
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

/** What the fields over a section's first row are keyed under; its heading holds no text. */
function fieldsBefore(instanceKey: string, host: string): string | undefined {
  const root = outlineHostOf(host)?.root;
  if (host === pageHostOf(host) || root === null || root === undefined) return undefined;
  const key = pageTitleInstanceKey(root, host);
  return instanceKey === key ? undefined : key;
}

function rowBeside(instanceKey: string, host: string, step: -1 | 1): string | undefined {
  const store = useOutlineStore.getState();
  if (step === -1) {
    const above = store.getPreviousVisibleInstance(instanceKey) ?? titleBefore(instanceKey);
    return above?.instanceKey ?? fieldsBefore(instanceKey, host);
  }
  const next = nodeAt(instanceKey, host).isTitle
    ? store.getVisibleInstances(host)[0]
    : store.getNextVisibleInstance(instanceKey);
  return next?.instanceKey;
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
  let row = instanceKey;
  for (;;) {
    const next = stops.at(step === 1 ? 0 : -1);
    const across =
      inBeside && from !== null && (next === undefined || next.slot === null)
        ? beside.find(({ slot }) => slot !== null && fieldOf(slot) === fieldOf(from))
        : undefined;
    const stop = across ?? next;
    if (stop !== undefined) return (x) => stop.arrive(columnFrom(x), step === 1 ? "first" : "last");
    const further = rowBeside(row, host, step);
    if (further === undefined) return null;
    row = further;
    ({ down: stops, beside } = textsOf(row, host));
  }
}
