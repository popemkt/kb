/**
 * What the 2D stage draws again on a change (DESIGN-UI.md → Canvas →
 * Update cost): a camera move draws no item and no edge again, a moved item
 * draws itself and the edges at its ends, a change elsewhere in the store
 * draws nothing again, and the stage draws only what its floor window
 * meets — but the selection wherever it is. A pan inside the window's
 * cells draws nothing, and one across them draws only what it brings in.
 * These are the counts the canvas's frame times rest on; the frame times
 * themselves are measured, not gated here.
 */
// GAP [[01M5PMJEGCJPMVNCKBDYZ0V57G]] the 60fps bar is measured on a scratch benchmark, not gated
import { act, createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Window } from "happy-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type * as KbCanvas from "@kb/canvas";
import type { CanvasDoc, CanvasEdge, CanvasGroupNode, CanvasNode } from "@kb/canvas";
import type * as CardBox from "./canvas-card-box";
import type * as Visible from "./canvas-visible";
import { appearanceOf, syncUiPlugins, TIMING_FALLBACK, type OutlineNode } from "@kb/ui-sdk";
import { testBrowserHost, testHostPlugin } from "@kb/ui-test-kit";
import { EMPTY_SELECTION, selectNode, type CanvasSelection } from "./canvas-selection";
import { canvasWorld } from "@kb/canvas";
import { viewOfPan } from "./canvas-camera";
import { CanvasCameraRig } from "./canvas-camera-rig";
import type { CanvasComments } from "./use-canvas-comments";

/**
 * Every item and every edge drawn, by id, in the order they were; how often
 * the items were walked; and how often the layers over the stage placed
 * their link marks and their comment pins.
 */
const drawn = vi.hoisted(() => ({
  items: [] as string[],
  edges: [] as string[],
  walks: 0,
  marks: 0,
  pins: 0,
}));

// Each item is laid out once per draw (`cardBoxStyle`), each edge painted once (`edgePaint`),
// and the item layer walks the items in paint order once each time it is drawn (`paintOrder`).
vi.mock("./canvas-card-box", async (importOriginal) => {
  const actual = await importOriginal<typeof CardBox>();
  return {
    ...actual,
    cardBoxStyle: (card: CanvasNode) => {
      drawn.items.push(card.id);
      return actual.cardBoxStyle(card);
    },
  };
});
vi.mock("@kb/canvas", async (importOriginal) => {
  const actual = await importOriginal<typeof KbCanvas>();
  return {
    ...actual,
    edgePaint: (edge: CanvasEdge, ...rest: [Parameters<typeof actual.edgePaint>[1]]) => {
      drawn.edges.push(edge.id);
      return actual.edgePaint(edge, ...rest);
    },
    paintOrder: (nodes: readonly CanvasNode[]) => {
      drawn.walks += 1;
      return actual.paintOrder(nodes);
    },
  };
});

// Each layer over the stage places its marks (`linkMarks`) and its pins (`threadPins`) once per draw.
vi.mock("./canvas-visible", async (importOriginal) => {
  const actual = await importOriginal<typeof Visible>();
  return {
    ...actual,
    linkMarks: (...args: Parameters<typeof actual.linkMarks>) => {
      drawn.marks += 1;
      return actual.linkMarks(...args);
    },
    threadPins: (...args: Parameters<typeof actual.threadPins>) => {
      drawn.pins += 1;
      return actual.threadPins(...args);
    },
  };
});

import { CanvasStage } from "./canvas-stage";
import { CanvasLinkMarks } from "./canvas-link-marks";
import { CanvasCommentLayer } from "./canvas-comments";

const noop = () => {};

/** A row of `count` cards 200 apart, each joined to the next. */
function row(count: number): CanvasDoc {
  const nodes: CanvasNode[] = Array.from({ length: count }, (_, i) => ({
    id: `n${i}`,
    type: "text",
    text: `card ${i}`,
    x: i * 200,
    y: 0,
    width: 120,
    height: 60,
  }));
  const edges: CanvasEdge[] = nodes.slice(1).map((node, i) => ({
    id: `e${i}`,
    fromNode: `n${i}`,
    toNode: node.id,
  }));
  return { nodes, edges };
}

interface Shown {
  readonly doc: CanvasDoc;
  readonly pan?: { x: number; y: number };
  readonly zoom?: number;
  readonly selection?: CanvasSelection;
  readonly nodes?: ReadonlyMap<string, OutlineNode>;
  /** The item whose editor is open. */
  readonly editing?: string;
}

let root: Root;
let container: HTMLElement;

/** Draw the stage as `shown` says, every handler made anew as a page makes them. */
function show({
  doc,
  pan = { x: 0, y: 0 },
  zoom = 1,
  selection = EMPTY_SELECTION,
  nodes,
  editing,
}: Shown) {
  act(() =>
    root.render(
      createElement(CanvasStage, {
        doc,
        nodes: nodes ?? new Map(),
        byId: new Map(doc.nodes.map((n) => [n.id, n])),
        selection,
        pan,
        zoom,
        panning: false,
        toolState: { tool: "select" },
        editingEdgeLabel: null,
        edgeDrag: null,
        carrying: false,
        snapGuides: [],
        marqueeRect: null,
        onEditingEdgeLabelChange: () => {},
        onEdgeLabelCommit: () => {},
        onCardSelect: () => {},
        onCardChange: () => {},
        onResizeStart: () => {},
        onRotateStart: () => {},
        onPortDown: () => {},
        onWheel: () => {},
        onPointerDownStage: () => {},
        onModalPress: () => false,
        onPointerMove: () => {},
        onPointerUp: () => {},
        onPointerCancel: () => {},
        onDoubleClickStage: () => {},
        handleCardPointerDown: () => {},
        handleEdgeClick: () => {},
        editing: editing ?? null,
        onEdit: () => {},
      }),
    ),
  );
}

/** The page's host, which says what `restyle` last painted the page in. */
let painted = appearanceOf("kb", false, "standard");
const host = testBrowserHost({ appearance: () => painted });

/** The node a node's card shows. */
const shownNode: OutlineNode = {
  id: "word",
  text: "First words",
  parentId: null,
  children: [],
  collapsed: true,
  props: {},
  createdAt: "",
  updatedAt: "",
  tags: [],
};

/** Paint the page in the design system `skin`, which cuts its corners as `corner` says. */
function restyle(skin: string, corner: string): void {
  const page = document.documentElement;
  page.setAttribute("data-theme", skin);
  page.style.setProperty("--corner-shape", corner);
  painted = appearanceOf(skin, false, "standard");
  act(() => host.setNodes([shownNode]));
}

/** What the next `act` draws: the ids drawn while `change` runs. */
function drawnBy(change: () => void): { items: string[]; edges: string[] } {
  drawn.items.length = 0;
  drawn.edges.length = 0;
  drawn.walks = 0;
  change();
  return { items: [...drawn.items], edges: [...drawn.edges] };
}

const cardsShown = () =>
  [...container.querySelectorAll<HTMLElement>("[data-card-id]")].map((el) => el.dataset.cardId);
const edgesShown = () =>
  [...container.querySelectorAll<HTMLElement>("[data-edge-id]")].map((el) => el.dataset.edgeId);

/** A 40-unit card at `x`, `y`. */
const smallCard = (id: string, x: number, y: number): CanvasNode => ({
  id,
  type: "text",
  text: id,
  x,
  y,
  width: 40,
  height: 40,
});

/** An edge from `from` to `to`, named for its ends. */
const joined = (from: string, to: string): CanvasEdge => ({
  id: `${from}${to}`,
  fromNode: from,
  toNode: to,
});

/** `doc` with `frame` added at its foot, holding the first `held` items. */
function framed(doc: CanvasDoc, held: number): CanvasDoc {
  const frame: CanvasGroupNode = {
    id: "f",
    type: "group",
    label: "f",
    x: -20,
    y: -20,
    width: held * 200,
    height: 100,
  };
  const nodes = doc.nodes.map((node, i) => (i < held ? { ...node, parent: "f" } : node));
  return { ...doc, nodes: [frame, ...nodes] };
}

beforeAll(() => {
  const win = new Window({ url: "https://kb.test/" });
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    HTMLElement: win.HTMLElement,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  syncUiPlugins([testHostPlugin(host)]);
});

beforeEach(() => {
  restyle("kb", "round");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("what the 2D stage draws again", () => {
  it("a camera move draws no item and no edge again", () => {
    const doc = row(50);
    show({ doc });
    const moved = drawnBy(() => {
      show({ doc, pan: { x: -40, y: 12 } });
      show({ doc, pan: { x: -80, y: 24 }, zoom: 1.1 });
    });
    expect(moved).toEqual({ items: [], edges: [] });
  });

  it("another design system draws every item again, its corners measured in it", () => {
    const doc = row(3);
    show({ doc });
    const { items, edges } = drawnBy(() => restyle("yorha.theme", "square"));
    expect(items).toEqual(["n0", "n1", "n2"]);
    expect(edges).toEqual([]);
  });

  it.each<[string, CanvasNode]>([
    ["a text card", { ...smallCard("t", 0, 0), type: "text", text: "First words" }],
    ["a shape", { ...smallCard("s", 0, 0), type: "shape", shape: "rect", label: "First words" }],
    ["a node's card", { ...smallCard("k", 0, 0), type: "kb-node", nodeId: shownNode.id }],
  ])("%s being edited stays in its editor when the design system changes", (_, item) => {
    show({ doc: { nodes: [item], edges: [] }, editing: item.id });
    const outline = () => container.querySelector("[data-outline-path]")?.getAttribute("d");
    const round = outline();
    // What is typed is the editor's until its edit ends, and so is the caret in it.
    const editor = document.activeElement;
    expect(editor?.matches("input, textarea, [contenteditable=true]")).toBe(true);
    const field = container.querySelector<HTMLInputElement>("input, textarea");
    if (field === null) editor?.append(" typed");
    else field.setSelectionRange(5, 5);

    restyle("yorha.theme", "square");

    expect(outline()).not.toBe(round);
    expect(document.activeElement).toBe(editor);
    if (field === null) expect(editor?.textContent).toBe("First words typed");
    else expect(field.selectionStart).toBe(5);
  });

  it("a moved item draws itself and the edges at its ends, and nothing else", () => {
    const doc = row(50);
    show({ doc });
    const [first, second, ...rest] = doc.nodes;
    if (first === undefined || second === undefined) throw new Error("a row of cards");
    const dragged = { ...doc, nodes: [first, { ...second, x: second.x + 15 }, ...rest] };
    expect(drawnBy(() => show({ doc: dragged }))).toEqual({ items: ["n1"], edges: ["e0", "e1"] });
  });

  it("a change elsewhere in the store draws nothing again", () => {
    const doc = row(50);
    show({ doc, nodes: new Map() });
    expect(drawnBy(() => show({ doc, nodes: new Map() }))).toEqual({ items: [], edges: [] });
  });

  it("an edit elsewhere draws no item a frame holds again", () => {
    const doc = framed(row(20), 5);
    show({ doc });
    const nodes = doc.nodes.map((node) => (node.id === "n10" ? { ...node, y: 30 } : node));
    expect(drawnBy(() => show({ doc: { ...doc, nodes } })).items).toEqual(["n10"]);
  });

  it("selecting an item draws that item, and no other", () => {
    const doc = row(50);
    show({ doc });
    expect(drawnBy(() => show({ doc, selection: selectNode("n3") })).items).toEqual(["n3"]);
  });
});

describe("what the 2D stage draws at all", () => {
  const size = { width: 800, height: 600 };
  let restore = noop;

  beforeEach(() => {
    // The stage measures itself (`useStageSize`): here, a fixed 800 by 600.
    const proto = window.HTMLElement.prototype;
    const width = Object.getOwnPropertyDescriptor(proto, "clientWidth");
    const height = Object.getOwnPropertyDescriptor(proto, "clientHeight");
    Object.defineProperty(proto, "clientWidth", { configurable: true, get: () => size.width });
    Object.defineProperty(proto, "clientHeight", { configurable: true, get: () => size.height });
    class Measured {
      readonly told: () => void;
      constructor(told: () => void) {
        this.told = told;
      }
      observe() {
        this.told();
      }
      disconnect() {}
    }
    const was = globalThis.ResizeObserver;
    Object.assign(globalThis, { ResizeObserver: Measured });
    restore = () => {
      if (width !== undefined) Object.defineProperty(proto, "clientWidth", width);
      if (height !== undefined) Object.defineProperty(proto, "clientHeight", height);
      Object.assign(globalThis, { ResizeObserver: was });
    };
  });

  afterEach(() => restore());

  it("draws the items near the view, not those far off", () => {
    const doc = row(200);
    show({ doc });
    show({ doc });
    const shown = cardsShown();
    expect(shown).toContain("n0");
    expect(shown).toContain("n3");
    expect(shown).not.toContain("n100");
    expect(shown.length).toBeLessThan(20);
  });

  it("draws the selection wherever it is", () => {
    const doc = row(200);
    show({ doc, selection: selectNode("n150") });
    show({ doc, selection: selectNode("n150") });
    expect(cardsShown()).toContain("n150");
  });

  // At zoom 1 on 800 by 600 a cell is 400 by 300, and these pans stay inside one.
  it("a pan inside the window's cells draws nothing again, not even the item layer", () => {
    const doc = row(200);
    show({ doc, pan: { x: -200, y: -150 } });
    show({ doc, pan: { x: -200, y: -150 } });
    const before = cardsShown();
    const moved = drawnBy(() => show({ doc, pan: { x: -300, y: -200 } }));
    expect(moved).toEqual({ items: [], edges: [] });
    expect(drawn.walks).toBe(0);
    expect(cardsShown()).toEqual(before);
  });

  it("a pan across a cell draws only what it brings in", () => {
    const doc = row(200);
    show({ doc, pan: { x: -200, y: -150 } });
    show({ doc, pan: { x: -200, y: -150 } });
    const before = new Set(cardsShown());
    const edgesBefore = new Set(edgesShown());
    const moved = drawnBy(() => show({ doc, pan: { x: -600, y: -150 } }));
    const entered = cardsShown().filter((id) => !before.has(id));
    expect(entered.length).toBeGreaterThan(0);
    // Each drawn once, and only those.
    expect(moved.items).toHaveLength(entered.length);
    expect(new Set(moved.items)).toEqual(new Set(entered));
    const edgesEntered = edgesShown().filter((id) => !edgesBefore.has(id));
    expect(moved.edges).toHaveLength(edgesEntered.length);
    expect(new Set(moved.edges)).toEqual(new Set(edgesEntered));
  });

  it("draws an edge whose label reaches into the window, though its line is out of it", () => {
    // The window at this pan runs to x 1600; the cards and the line between them stand past it.
    const nodes = [smallCard("a", 1700, 0), smallCard("b", 1700, 600)];
    const edge = (label?: string): CanvasEdge => ({
      ...joined("a", "b"),
      ...(label === undefined ? {} : { label }),
    });
    const pan = { x: -200, y: -150 };
    show({ doc: { nodes, edges: [edge()] }, pan });
    show({ doc: { nodes, edges: [edge()] }, pan });
    expect(cardsShown()).toEqual([]);
    expect(edgesShown()).toEqual([]);
    show({ doc: { nodes, edges: [edge("x".repeat(60))] }, pan });
    expect(edgesShown()).toEqual(["ab"]);
  });

  it("draws what a pan brings near", () => {
    const doc = row(200);
    show({ doc });
    show({ doc, pan: { x: -150 * 200, y: 0 } });
    const shown = cardsShown();
    expect(shown).toContain("n150");
    expect(shown).not.toContain("n0");
  });
});

describe("what the layers over the stage draw again", () => {
  const size = { width: 800, height: 600 };
  const rig = new CanvasCameraRig(viewOfPan({ x: 0, y: 0 }, 1, size), TIMING_FALLBACK, true);
  const world = canvasWorld([]);
  const stage = createRef<HTMLElement>();
  const comments: CanvasComments = {
    threads: [],
    open: null,
    start: noop,
    show: noop,
    close: noop,
    post: async () => null,
    resolve: async () => null,
    pointed: null,
    point: noop,
    filter: "open",
    setFilter: noop,
    listed: false,
    setListed: noop,
  };
  const linked: CanvasDoc = {
    nodes: [{ ...smallCard("a", 0, 0), link: { url: "https://kb.test/" } }],
    edges: [],
  };

  /** Draw both layers as a page does: its camera props made anew, its handlers lasting. */
  function overlay(doc: CanvasDoc, pan: { x: number; y: number }, step: number) {
    const camera = { rig, in3d: false, pan, zoom: 1, ...size };
    act(() =>
      root.render(
        createElement(
          "div",
          { "data-step": step },
          createElement(CanvasLinkMarks, { ...camera, doc, world, onFollow: noop }),
          createElement(CanvasCommentLayer, {
            ...camera,
            doc,
            world,
            tool: "select",
            stage,
            comments,
          }),
        ),
      ),
    );
  }

  it("a page drawing again draws neither; a camera move or a new document draws both", () => {
    const pan = { x: 0, y: 0 };
    overlay(linked, pan, 0);
    drawn.marks = 0;
    drawn.pins = 0;
    overlay(linked, pan, 1);
    expect({ marks: drawn.marks, pins: drawn.pins }).toEqual({ marks: 0, pins: 0 });
    overlay(linked, { x: 30, y: 0 }, 2);
    expect({ marks: drawn.marks, pins: drawn.pins }).toEqual({ marks: 1, pins: 1 });
    const moved = { ...smallCard("a", 50, 0), link: { url: "https://kb.test/" } };
    overlay({ nodes: [moved], edges: [] }, { x: 30, y: 0 }, 3);
    expect({ marks: drawn.marks, pins: drawn.pins }).toEqual({ marks: 2, pins: 2 });
  });

  it("a resize keeps a link mark on its item: the view and its stage are one reading", () => {
    const at = () => {
      const mark = container.querySelector<HTMLElement>("[data-link-mark]");
      return { left: mark?.style.left, top: mark?.style.top };
    };
    const camera = { rig, in3d: false, pan: { x: 40, y: 40 }, zoom: 1 };
    const draw = (width: number) =>
      act(() =>
        root.render(
          createElement(CanvasLinkMarks, {
            ...camera,
            width,
            height: 600,
            doc: linked,
            world,
            onFollow: noop,
          }),
        ),
      );
    draw(800);
    const before = at();
    draw(1200);
    expect(at()).toEqual(before);
  });
});
