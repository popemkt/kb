/**
 * The add row every list, view and page ends in (DESIGN-UI.md → Outline
 * layout, "A ghost row is an add row"): a button the keyboard reaches and
 * presses, whose plus and words hide and show together (`Reveal`).
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Window } from "happy-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { present } from "@kb/model";
import { AddRow } from "./add-row";
import { RowTabProvider } from "./row-tab";

describe("AddRow", () => {
  let container: HTMLElement;
  let root: Root;

  beforeAll(() => {
    const dom = new Window();
    Object.assign(globalThis, {
      window: dom,
      document: dom.document,
      HTMLElement: dom.HTMLElement,
      Node: dom.Node,
      KeyboardEvent: dom.KeyboardEvent,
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

  const line = () => present(container.querySelector<HTMLElement>("[role=button]"), "add row");
  /** What the row says, and whether each part of it is hidden until the line shows it. */
  const said = () => {
    const plus = present(line().querySelector("svg"), "plus");
    const words = present(
      [...line().querySelectorAll("span")].find((el) => el.textContent === "New node"),
      "words",
    );
    return [plus, words].map((part) => part.closest(".kb-hidden")?.getAttribute("data-reveal"));
  };

  it("hides its plus and its words together until the line is pointed at or focused", () => {
    act(() => root.render(<AddRow label="Add a row" atRest={false} onAdd={vi.fn()} />));
    expect(said()).toEqual(["ghost", "ghost"]);
    // The line is what shows them, and it holds its place.
    expect(line().className).toContain("group/ghost");
  });

  it("draws both at rest where it says so", () => {
    act(() => root.render(<AddRow label="Add a row" atRest onAdd={vi.fn()} />));
    expect(said()).toEqual([undefined, undefined]);
  });

  it("is a button the keyboard reaches and presses, named for where it adds", () => {
    const onAdd = vi.fn();
    act(() => root.render(<AddRow label="Add to Doing" onAdd={onAdd} />));
    expect(line().getAttribute("aria-label")).toBe("Add to Doing");
    expect(line().title).toBe("Add to Doing");
    expect(line().tabIndex).toBe(0);
    // It keeps the page's focus ring.
    expect(line().className).not.toContain("outline-none");
    const press = (key: string) =>
      act(() => {
        line().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
      });
    press("Enter");
    press(" ");
    press("a");
    act(() => line().click());
    expect(onAdd).toHaveBeenCalledTimes(3);
  });

  it("is a Tab stop only while its row's controls are", () => {
    act(() =>
      root.render(
        <RowTabProvider value={false}>
          <AddRow label="Add a row" onAdd={vi.fn()} />
        </RowTabProvider>,
      ),
    );
    expect(line().tabIndex).toBe(-1);
  });
});
