/**
 * A floating panel stands inside what the person can see (`visibleArea`),
 * which an on-screen keyboard makes smaller than the window: below its
 * anchor, above it when there is little room below, over it when there is
 * room on neither side, and never taller than the room it has. What the
 * person types in, the panel or its anchor, stays put and in sight.
 */
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { Window } from "happy-dom";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { useAnchoredPosition } from "./use-anchored-position";

/** The window, and the part of it a keyboard leaves: what the page is told of both. */
const WINDOW = { width: 390, height: 844 };
const KEYBOARD = 336;

/** The visual viewport, as a browser reports it. */
const seen = Object.assign(new EventTarget(), {
  offsetTop: 0,
  offsetLeft: 0,
  width: WINDOW.width,
  height: WINDOW.height,
});

const PANEL = { width: 300, height: 320 };

/** Holds `panel` by `anchor`, beside it or under it, and says where. */
function Placed({
  anchor,
  panel,
  beside,
}: Record<"anchor" | "panel", { current: HTMLElement }> & { beside: boolean }) {
  const standing = beside ? ({ side: "beside", gap: 8 } as const) : {};
  const style = useAnchoredPosition(anchor, panel, true, standing);
  return createElement("output", null, JSON.stringify(style ?? null));
}

const rect = (x: number, y: number, width: number, height: number): DOMRect =>
  Object.assign(
    { x, y, width, height, left: x, top: y, right: x + width, bottom: y + height },
    {
      toJSON: () => ({}),
    },
  );

/** A new part of the page. */
const part = () => document.body.appendChild(document.createElement("div"));

/** The caret goes into an input in `within`. */
const typeIn = (within: HTMLElement) => within.appendChild(document.createElement("input")).focus();

describe("useAnchoredPosition", () => {
  let dom: Window;
  const g = globalThis as Record<string, unknown>;
  const before = new Map(["window", "document", "HTMLElement"].map((key) => [key, g[key]]));

  beforeAll(() => {
    dom = new Window();
    Object.assign(dom, { innerWidth: WINDOW.width, innerHeight: WINDOW.height });
    Object.defineProperty(dom, "visualViewport", { configurable: true, value: seen });
    g.window = dom;
    g.document = dom.document;
    g.HTMLElement = dom.HTMLElement;
    g.IS_REACT_ACT_ENVIRONMENT = true;
  });
  afterAll(() => {
    for (const [key, value] of before) g[key] = value;
  });

  /** A panel `height` tall by a row 28px high at `top`, and how what happens next places it; `tool`, beside a button at that left edge. */
  function open(top: number, height = PANEL.height, tool: number | null = null) {
    const [host, row, panel] = [part(), part(), part()];
    row.getBoundingClientRect = () =>
      tool === null ? rect(24, top, 340, 28) : rect(tool, top, 32, 32);
    const size = { height };
    Object.defineProperty(panel, "offsetWidth", { value: PANEL.width });
    // As a browser lays it out: what it holds, cut to the height it was given.
    Object.defineProperty(panel, "offsetHeight", {
      get: () => Math.min(size.height, style()?.maxHeight ?? Infinity),
    });
    const root = createRoot(host);
    const style = (): { top: number; maxHeight: number } | null => JSON.parse(host.textContent);
    act(() =>
      root.render(
        createElement(Placed, {
          anchor: { current: row },
          panel: { current: panel },
          beside: tool !== null,
        }),
      ),
    );
    return {
      row,
      panel,
      style,
      /** What it holds becomes `next` tall; a size observer would say so. */
      holds: (next: number) => {
        size.height = next;
        act(() => void seen.dispatchEvent(new Event("resize")));
        return style();
      },
      close: () => {
        act(() => root.unmount());
        for (const one of [host, row, panel]) one.remove();
      },
    };
  }

  /** Where that panel is put, once `then` has happened. */
  function placed(top: number, height = PANEL.height, then: () => void = () => {}) {
    const one = open(top, height);
    act(then);
    const style = one.style();
    one.close();
    return style;
  }

  /** The keyboard comes up, or goes: the window keeps its size, and only the visual viewport says so. */
  const keyboard = (up: boolean) => () => {
    seen.height = WINDOW.height - (up ? KEYBOARD : 0);
    seen.dispatchEvent(new Event("resize"));
  };

  it("goes below its anchor, and above it at the bottom of the screen", () => {
    expect(placed(100)).toEqual({ position: "fixed", top: 132, left: 24, maxHeight: 704 });
    expect(placed(800)).toEqual({ position: "fixed", top: 476, left: 24, maxHeight: 788 });
  });

  it("follows the visible area as a keyboard covers the page", () => {
    try {
      // 844 high there is room below the row; 508 high there is not.
      expect(placed(420, PANEL.height, keyboard(true))).toEqual({
        position: "fixed",
        top: 96,
        left: 24,
        maxHeight: 408,
      });
    } finally {
      keyboard(false)();
    }
  });

  it("covers its anchor when neither side has room, and is no taller than what is seen", () => {
    try {
      seen.height = 200;
      expect(placed(90)).toEqual({ position: "fixed", top: 8, left: 24, maxHeight: 184 });
      // One that fits beside its anchor stays beside it.
      expect(placed(90, 60)).toEqual({ position: "fixed", top: 122, left: 24, maxHeight: 70 });
    } finally {
      seen.height = WINDOW.height;
    }
  });

  it("never covers the words typed in its anchor", () => {
    try {
      seen.height = 200;
      const one = open(90, 40);
      typeIn(one.row);
      one.holds(PANEL.height);
      expect(one.holds(PANEL.height)).toMatchObject({ top: 8, maxHeight: 78 });
      one.close();
    } finally {
      seen.height = WINDOW.height;
    }
  });

  it("keeps the filter typed in it where it is, as its list gets shorter and longer", () => {
    const one = open(700);
    typeIn(one.panel);
    expect(one.style()).toMatchObject({ top: 376 });
    // Short enough now to fit under the row.
    expect(one.holds(60)).toMatchObject({ top: 376 });
    expect(one.holds(PANEL.height)).toMatchObject({ top: 376, maxHeight: 688 });
    one.close();
  });

  it("stays by its anchor as it gets shorter, when nothing in it is typed in", () => {
    const one = open(700);
    expect(one.holds(60)).toMatchObject({ top: 636 });
    one.close();
  });

  it("goes above once it is cut to the room below", () => {
    const one = open(700, 60);
    expect(one.style()).toMatchObject({ top: 732, maxHeight: 104 });
    // Cut to 104 first, which says it holds more than that.
    one.holds(PANEL.height);
    expect(one.holds(PANEL.height)).toMatchObject({ top: 376 });
    one.close();
  });

  it("stands beside a tool of a column, level with it, moved up only as far as shows all of it", () => {
    const beside = (top: number, height: number, tool = 13) => {
      const one = open(top, height, tool);
      const style = one.style();
      one.close();
      return style;
    };
    const maxHeight = WINDOW.height - 16;
    expect(beside(100, 320)).toEqual({ position: "fixed", top: 100, left: 53, maxHeight });
    // Low in the column, it moves up until its last row shows.
    expect(beside(700, 320)).toEqual({ position: "fixed", top: 516, left: 53, maxHeight });
    // Taller than the page, it takes all the height there is and scrolls.
    expect(beside(700, 2000)).toMatchObject({ top: 8, maxHeight });
    // With no room on the right it stands on the left.
    expect(beside(100, 320, 340)).toMatchObject({ left: 32 });
  });

  it("stays in what a pinch shows of the page", () => {
    try {
      Object.assign(seen, { offsetTop: 300, offsetLeft: 40, width: 340, height: 500 });
      // The row's top has been panned out of view.
      expect(placed(200)).toEqual({ position: "fixed", top: 308, left: 48, maxHeight: 484 });
    } finally {
      Object.assign(seen, { offsetTop: 0, offsetLeft: 0, ...WINDOW });
    }
  });
});
