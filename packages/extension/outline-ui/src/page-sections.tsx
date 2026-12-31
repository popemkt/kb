/**
 * What a page draws under its own rows (a definition's instances, its
 * References, a family's section), and the keyboard through it
 * (DESIGN-UI.md → Outline editor, "The rows under a page's rows").
 */
import type { KeyboardEvent, ReactNode } from "react";
import { asElement, asInstance, currentKeymap, focusPage, keyChordEvent } from "@kb/ui-sdk";
import { SELECTION_CONTEXT_ID } from "@kb/outline";
import { useOutlineHost } from "./outline-host";
import {
  leaveUp,
  lineBeside,
  SECTION_LINE,
  SECTION_ROW,
  SECTIONS,
  stepOnto,
} from "./section-lines";

function leaveToPage(sections: Element): void {
  const page = sections.closest<HTMLElement>("[data-page-keyboard]");
  if (page !== null) focusPage(page);
}

/** What the arrows leave from: a line, or a button on one. One that opens a list has its own arrows. */
const LEAVES = `${SECTION_LINE}, button:not([aria-haspopup])`;

/**
 * Open what is under `line`, or close it, by what a press on it does: a
 * heading's own, or a row's bullet. Whether there was that to do.
 */
function fold(line: Element, open: boolean): boolean {
  if (line.getAttribute("aria-expanded") !== String(!open)) return false;
  const folds = line.matches(SECTION_ROW) ? line.querySelector("[data-bullet-kind]") : line;
  asInstance(folds, HTMLElement)?.click();
  return true;
}

export function PageSections({ children }: { readonly children: ReactNode }) {
  const host = useOutlineHost();
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    const from = asElement(e.target);
    // A row opened in place is an outline's, which has its own keys.
    if (e.defaultPrevented || from?.matches(LEAVES) !== true) return;
    if (from.closest("[role='tree']") !== null) return;
    const run = currentKeymap(SELECTION_CONTEXT_ID).resolve(keyChordEvent(e.nativeEvent))?.value
      .run;
    const intent = run !== undefined && "intent" in run ? run.intent : null;
    const sections = e.currentTarget;
    if (intent === "down" || intent === "up") {
      e.preventDefault();
      const line = lineBeside(from, intent === "down" ? 1 : -1);
      if (line !== undefined) stepOnto(line);
      else if (intent === "up" && !leaveUp(host)) leaveToPage(sections);
    } else if (!from.matches(SECTION_LINE)) return;
    else if (intent === "clear") {
      e.preventDefault();
      leaveToPage(sections);
    } else if (intent === "open-or-descend" || intent === "close-or-climb") {
      if (fold(from, intent === "open-or-descend")) e.preventDefault();
    }
  };
  return (
    <div {...{ [SECTIONS]: "true" }} onKeyDown={onKeyDown}>
      {children}
    </div>
  );
}
