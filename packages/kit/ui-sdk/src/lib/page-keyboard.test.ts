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
import { holdKeyboard, PAGE_KEYBOARD, pressKeepsKeyboard, takeFocus } from "./page-keyboard";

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
/** What was removed, heard, before anything else a person does is. */
const heard = () => Promise.resolve();
/** A key or a press, heard and done. */
const done = () => new Promise((resolve) => setTimeout(resolve, 5));
/** Hear an `input` of a person at the focus. */
const input = (type: string, event: Event = new window.Event(type)) =>
  (document.activeElement ?? document.body).dispatchEvent(event);
/** Hear `key` pressed at the focus. */
const pressKey = (key: string, held: KeyboardEventInit = {}) =>
  input("keydown", new window.KeyboardEvent("keydown", { ...held, key }));

/** The page as a frame has it, the person in the page round it until they `enter`. */
function framed() {
  let inside = false;
  Object.defineProperty(window, "parent", { value: {} });
  vi.spyOn(document, "hasFocus").mockImplementation(() => inside);
  return () => {
    inside = true;
    window.dispatchEvent(new window.Event("focus"));
  };
}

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

  it("takes it back at once whenever what had it is taken away, until it is let go of", async () => {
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
    pressKey("Tab");
    gone.remove();
    // The browser moves the focus on from what is gone once the key is heard.
    await heard();
    expect(focused()).toBe(document.body);
    next.focus();
    await done();
    expect(focused()).toBe(next);
    letGo();
  });

  it("takes it at once from what goes as a letter is typed, for the next one", async () => {
    const { page, row } = pane("first");
    const letGo = holdKeyboard(page);
    const typeAsItGoes = async (key: string, held?: KeyboardEventInit) => {
      const gone = box(row);
      gone.focus();
      pressKey(key, held);
      gone.remove();
      await heard();
      return focused();
    };
    expect(await typeAsItGoes("a")).toBe(page);
    // A shortcut is a key that may send it on.
    for (const held of [{ metaKey: true }, { ctrlKey: true }]) {
      expect(await typeAsItGoes("k", held)).toBe(document.body);
      await done();
      expect(focused()).toBe(page);
    }
    letGo();
  });

  it("has it once a key that took it away is done, and lets a Tab past the last control go", async () => {
    const { page, row } = pane("first");
    const letGo = holdKeyboard(page);
    row.focus();
    pressKey("Tab");
    row.blur();
    await done();
    expect(focused()).toBe(document.body);
    const gone = box(row);
    gone.focus();
    pressKey("Backspace");
    gone.remove();
    await heard();
    expect(focused()).toBe(document.body);
    await done();
    expect(focused()).toBe(page);
    letGo();
  });

  it("takes it once a press that left it on nothing is over", async () => {
    const { page, row } = pane("first");
    const letGo = holdKeyboard(page);
    for (const end of ["pointerup", "pointercancel", "dragstart"]) {
      row.focus();
      input("pointerdown");
      // The browser takes the focus from the row: what is pressed takes none.
      row.blur();
      box(row).remove();
      await done();
      expect(focused()).toBe(document.body);
      input(end);
      await done();
      expect(focused()).toBe(page);
    }
    letGo();
    row.focus();
    row.blur();
    input("pointerup");
    await done();
    expect(focused()).toBe(document.body);
  });

  it("leaves text a person marked beside the page to be copied", async () => {
    const { page, row } = pane("first");
    const beside = box(document.body);
    beside.textContent = "words to copy";
    const letGo = holdKeyboard(page);
    row.focus();
    row.blur();
    document.getSelection()?.selectAllChildren(beside);
    input("pointerup");
    await done();
    expect(focused()).toBe(document.body);
    document.getSelection()?.collapse(beside, 0);
    input("pointerup");
    await done();
    expect(focused()).toBe(page);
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

describe("a page that another page frames", () => {
  it("leaves the focus with the page round it, and has the keyboard as the person comes in", async () => {
    const enter = framed();
    const { page, row } = pane("first");
    const letGo = holdKeyboard(page);
    row.remove();
    await heard();
    expect(focused()).toBe(document.body);
    enter();
    expect(focused()).toBe(page);
    letGo();
  });

  it("lets go of what had its own focus when the selection moves on out there", () => {
    const enter = framed();
    const { page, row } = pane("first");
    const next = box(page);
    row.focus();
    takeFocus(next);
    expect(focused()).toBe(document.body);
    enter();
    takeFocus(next);
    expect(focused()).toBe(next);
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
