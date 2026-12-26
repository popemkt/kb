/**
 * The page's keyboard when nothing on the page holds it (DESIGN-UI.md → The
 * outline holds the keyboard). A page driven from the keys marks one element
 * that takes the focus which would otherwise fall to `<body>`, where no key
 * reaches the page. It is no Tab stop, draws no ring and never takes the
 * focus from anything a person is using.
 */
import type { MouseEvent as ReactMouseEvent } from "react";
import { popoverOpen } from "../components/use-dismiss";
import { asInstance } from "./dom";
import { followPersonInputs } from "./person-inputs";
import { nothingHovers } from "./viewport";

const MARK = "data-page-keyboard";
const PANE = "[data-pane]";
const ROW = "[data-node-row='true']";

/** What marks the element that holds its page's keyboard. */
export const PAGE_KEYBOARD = { [MARK]: "true", tabIndex: -1 } as const;

/** Whether `el` holds its page's keyboard. */
function holdsPageKeyboard(el: Element | null): boolean {
  return el?.hasAttribute(MARK) === true;
}

/** Whether nothing has the focus: it is on the document. */
const focusIsLost = (focused: Element | null): boolean =>
  focused === null || focused === focused.ownerDocument.body;

/** Whether the focus is nowhere: on the document, or on the page itself. */
export function focusIsFree(focused: Element | null): boolean {
  return focusIsLost(focused) || holdsPageKeyboard(focused);
}

/** Whether another page frames `doc`'s and the person is in that one: the focus is out there. */
function focusIsAround(doc: Document): boolean {
  const view = doc.defaultView;
  return view !== null && view.parent !== view && !doc.hasFocus();
}

/**
 * Give `el` the focus nobody asked it to have, as the page follows what
 * changed. A page that another one frames (the atlas's copy of kb, a panel)
 * takes it only while the person is in it: from out there it lets go of what
 * had its own focus, and `holdKeyboard` gives it to the page as they come in.
 */
export function takeFocus(el: HTMLElement): void {
  const { ownerDocument: doc } = el;
  if (focusIsAround(doc)) asInstance(doc.activeElement, HTMLElement)?.blur();
  else el.focus({ preventScroll: true });
}

/**
 * Give `page` the keyboard (`takeFocus`), where a keyboard is what the page
 * is used with: on a device whose pointer is a finger the focus stays as it is.
 */
export function focusPage(page: HTMLElement): void {
  if (!nothingHovers()) takeFocus(page);
}

/** Give the page drawn in `region` the keyboard (`focusPage`); whether one that takes it is there. */
export function focusPageIn(region: Element | null): boolean {
  const page = region?.querySelector<HTMLElement>(`[${MARK}]`) ?? null;
  if (page !== null) focusPage(page);
  return page !== null;
}

/**
 * Hold the keyboard for `page` while a person is in its pane: it takes the
 * focus as they enter the pane, from nothing or from the pane they left, and
 * again whenever what had the focus is taken away, which no event tells: at
 * once, so no letter being typed falls on nothing. A press, or a key that is
 * no letter, may send the focus on itself, as a Tab does, so what one took
 * away, or a press left on nothing, is held once it is done; a Tab past the
 * last control goes on out of the page. An open popover keeps its own, and so does text a person has
 * marked, to be copied. A page that another one frames has it as the person
 * comes in (`takeFocus`). Returns how to let go.
 */
export function holdKeyboard(page: HTMLElement): () => void {
  const { ownerDocument: doc } = page;
  const view = doc.defaultView;
  if (view === null) return () => undefined;
  const from = doc.activeElement;
  const otherPane =
    (from?.closest(PANE) ?? null) !== null && page.closest(PANE)?.contains(from) === false;
  if (otherPane || focusIsFree(from)) focusPage(page);
  // Whether what is being answered has left the focus to be held.
  let left = false;
  const hold = () => {
    if (!focusIsLost(doc.activeElement) || popoverOpen()) return;
    if (inputs.answering()) left = true;
    else if (doc.getSelection()?.isCollapsed !== false) focusPage(page);
  };
  const inputs = followPersonInputs(view, {
    began: (input) => {
      left ||= input.type !== "keydown";
    },
    answered: () => {
      if (left) hold();
      left = false;
    },
  });
  view.addEventListener("focus", hold);
  const taken = new view.MutationObserver(hold);
  taken.observe(doc.body, { childList: true, subtree: true });
  return () => {
    taken.disconnect();
    inputs.stop();
    view.removeEventListener("focus", hold);
  };
}

/**
 * A press on a control that only acts on its row, such as its bullet, takes
 * no focus: the row, or the text edited in one, keeps it. What has it
 * anywhere else (a value being typed, a box beside the page) ends as on any
 * press outside it, and the page has the keyboard.
 */
export function pressKeepsKeyboard(e: ReactMouseEvent): void {
  const page = e.currentTarget.closest<HTMLElement>(`[${MARK}]`);
  if (page === null) return;
  e.preventDefault();
  // Any press brings the person into the page's window; one that is taken has to say so.
  page.ownerDocument.defaultView?.focus();
  const from = page.ownerDocument.activeElement;
  if (page.contains(from) && (from === page || (from?.closest(ROW) ?? null) !== null)) return;
  asInstance(from, HTMLElement)?.blur();
  focusPage(page);
}
