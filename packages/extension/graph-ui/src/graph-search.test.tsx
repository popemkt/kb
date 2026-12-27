/**
 * Searching the graph from its frame: Enter goes through the matches, each
 * selected and shown by the camera, round the end; the box says where among
 * them the person is and keeps the keyboard.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Window } from "happy-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Force2dView, TreemapView, type RendererKey } from "@kb/graph";
import { GraphCanvasFrame } from "./graph-canvas-frame";
import type { LensNode } from "./graph-lens";
import { matchCount, searchMatches } from "./graph-search";

const lens = (id: string, label: string, degree: number): LensNode => ({
  id,
  label,
  degree,
  tags: [],
  color: "#888",
  size: 4,
  clusterKey: "",
});
const NODES = [
  lens("n.quiet", "A quiet rule", 1),
  lens("n.rules", "Rules of the house", 2),
  lens("n.hub", "The rule of hubs", 9),
  lens("n.rule", "Rule", 1),
  lens("n.other", "Something else", 30),
];

describe("searchMatches", () => {
  it("puts the best name first, then the best connected", () => {
    expect(searchMatches(NODES, " rule ")).toEqual(["n.rule", "n.rules", "n.hub", "n.quiet"]);
  });

  it("matches names only, and an empty query nothing", () => {
    expect(searchMatches(NODES, "n.hub")).toEqual([]);
    expect(searchMatches(NODES, "  ")).toEqual([]);
  });

  it("says how many match, or which this is; nothing of an empty box", () => {
    expect(matchCount("", [], null)).toBe("");
    expect(matchCount("x", [], null)).toBe("No match");
    expect(matchCount("x", ["a"], "a")).toBe("1 match");
    expect(matchCount("x", ["a", "b"], null)).toBe("2 matches");
    expect(matchCount("x", ["a", "b"], "b")).toBe("2 of 2");
  });
});

const press = (key: string, target: EventTarget | null, shiftKey = false) =>
  act(async () => {
    target?.dispatchEvent(
      new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true }),
    );
  });

describe("the graph's search box", () => {
  let dom: Window;
  let container: HTMLDivElement;
  let root: Root;
  const focusNode = vi.fn();
  const onArrive = vi.fn();
  const onSearchChange = vi.fn();

  beforeAll(() => {
    dom = new Window();
    Object.assign(globalThis, {
      window: dom,
      document: dom.document,
      HTMLElement: dom.HTMLElement,
      HTMLInputElement: dom.HTMLInputElement,
      Element: dom.Element,
      KeyboardEvent: dom.KeyboardEvent,
      Event: dom.Event,
      Node: dom.Node,
    });
  });
  beforeEach(() => {
    vi.clearAllMocks();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const onClearSelection = vi.fn();
  const draw = (
    renderer: RendererKey<unknown> = Force2dView,
    selectedNodeId: string | null = null,
  ) =>
    act(() =>
      root.render(
        createElement(GraphCanvasFrame, {
          nodes: NODES,
          renderer,
          controls: {
            fit: () => {},
            zoomIn: () => {},
            zoomOut: () => {},
            reset: () => {},
            focusNode,
          },
          selectedNodeId,
          selection: null,
          onClearSelection,
          onOpenNode: () => {},
          onSearchChange,
          onArrive,
          onFilterChange: () => {},
          children: null,
        }),
      ),
    );
  const box = () => container.querySelector("input");
  const said = () => container.querySelector("[aria-live]")?.textContent;
  const type = (text: string) =>
    act(async () => {
      const input = box();
      if (input === null) return;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      // React, loaded before this DOM, reads a changed value on the next key.
      input.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true }));
    });

  it("opens with the keyboard in it, and an empty box claims no matches", async () => {
    draw();
    await press("/", window);
    expect(document.activeElement).toBe(box());
    expect(said()).toBe("");
    expect(onSearchChange).toHaveBeenLastCalledWith(null);
  });

  it("Enter goes to the next match and round, Shift+Enter back, and the box keeps the keyboard", async () => {
    draw();
    await press("/", window);
    await type("rule");
    expect(said()).toBe("4 matches");
    expect([...(onSearchChange.mock.lastCall?.[0] ?? [])]).toEqual([
      "n.rule",
      "n.rules",
      "n.hub",
      "n.quiet",
    ]);
    const counts: unknown[] = [];
    for (let i = 0; i < 5; i++) {
      await press("Enter", box());
      counts.push(said());
    }
    expect(counts).toEqual(["1 of 4", "2 of 4", "3 of 4", "4 of 4", "1 of 4"]);
    await press("Enter", box(), true);
    expect(onArrive.mock.calls.map(([id]) => id)).toEqual([
      "n.rule",
      "n.rules",
      "n.hub",
      "n.quiet",
      "n.rule",
      "n.quiet",
    ]);
    expect(focusNode.mock.calls).toEqual(onArrive.mock.calls);
    expect(document.activeElement).toBe(box());
    // What is typed next starts from its own best match.
    await type("rules");
    expect(said()).toBe("1 match");
  });

  it("a touch screen's buttons go to the next match and back, and wait while none is", async () => {
    draw();
    await press("/", window);
    const button = (name: string) =>
      container.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
    expect(button("Next match")?.disabled).toBe(true);
    await type("rule");
    act(() => button("Next match")?.click());
    act(() => button("Next match")?.click());
    act(() => button("Previous match")?.click());
    expect(onArrive.mock.calls.map(([id]) => id)).toEqual(["n.rule", "n.rules", "n.rule"]);
    expect(said()).toBe("1 of 4");
  });

  it("a renderer with no camera to move only selects", async () => {
    draw(TreemapView);
    await press("/", window);
    await type("rule");
    await press("Enter", box());
    expect(onArrive).toHaveBeenCalledWith("n.rule");
    expect(focusNode).not.toHaveBeenCalled();
  });

  it("a key that belongs to an IME composition is no command", async () => {
    draw();
    await press("/", window);
    await type("rule");
    // WebKit marks the Enter that ends a composition by its keyCode alone.
    for (const [key, mark] of [
      ["Escape", { isComposing: true }],
      ["Enter", { isComposing: true }],
      ["Enter", { keyCode: 229 }],
    ] as const) {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      for (const [name, value] of Object.entries(mark))
        Object.defineProperty(event, name, { value });
      act(() => void box()?.dispatchEvent(event));
    }
    expect(box()?.value).toBe("rule");
    expect(onArrive).not.toHaveBeenCalled();
  });

  it("Escape forgets the search and closes the box", async () => {
    draw();
    await press("/", window);
    await type("rule");
    await press("Escape", box());
    expect(box()).toBeNull();
    expect(onSearchChange).toHaveBeenLastCalledWith(null);
    await press("/", window);
    expect(box()?.value).toBe("");
  });

  it("Escape from one of the box's own buttons closes it too", async () => {
    draw();
    await press("/", window);
    await type("rule");
    const next = container.querySelector<HTMLButtonElement>('button[aria-label="Next match"]');
    act(() => next?.focus());
    await press("Escape", next);
    expect(box()).toBeNull();
    expect(onClearSelection).not.toHaveBeenCalled();
  });

  it("Escape on the graph lets go of the selected node, then of the search", async () => {
    draw(Force2dView, "n.rule");
    await press("/", window);
    await type("rule");
    act(() => box()?.blur());
    await press("Escape", document.body);
    expect(onClearSelection).toHaveBeenCalledTimes(1);
    expect(box()?.value).toBe("rule");
    draw();
    await press("Escape", document.body);
    expect(box()).toBeNull();
    expect(onSearchChange).toHaveBeenLastCalledWith(null);
  });
});
