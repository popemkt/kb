/**
 * Field values in the outline's keyboard path.
 *
 * A node's field values sit between its text and its children, so the
 * outline's arrows pass through them: ↓ from a selected row lands on its
 * first value, ↓ from its last value lands on the next row, and ↑ comes back
 * the same way. A caret goes through those that hold a text (`caret-walk`). The order is the order they are drawn in — a row's values
 * are the `[data-value-slot]` elements of its own fields sections
 * (`fieldsSectionProps`: an outline row's section, a table row's cells, a
 * card's fields) — so this reads it off the DOM rather than keeping a second
 * list of the same thing.
 *
 * A slot registers a control on its element (`registerSlot`), so a
 * neighbour can be opened for editing, not only focused, when the keyboard
 * arrives on it (Backspace on an empty value lands at the end of the one
 * before).
 */
import {
  asElement,
  asInstance,
  FIELDS_SECTION_SELECTOR,
  fieldsSectionForSelector,
  fieldsSectionOfSelector,
} from "@kb/ui-sdk";
import { destinations } from "./row-layout";

/** What another slot, or a row, may ask of a value slot. */
export interface SlotControl {
  /** Take the focus, at rest: the slot is selected, its editor closed. */
  focus: () => void;
  /** Open the editor with the caret `at` that offset, or the value's end; a box has none, and takes the focus. */
  edit: (at?: number) => void;
  /**
   * Add a value to the slot's field: the field's next one (`addValue`) when
   * it holds many and this slot holds one, else this slot's editor.
   */
  add: () => void;
  /**
   * Open the editor with the caret on the first or the last line of the
   * value, nearest column `x`. A value that takes no caret here has none.
   */
  caret?: ((x: number | null, line: CaretLine) => void) | undefined;
}

export type CaretLine = "first" | "last";

const controls = new WeakMap<Element, SlotControl>();

export function registerSlot(el: Element, control: SlotControl): () => void {
  controls.set(el, control);
  return () => {
    if (controls.get(el) === control) controls.delete(el);
  };
}

const SLOT = "[data-value-slot]";
/** The values of one field, as its stack draws them. */
const FIELD_VALUES = "[data-field-values]";
/** One value of a field with its actions, as its stack draws it. */
const FIELD_VALUE = "[data-field-value]";

/** The value slots drawn in `within`, in drawn order. */
export function slotsIn(within: Element): HTMLElement[] {
  return [...within.querySelectorAll(SLOT)].flatMap((el) => {
    const html = asInstance(el, HTMLElement);
    return html === undefined ? [] : [html];
  });
}

/** The right float precedes the words in the DOM. Read places in row
 * order and preserve document order among fields sharing a place. */
function placeOf(section: Element) {
  const name = section.getAttribute("data-row-place");
  return destinations.findIndex((place) => place === name);
}

function sectionsIn(root: ParentNode, selector: string) {
  return [...root.querySelectorAll(selector)].toSorted((a, b) => placeOf(a) - placeOf(b));
}

function ownSlots(section: Element) {
  return slotsIn(section).filter((slot) => slot.closest(FIELDS_SECTION_SELECTOR) === section);
}

function sectionsOf(section: Element) {
  const selector = fieldsSectionOfSelector(section);
  return selector === null ? [section] : sectionsIn(section.ownerDocument, selector);
}

function sectionSlots(slot: Element): HTMLElement[] {
  const section = slot.closest(FIELDS_SECTION_SELECTOR);
  return section === null ? [] : sectionsOf(section).flatMap(ownSlots);
}

/** Where a slot sits among its field's values, or -1 when no field draws it. */
export function slotIndex(slot: Element): number {
  const stack = slot.closest(FIELD_VALUES);
  return stack === null ? -1 : slotsIn(stack).findIndex((el) => el === slot);
}

/** The slot of value `index` in a field's values `stack`, or null. */
export function slotAt(stack: Element, index: number): HTMLElement | null {
  return slotsIn(stack)[index] ?? null;
}

/** The first value slot of field `fieldId`'s row in the fields section `section`, or null. */
export function fieldSlot(section: Element, fieldId: string): HTMLElement | null {
  return (
    ownSlots(section).find(
      (slot) => slot.closest("[data-field]")?.getAttribute("data-field") === fieldId,
    ) ?? null
  );
}

/** The slot `delta` places from `slot` in its section, or null past either end. */
export function neighbourSlot(slot: Element, delta: -1 | 1): HTMLElement | null {
  const slots = sectionSlots(slot);
  const at = slots.findIndex((el) => el === slot);
  return at === -1 ? null : (slots[at + delta] ?? null);
}

/**
 * The value slots of one row instance: its own fields section's, never a
 * descendant row's, whether it is an outline row, a table row or a card.
 */
function instanceSlots(instanceKey: string, root: ParentNode = document): HTMLElement[] {
  return sectionsIn(root, fieldsSectionOfSelector(instanceKey)).flatMap(ownSlots);
}

/**
 * What a row instance shows that takes a caret, top to bottom: its
 * description and its typed values.
 */
export function caretSlots(instanceKey: string) {
  const described = `[data-description="${CSS.escape(instanceKey)}"]`;
  const own = [...document.querySelectorAll(described)].flatMap(slotsIn);
  return [...own, ...instanceSlots(instanceKey)]
    .flatMap((slot) => {
      const arrive = controls.get(slot)?.caret;
      return arrive === undefined ? [] : [{ slot, arrive, top: slot.getBoundingClientRect().top }];
    })
    .toSorted((a, b) => a.top - b.top);
}

/** The row instance a value slot is drawn under, or null for a slot on its own. */
export function rowOfSlot(slot: Element): string | null {
  const row = slot.closest("[data-fields-of], [data-description]");
  return row?.getAttribute("data-fields-of") ?? row?.getAttribute("data-description") ?? null;
}

/** Put the keyboard on a slot: at rest, or with its editor open, `at` a caret or the end. */
export function arriveAt(slot: Element, how: "rest" | "edit" | "add", at?: number): void {
  const control = controls.get(slot);
  if (control === undefined) return;
  if (how === "edit") control.edit(at);
  else if (how === "add") control.add();
  else control.focus();
}

/**
 * A press on a field's blank space is on the value before it (DESIGN-UI.md →
 * Field values): the value of its line, else the field's last, opens with
 * the caret at its end. A press on a value, or on an action beside one, is
 * theirs, and one that ends a drag over the values' words leaves them
 * selected.
 */
export function pressBlank(stack: HTMLElement, target: EventTarget): void {
  const pressed = asElement(target);
  // An open picker is the field's in React and stands elsewhere on the page.
  if (pressed === undefined || !stack.contains(pressed)) return;
  if (stack.ownerDocument.getSelection()?.isCollapsed === false) return;
  const line = pressed === stack ? stack : pressed.closest(FIELD_VALUE);
  if (line === null || pressed.closest(`${SLOT}, button`) !== null) return;
  const slot = [...line.querySelectorAll(SLOT)].at(-1);
  if (slot !== undefined) arriveAt(slot, "edit");
}

/**
 * Put the keyboard on a row's first or last field value, at rest. False when
 * the row shows no values, so the caller moves on to the next row instead.
 */
export function enterFields(instanceKey: string, which: "first" | "last"): boolean {
  const slots = instanceSlots(instanceKey);
  const slot = which === "first" ? slots[0] : slots.at(-1);
  if (slot === undefined) return false;
  arriveAt(slot, "rest");
  return true;
}

/**
 * Land on the picked field's first value where node `nodeId` is drawn nearest
 * row instance `instanceKey`, once the page has drawn the write that follows:
 * under its row, or in the page head when it is the page. It lands at rest,
 * or (`add`) adding a value to the field there. The row's place is read now,
 * since that write may take the row away.
 */
export function landInFieldsOf(
  instanceKey: string,
  nodeId: string,
): (fieldId: string, how?: "rest" | "add") => void {
  const row = document.querySelector(
    `[data-node-block][data-instance-key="${CSS.escape(instanceKey)}"]`,
  );
  const around: Element[] = [];
  // No further than its own page: another pane may draw the same node.
  for (let at = row?.parentElement ?? null; at !== null; at = at.parentElement) {
    around.push(at);
    if (at.matches("[data-page-keyboard]")) break;
  }
  const sectionOf = fieldsSectionForSelector(nodeId);
  const instance = sectionOf + fieldsSectionOfSelector(instanceKey);
  return (fieldId, how = "rest") => {
    const slotNow = () => {
      const section =
        document.querySelector(instance) ??
        around
          .find((el) => el.isConnected && el.querySelector(sectionOf) !== null)
          ?.querySelector(sectionOf) ??
        null;
      if (!section) return null;
      for (const candidate of sectionsOf(section)) {
        const slot = fieldSlot(candidate, fieldId);
        if (slot) return slot;
      }
      return null;
    };
    whenDrawn(slotNow, around.find((el) => el.isConnected) ?? null, (slot) => arriveAt(slot, how));
  };
}

/** How long a landing waits for the page to draw what it lands on. */
const DRAW_WAIT_MS = 1000;

/**
 * Run `then` on what `find` finds once the page has drawn it: at the next
 * frame, or, where the write that follows draws it later (a row opened to
 * show its fields), when it appears under `root`, for a moment at most.
 */
export function whenDrawn<T>(
  find: () => T | null,
  root: Element | null,
  then: (found: T) => void,
): void {
  const attempt = () => {
    const found = find();
    if (found !== null) then(found);
    return found !== null;
  };
  const first = () => {
    if (attempt() || root === null || typeof MutationObserver !== "function") return;
    const watch = new MutationObserver(() => {
      if (attempt()) watch.disconnect();
    });
    watch.observe(root, { childList: true, subtree: true });
    setTimeout(() => watch.disconnect(), DRAW_WAIT_MS);
  };
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(first);
  else first();
}

/** How many field values a row instance shows. */
export function fieldSlotCount(instanceKey: string): number {
  return instanceSlots(instanceKey).length;
}
