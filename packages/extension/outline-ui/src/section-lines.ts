/**
 * The lines a page's sections draw under its own rows (`PageSections`), as
 * the outline's keys find them: a row, and a line that folds or lengthens a
 * list of them. Each section reads and folds its rows itself, so no walk of
 * the graph knows them: they are read off the page, in the order they are
 * drawn, as a row's field values are (`value-slot-nav`).
 */
import { bringIntoView, drawnAt } from "./drawn-at";
import { outlineHostOfInstance, pageHostOf } from "./outline-hosts";
import { useOutlineStore } from "./outline.store";
import { arriveAt, enterFields } from "./value-slot-nav";

/** What marks the sections of a page, drawn once under its rows. */
export const SECTIONS = "data-page-sections";
/** What marks the button a section folds by (its heading) or shows more by. */
export const SECTION_BUTTON = { "data-section-button": "true" } as const;
/** A row the keyboard can be on; one that draws a field's value is not. */
export const SECTION_ROW = "[data-node-row='true'][tabindex]";
/** What marks the fields over a section's outline: each value is a line of the page. */
export const SECTION_FIELDS = "data-section-fields";
/** What marks a section that draws an outline: its host, and the node it is of. */
export const SECTION_HOST = "data-section-host";
export const SECTION_ROOT = "data-section-root";
const SECTION_VALUE = `[${SECTION_FIELDS}] [data-value-slot]`;
/** A line the keyboard can be on. */
export const SECTION_LINE = `${SECTION_ROW}, [data-section-button], ${SECTION_VALUE}`;

const linesIn = (sections: Element): HTMLElement[] => [
  ...sections.querySelectorAll<HTMLElement>(SECTION_LINE),
];

/** The first line the sections draw on the page `at` is part of, or null. */
export function firstSectionLine(at: Element): HTMLElement | null {
  const sections = at.closest("[data-page-keyboard]")?.querySelector(`[${SECTIONS}]`);
  return sections?.querySelector<HTMLElement>(SECTION_LINE) ?? null;
}

/** The line drawn before or after `from`, a line or a control of one, in the sections it is in. */
export function lineBeside(from: Element, step: -1 | 1): HTMLElement | undefined {
  const sections = from.closest(`[${SECTIONS}]`);
  if (sections === null) return undefined;
  const side = step === 1 ? Node.DOCUMENT_POSITION_FOLLOWING : Node.DOCUMENT_POSITION_PRECEDING;
  return linesIn(sections)
    .filter((line) => (from.compareDocumentPosition(line) & side) !== 0)
    .at(step === 1 ? 0 : -1);
}

/**
 * Where the keyboard goes from row `instanceKey` when the outline's walk has
 * no row there: from the page's last row to the first line the sections draw,
 * and from a row opened in place in a section to the line drawn beside it.
 */
export function sectionLineBeside(instanceKey: string, step: -1 | 1): HTMLElement | null {
  const from = drawnAt(instanceKey);
  if (from === null) return null;
  if (from.closest(`[${SECTIONS}]`) !== null)
    return (
      lineBeside(from, step) ?? (step === -1 ? lastRowOf(outlineHostOfInstance(instanceKey)) : null)
    );
  return step === 1 ? firstSectionLine(from) : null;
}

/** The last row of the page that outline host `host` is part of, as it is drawn. */
function lastRowOf(host: string): HTMLElement | null {
  const last = useOutlineStore.getState().getVisibleInstances(pageHostOf(host)).at(-1);
  return last === undefined ? null : drawnAt(last.instanceKey);
}

/** From a line of the sections back up to the page's last row, or its last value. Whether it has one. */
export function leaveUp(host: string): boolean {
  const last = useOutlineStore.getState().getVisibleInstances(pageHostOf(host)).at(-1);
  if (last !== undefined && enterFields(last.instanceKey, "last")) return true;
  const row = lastRowOf(host);
  if (row !== null) stepOnto(row);
  return row !== null;
}

/**
 * Put the keyboard on `line`: selected when it is an outline's row (one
 * opened in place, the page's last), else only focused, with nothing selected
 * for an outline's keys to act on.
 */
export function stepOnto(line: HTMLElement): void {
  if (line.matches(SECTION_VALUE)) {
    arriveAt(line, "rest");
    return;
  }
  const nodeId = line.getAttribute("data-node-id");
  const instanceKey = line.getAttribute("data-instance-key");
  const { selectNode } = useOutlineStore.getState();
  line.focus({ preventScroll: true });
  if (nodeId !== null && instanceKey !== null) {
    selectNode(nodeId, instanceKey);
    bringIntoView(instanceKey, { block: "nearest" });
    return;
  }
  line.scrollIntoView({ block: "nearest" });
  selectNode(null);
}
