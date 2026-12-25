/**
 * The page's keyboard when nothing on the page holds it (DESIGN-UI.md → The
 * outline holds the keyboard). A page driven from the keys marks one element
 * that takes the focus which would otherwise fall to `<body>`, where no key
 * reaches the page. It is no Tab stop, draws no ring and never takes the
 * focus from anything a person is using.
 */
import { nothingHovers } from "./viewport";

const MARK = "data-page-keyboard";

/** What marks the element that holds its page's keyboard. */
export const PAGE_KEYBOARD = { [MARK]: "true", tabIndex: -1 } as const;

/** Whether `el` holds its page's keyboard. */
function holdsPageKeyboard(el: Element | null): boolean {
  return el?.hasAttribute(MARK) === true;
}

/** Whether the focus is nowhere: on the document, or on the page itself. */
export function focusIsFree(focused: Element | null): boolean {
  return focused === null || focused === focused.ownerDocument.body || holdsPageKeyboard(focused);
}

/**
 * Give `page` the keyboard, where a keyboard is what the page is used with:
 * on a device whose pointer is a finger the focus stays as it is.
 */
export function focusPage(page: HTMLElement): void {
  if (!nothingHovers()) page.focus({ preventScroll: true });
}

/** Give the page drawn in `region` the keyboard (`focusPage`); whether one that takes it is there. */
export function focusPageIn(region: Element | null): boolean {
  const page = region?.querySelector<HTMLElement>(`[${MARK}]`) ?? null;
  if (page !== null) focusPage(page);
  return page !== null;
}
