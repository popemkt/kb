/**
 * The dismiss stack reads what a popover's last commit rendered: its parts
 * and its dismiss as they are now, not as they were when it opened, through
 * plain callbacks the window's listeners call. What every popover promises
 * is the dismiss contract's (`@kb/ui-test-kit`), run over each one.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Window } from "happy-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDismiss } from "./use-dismiss";

function Popover({ inside, onDismiss }: { inside: string; onDismiss: () => void }) {
  useDismiss(true, { inside: [inside], trigger: null }, onDismiss);
  return createElement("div", { "data-a": "", "data-b": "" });
}

describe("useDismiss", () => {
  let dom: Window;
  let root: Root;
  beforeEach(() => {
    dom = new Window();
    vi.stubGlobal("window", dom);
    vi.stubGlobal("document", dom.document);
    vi.stubGlobal("Node", dom.Node);
    vi.stubGlobal("Element", dom.Element);
    vi.stubGlobal("HTMLElement", dom.HTMLElement);
    vi.stubGlobal("HTMLIFrameElement", dom.HTMLIFrameElement);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  });
  afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });

  it("dismisses through the parts and the dismiss of the last commit", () => {
    const host = dom.document.createElement("div");
    const elsewhere = dom.document.createElement("div");
    dom.document.body.append(host, elsewhere);
    root = createRoot(host as unknown as HTMLElement);
    const calls: string[] = [];
    act(() =>
      root.render(
        createElement(Popover, { inside: "[data-a]", onDismiss: () => calls.push("first") }),
      ),
    );
    act(() =>
      root.render(
        createElement(Popover, { inside: "[data-c]", onDismiss: () => calls.push("second") }),
      ),
    );
    const press = (target: { dispatchEvent: (event: never) => boolean }) =>
      act(() => {
        target.dispatchEvent(
          new dom.PointerEvent("pointerdown", { bubbles: true, cancelable: true }) as never,
        );
      });
    // The panel is no longer inside by the parts it renders now: a press there dismisses.
    const panel = host.querySelector("[data-a]");
    if (panel === null) throw new Error("the popover did not render");
    press(panel);
    expect(calls).toEqual(["second"]);
    act(() => root.unmount());
    press(elsewhere);
    expect(calls).toEqual(["second"]);
  });

  /** A popover with a frame in it that has the keyboard, and a page of its own to show. */
  function framed(onDismiss: () => void) {
    const host = dom.document.createElement("div");
    dom.document.body.append(host);
    root = createRoot(host as unknown as HTMLElement);
    act(() => root.render(createElement(Popover, { inside: "[data-a]", onDismiss })));
    // oxlint-disable-next-line react/iframe-missing-sandbox -- it loads nothing: its page is the one given below
    const frame = dom.document.createElement("iframe");
    let page = new Window().document;
    Object.defineProperty(frame, "contentDocument", { get: () => page });
    host.querySelector("[data-a]")?.append(frame);
    let active: unknown = frame;
    Object.defineProperty(dom.document, "activeElement", { get: () => active });
    return {
      names: (element: unknown) => {
        active = element;
      },
      frame,
      loads: () => {
        page = new Window().document;
        frame.dispatchEvent(new dom.Event("load"));
      },
      escape: () =>
        page.dispatchEvent(
          new dom.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        ),
    };
  }

  it("hears an Escape in a frame the moment it has the keyboard", () => {
    const dismissed = vi.fn();
    const { escape } = framed(dismissed);
    // A key pressed next is heard before any timer set now.
    dom.dispatchEvent(new dom.Event("blur"));
    escape();
    expect(dismissed).toHaveBeenCalledTimes(1);
  });

  it("hears it in a frame the browser names only once the focus has landed", async () => {
    const dismissed = vi.fn();
    const { escape, frame, names } = framed(dismissed);
    names(dom.document.body);
    dom.dispatchEvent(new dom.Event("blur"));
    names(frame);
    await new Promise((landed) => setTimeout(landed));
    escape();
    expect(dismissed).toHaveBeenCalledTimes(1);
  });

  it("hears it in the page the frame shows next", () => {
    const dismissed = vi.fn();
    const { escape, loads } = framed(dismissed);
    dom.dispatchEvent(new dom.Event("blur"));
    loads();
    escape();
    expect(dismissed).toHaveBeenCalledTimes(1);
  });
});
