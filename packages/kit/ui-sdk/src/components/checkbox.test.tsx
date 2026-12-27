/**
 * The checkbox a setting is turned on with: kb's own square, pressed and
 * named by the words beside it as an input's label does.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Window } from "happy-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { present } from "@kb/model";
import { Checkbox } from "./checkbox";

describe("Checkbox", () => {
  let container: HTMLElement;
  let root: Root;

  beforeAll(() => {
    const dom = new Window();
    Object.assign(globalThis, {
      window: dom,
      document: dom.document,
      HTMLElement: dom.HTMLElement,
      Node: dom.Node,
      IS_REACT_ACT_ENVIRONMENT: true,
    });
  });

  beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const mount = (checked: boolean, onChange: (on: boolean) => void, disabled = false) =>
    act(() =>
      root.render(
        <label>
          <span>Include children</span>
          <Checkbox checked={checked} disabled={disabled} onChange={onChange} />
        </label>,
      ),
    );
  const box = () => present(container.querySelector("button"), "box");
  const words = () => present(container.querySelector("span"), "words");

  it("is on or off, drawn as kb's square, and turned the other way by a press on its words", () => {
    const onChange = vi.fn();
    mount(false, onChange);
    expect(box().getAttribute("role")).toBe("checkbox");
    expect(box().getAttribute("aria-checked")).toBe("false");
    expect(box().querySelector("svg")).toBeNull();
    act(() => words().click());
    expect(onChange).toHaveBeenLastCalledWith(true);

    mount(true, onChange);
    expect(box().getAttribute("aria-checked")).toBe("true");
    expect(box().querySelector("svg")).not.toBeNull();
    act(() => box().click());
    expect(onChange).toHaveBeenLastCalledWith(false);
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it("does nothing while it is disabled", () => {
    const onChange = vi.fn();
    mount(true, onChange, true);
    act(() => box().click());
    act(() => words().click());
    expect(onChange).not.toHaveBeenCalled();
  });
});
