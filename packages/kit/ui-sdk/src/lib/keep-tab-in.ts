import type { KeyboardEvent } from "react";

const FOCUSABLE = [
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "a[href]",
  '[tabindex="0"]',
]
  .map((control) => `${control}:not([tabindex="-1"])`)
  .join();

export const tabStopsIn = (panel: HTMLElement) => panel.querySelectorAll<HTMLElement>(FOCUSABLE);

/**
 * A panel's keydown: Tab and Shift+Tab go round its controls, never out to
 * the page behind it, whatever the panel is: a dialog, a palette, a menu.
 * Whether the key was a Tab, and so done with.
 */
export function keepTabIn(event: KeyboardEvent<HTMLElement>): boolean {
  if (event.key !== "Tab") return false;
  const panel = event.currentTarget;
  const controls = [...tabStopsIn(panel)];
  const active = panel.ownerDocument.activeElement;
  const [first, last] = [controls[0], controls.at(-1)];
  // Between its ends the browser moves the focus, over what is drawn.
  const leaves = event.shiftKey
    ? active === first || active === panel || !panel.contains(active)
    : active === last || first === undefined;
  if (leaves) {
    event.preventDefault();
    (event.shiftKey ? last : first)?.focus();
  }
  return true;
}
