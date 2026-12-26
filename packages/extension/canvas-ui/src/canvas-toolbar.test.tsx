/**
 * The tool strip: a family's picker is kept in view by the one mechanism
 * every floating panel uses, from outside the strip, whose blur would hold a
 * fixed box to the strip; and no two marks on the canvas's tools are alike.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { Window } from "happy-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CanvasToolbar } from "./canvas-toolbar";
import { PROJECTION_ICONS, TOOL_LOOKS } from "./canvas-tool-looks";

/** A window as short as a laptop's with its bars, and where the shapes' button stands in it. */
const WINDOW = { width: 1280, height: 600 };
const BUTTON = { left: 233, top: 560, width: 32, height: 32 };
const PICKER = { width: 140, height: 416 };

let root: Root;
let container: HTMLElement;

beforeAll(() => {
  const win = new Window({ url: "https://kb.test/", ...WINDOW });
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    HTMLElement: win.HTMLElement,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const { left, top, width, height } = BUTTON;
  const button = { ...BUTTON, x: left, y: top, right: left + width, bottom: top + height };
  Object.defineProperty(win.HTMLElement.prototype, "getBoundingClientRect", {
    value: () => button,
  });
  Object.defineProperty(win.HTMLElement.prototype, "offsetHeight", { value: PICKER.height });
  Object.defineProperty(win.HTMLElement.prototype, "offsetWidth", { value: PICKER.width });
});

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const noop = () => {};
const find = (selector: string) => container.querySelector<HTMLElement>(selector);
const press = (selector: string) =>
  act(() => {
    find(selector)?.click();
  });

function mount(compact: boolean) {
  act(() =>
    root.render(
      <CanvasToolbar
        compact={compact}
        projection="2d"
        onProjectionChange={noop}
        toolState={{ tool: "select" }}
        onToolChange={noop}
        onToolDoubleClick={noop}
      />,
    ),
  );
}

describe("the tool strip", () => {
  it("opens a family's picker beside its button, whole in the window however low the button is", () => {
    mount(false);
    press('[data-tool="rect"]');
    const picker = find('[data-testid="canvas-shape-picker"]');
    expect(picker?.closest('[data-testid="canvas-toolbar"]')).toBeNull();
    const at = (side: "left" | "top") => Number.parseFloat(picker?.style[side] ?? "");
    expect(at("left")).toBe(BUTTON.left + BUTTON.width + 8);
    expect(at("top")).toBe(WINDOW.height - 8 - PICKER.height);
    // Another family's button takes the picker over; the same one again puts it away.
    press('[data-tool="box"]');
    expect(find('[data-testid="canvas-shape-picker"]')).toBeNull();
    expect(find('[data-testid="canvas-solid-picker"]')?.style.position).toBe("fixed");
    press('[data-tool="box"]');
    expect(find("[role=menu]")).toBeNull();
  });

  it("opens a family's picker over the row along the bottom of a compact stage", () => {
    mount(true);
    press('[data-tool="rect"]');
    const top = Number.parseFloat(find('[data-testid="canvas-shape-picker"]')?.style.top ?? "");
    expect(top + PICKER.height).toBe(BUTTON.top - 8);
  });

  it("gives each tool and each projection a mark of its own", () => {
    const marks = [
      ...Object.entries(TOOL_LOOKS).map(([tool, look]) => [tool, look.icon] as const),
      ...Object.entries(PROJECTION_ICONS),
    ];
    const worn = new Map<string, string>();
    for (const [name, icon] of marks) {
      const mark = renderToStaticMarkup(icon);
      expect(worn.get(mark), `${name} wears the mark of ${worn.get(mark)}`).toBeUndefined();
      worn.set(mark, name);
    }
  });
});
