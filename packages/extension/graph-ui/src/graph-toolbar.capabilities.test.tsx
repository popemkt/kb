/**
 * Toolbar must disable unsupported controls with a reason — never look live and no-op.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Window } from "happy-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GraphToolbar } from "./graph-toolbar";
import { Force2dView, TreeView } from "@kb/graph";
import type { GraphCameraControls } from "./graph-camera-controls";
import type { GraphSearch } from "./graph-search";

const search: GraphSearch = {
  open: false,
  query: "",
  found: 0,
  count: "",
  inputRef: { current: null },
  show: () => {},
  type: () => {},
  step: () => {},
  close: () => {},
};

describe("GraphToolbar capabilities", () => {
  let dom: Window;
  let container: HTMLDivElement;
  let root: Root;

  beforeAll(() => {
    dom = new Window();
    const g = globalThis as Record<string, unknown>;
    g.window = dom;
    g.document = dom.document;
    g.HTMLElement = dom.HTMLElement;
    g.KeyboardEvent = dom.KeyboardEvent;
    g.Node = dom.Node;
  });

  beforeEach(() => {
    container = dom.document.createElement("div") as unknown as HTMLDivElement;
    dom.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    (container as unknown as { remove(): void }).remove();
  });

  it("disables zoom buttons for tree when zoom is claimed false", () => {
    const controls: GraphCameraControls = {
      fit: vi.fn(),
      zoomIn: vi.fn(),
      zoomOut: vi.fn(),
      reset: vi.fn(),
      focusNode: vi.fn(),
    };
    const caps = { ...TreeView.renderer.capabilities, zoom: false };
    act(() => {
      root.render(
        createElement(GraphToolbar, {
          capabilities: caps,
          controls,
          selectedNodeId: null,
          compact: false,
          search,
        }),
      );
    });
    const zoomIn = container.querySelector(
      'button[aria-label="Zoom is not available in this renderer"]',
    );
    expect(zoomIn).toBeTruthy();
    expect((zoomIn as HTMLButtonElement).disabled).toBe(true);
    // In a working button's ink and faded, so it does not pass for a quieter working one.
    expect(zoomIn?.className).toBe(container.querySelector('[aria-label="Search"]')?.className);
    expect(zoomIn?.classList.contains("disabled:opacity-40")).toBe(true);
    act(() => {
      (zoomIn as HTMLButtonElement).click();
    });
    expect(controls.zoomIn).not.toHaveBeenCalled();
  });

  it("invokes fit when capability is enabled", () => {
    const controls: GraphCameraControls = {
      fit: vi.fn(),
      zoomIn: vi.fn(),
      zoomOut: vi.fn(),
      reset: vi.fn(),
      focusNode: vi.fn(),
    };
    act(() => {
      root.render(
        createElement(GraphToolbar, {
          capabilities: Force2dView.renderer.capabilities,
          controls,
          selectedNodeId: null,
          compact: false,
          search,
        }),
      );
    });
    const fit = container.querySelector('button[aria-label="Fit view"]') as HTMLButtonElement;
    // Its key is the tooltip's and the shortcut's, not its name's.
    expect(fit.title).toBe("Fit view (f)");
    expect(fit.getAttribute("aria-keyshortcuts")).toBe("f");
    expect(fit.disabled).toBe(false);
    act(() => fit.click());
    expect(controls.fit).toHaveBeenCalledTimes(1);
  });

  it("an open search has a compact frame's toolbar to itself", () => {
    const draw = (compact: boolean, open: boolean) =>
      act(() =>
        root.render(
          createElement(GraphToolbar, {
            capabilities: Force2dView.renderer.capabilities,
            controls: null,
            selectedNodeId: null,
            compact,
            search: { ...search, open },
          }),
        ),
      );
    const buttons = () =>
      [...container.querySelectorAll("button")].map((b) => b.getAttribute("aria-label"));
    draw(true, false);
    const all = buttons();
    expect(all[0]).toBe("Search");
    const field = ["Previous match", "Next match", "Close search"];
    draw(true, true);
    expect(buttons()).toEqual(field);
    draw(false, true);
    expect(buttons()).toEqual([...field, ...all]);
  });
});
