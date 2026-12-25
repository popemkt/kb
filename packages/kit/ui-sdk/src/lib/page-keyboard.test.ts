/**
 * The page's keyboard (DESIGN-UI.md → The outline holds the keyboard): what
 * holds it takes the focus that would be on nothing, and a press on a control
 * that acts on its row leaves it where it is.
 */
import { act, createElement, type MouseEvent as ReactMouseEvent } from "react";
import { createRoot } from "react-dom/client";
import { Window } from "happy-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDismiss } from "../components/use-dismiss";
import { holdKeyboard, PAGE_KEYBOARD, pressKeepsKeyboard } from "./page-keyboard";

beforeEach(() => {
  const dom = new Window();
  vi.stubGlobal("window", dom);
  vi.stubGlobal("document", dom.document);
  vi.stubGlobal("Node", dom.Node);
  vi.stubGlobal("Element", dom.Element);
  vi.stubGlobal("HTMLElement", dom.HTMLElement);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});
afterEach(() => vi.unstubAllGlobals());

/** A focusable box, put in `at`. */
function box(at: Element, tabIndex = 0): HTMLElement {
  const made = document.createElement("div");
  made.tabIndex = tabIndex;
  at.append(made);
  return made;
}

/** A pane with its page, which can hold the keyboard, and a row in it. */
function pane(id: string) {
  const at = document.createElement("div");
  at.dataset.pane = id;
  document.body.append(at);
  const page = box(at, PAGE_KEYBOARD.tabIndex);
  page.setAttribute("data-page-keyboard", "true");
  const row = box(page);
  row.setAttribute("data-node-row", "true");
  return { page, row };
}

/** A popover of buttons. */
function Popover({ items }: { items: readonly string[] }) {
  useDismiss(true, { inside: ["[data-popover]"], trigger: null }, () => undefined);
  const made = items.map((item) => createElement("button", { key: item, id: item }, item));
  return createElement("div", { "data-popover": "" }, made);
}

/** Press `control` as a mouse does; whether the press was taken before it moved the focus. */
function press(control: HTMLElement): boolean {
  const preventDefault = vi.fn();
  const event = { currentTarget: control, preventDefault } as Partial<ReactMouseEvent>;
  pressKeepsKeyboard(event as ReactMouseEvent);
  return preventDefault.mock.calls.length > 0;
}

const focused = () => document.activeElement;
/** What was removed, heard. */
const heard = () => new Promise((resolve) => setTimeout(resolve, 5));

describe("holding the keyboard for a page", () => {
  it("takes it as its pane is entered, from nothing or from the pane left", () => {
    const first = pane("first");
    const second = pane("second");
    const letGo = holdKeyboard(first.page);
    expect(focused()).toBe(first.page);
    letGo();
    first.row.focus();
    holdKeyboard(second.page)();
    expect(focused()).toBe(second.page);
  });

  it("leaves it with what the pane entered already has, and with a box beside the panes", () => {
    const { page, row } = pane("first");
    row.focus();
    holdKeyboard(page)();
    expect(focused()).toBe(row);
    const search = box(document.body);
    search.focus();
    holdKeyboard(page)();
    expect(focused()).toBe(search);
  });

  it("takes it back whenever what had it is taken away, until it is let go of", async () => {
    const { page, row } = pane("first");
    const letGo = holdKeyboard(page);
    for (const at of [row, page, document.body]) {
      const gone = box(at);
      gone.focus();
      box(row).remove();
      await heard();
      expect(focused()).toBe(gone);
      gone.remove();
      await heard();
      expect(focused()).toBe(page);
    }
    letGo();
    const gone = box(row);
    gone.focus();
    gone.remove();
    await heard();
    expect(focused()).toBe(document.body);
  });

  it("lets the key that took it away send it on, as a Tab does", async () => {
    const { page, row } = pane("first");
    const next = box(document.body);
    const letGo = holdKeyboard(page);
    const gone = box(row);
    gone.focus();
    gone.remove();
    // The browser moves the focus on from what is gone once the key is heard.
    await Promise.resolve();
    expect(focused()).toBe(document.body);
    next.focus();
    await heard();
    expect(focused()).toBe(next);
    letGo();
  });

  it("leaves an open popover what is in it, and has it once the popover closes", async () => {
    const { page } = pane("first");
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const letGo = holdKeyboard(page);
    act(() => root.render(createElement(Popover, { items: ["a", "b"] })));
    document.querySelector<HTMLElement>("#a")?.focus();
    act(() => root.render(createElement(Popover, { items: ["b"] })));
    await heard();
    expect(focused()).toBe(document.body);
    act(() => root.unmount());
    await heard();
    expect(focused()).toBe(page);
    letGo();
  });
});

describe("a press on a control that acts on its row", () => {
  it("leaves the keyboard with a row of its page, a text in one, and the page", () => {
    const { page, row } = pane("first");
    const bullet = box(row, -1);
    for (const at of [row, box(row), page]) {
      at.focus();
      expect(press(bullet)).toBe(true);
      expect(focused()).toBe(at);
    }
  });

  it("ends what is typed anywhere else, and gives the page the keyboard", () => {
    const { page, row } = pane("first");
    const bullet = box(row, -1);
    for (const at of [page, document.body, pane("second").row]) {
      const typing = box(at);
      const ended = vi.fn();
      typing.addEventListener("blur", ended);
      typing.focus();
      expect(press(bullet)).toBe(true);
      expect(ended).toHaveBeenCalledOnce();
      expect(focused()).toBe(page);
    }
  });

  it("is any other press where no page holds the keyboard, as on a canvas", () => {
    const card = box(document.body);
    card.focus();
    expect(press(box(card, -1))).toBe(false);
  });
});
