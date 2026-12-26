/**
 * When the 3D canvas repaints a card's face: only when what the face shows
 * changes, and after a resize once sizes hold still (the face is stretched
 * meanwhile). A paint is a 2D context asked of a face canvas.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { Window } from "happy-dom";
import type { CanvasDoc, CanvasNode, CanvasPathNode } from "@kb/canvas";
import { fakeCanvasContexts, paintedOps } from "@kb/ui-test-kit";
import type { CardLook } from "./canvas-card-face";
import { ItemLayer } from "./canvas-scene-items";
import { FakeImage } from "./test-support/fake-image";

const look: CardLook = {
  face: "rgb(255, 255, 255)",
  ink: "rgb(20, 20, 20)",
  muted: "rgb(80, 80, 80)",
  faint: "rgb(105, 105, 105)",
  primary: "rgb(190, 120, 20)",
  danger: "rgb(200, 30, 30)",
  axes: { x: "rgb(220, 40, 40)", y: "rgb(20, 160, 70)", z: "rgb(10, 140, 180)" },
  palette: {},
  faces: { sans: "sans-serif", serif: "serif", mono: "monospace" },
  body: 14.5,
  steps: { "--type-label": 11, "--type-ui": 13, "--type-heading": 18, "--type-title": 20 },
  radius: 18,
  shapeRadius: 8,
};

const a: CanvasNode = { id: "a", type: "text", text: "one", x: 0, y: 0, width: 200, height: 80 };
const b: CanvasNode = { id: "b", type: "text", text: "two", x: 300, y: 0, width: 200, height: 80 };
const content = (nodes: CanvasNode[]) => ({
  doc: { nodes, edges: [] } satisfies CanvasDoc,
  nodes: new Map(),
  selection: { nodeIds: new Set<string>(), edgeIds: new Set<string>() },
});

/** How a line drawn by hand, and one through its points, lie on the canvas. */
const line = (id: string, more: Partial<CanvasPathNode> = {}): CanvasNode => ({
  id,
  type: "path",
  points: [
    { x: 0, y: 0 },
    { x: 1, y: 1 },
  ],
  x: 0,
  y: 200,
  width: 200,
  height: 80,
  ...more,
});

/** What of each item is drawn, by its id: the box round it, its shadow on the floor, its stem. */
function drawnOf(layer: ItemLayer): Record<string, readonly string[]> {
  return Object.fromEntries(
    layer.order.map((id, i) => {
      const [group, shadow, stem] = layer.root.children[i]?.children ?? [];
      const edges = group?.children[2];
      const parts = { edges, shadow, stem };
      return [
        id,
        Object.entries(parts).flatMap(([part, object]) => (object?.visible === true ? [part] : [])),
      ];
    }),
  );
}

describe("card faces", () => {
  const g = globalThis as Record<string, unknown>;
  const saved = new Map<string, unknown>();
  let contexts: { mock: { calls: unknown[] }; mockClear: () => void } | null = null;
  const paints = () => contexts?.mock.calls.length ?? 0;
  const resetPaints = () => contexts?.mockClear();

  beforeAll(() => {
    const dom = new Window();
    const globals = {
      window: dom,
      document: dom.document,
      getComputedStyle: dom.getComputedStyle.bind(dom),
      Image: FakeImage,
    };
    for (const [key, value] of Object.entries(globals)) {
      saved.set(key, g[key]);
      g[key] = value;
    }
    fakeCanvasContexts(dom.HTMLCanvasElement.prototype);
    contexts = vi.spyOn(dom.HTMLCanvasElement.prototype, "getContext");
  });

  afterAll(() => {
    for (const [key, value] of saved) g[key] = value;
  });

  afterEach(() => vi.useRealTimers());

  test("a face is painted once, and again only when what it shows changes", () => {
    const layer = new ItemLayer(look, false, () => {});
    resetPaints();
    layer.sync(content([a, b]));
    expect(paints()).toBe(2);
    layer.sync(content([{ ...a, x: 40 }, b]));
    expect(paints()).toBe(2);
    layer.sync(content([{ ...a, x: 40, text: "changed" }, b]));
    expect(paints()).toBe(3);
    layer.dispose();
  });

  test("an image says its picture is missing as soon as that is known, with nothing else changed", () => {
    const wake = vi.fn();
    const layer = new ItemLayer(look, false, wake);
    const picture = { type: "file", x: 0, y: 0, width: 200, height: 80 } as const;
    layer.sync(
      content([
        { ...picture, id: "gone", file: "assets/gone.png" },
        { ...picture, id: "there", file: "assets/there.png" },
      ]),
    );
    const wordsOf = (id: string) => {
      const canvas = layer.faceOf(id)?.canvas;
      return (canvas === undefined ? [] : paintedOps(canvas)).flatMap((op) =>
        op.op === "text" ? [op.text] : [],
      );
    };
    expect(wordsOf("gone")).toEqual([]);
    const loads = new Map(FakeImage.made.map((image) => [image.src.split("/").pop(), image]));
    loads.get("gone.png")?.settle("error");
    loads.get("there.png")?.settle("load");
    expect(wake).toHaveBeenCalledTimes(2);
    expect(wordsOf("gone")).toEqual(["missing image"]);
    expect(wordsOf("there")).toEqual([]);
    layer.dispose();
  });

  test("a line wears no box and casts nothing, at rest, selected or raised", () => {
    const layer = new ItemLayer(look, false, () => {});
    const nodes = [
      a,
      line("arrow", { toHead: "arrow" }),
      line("stroke", { freehand: true }),
      line("raised", { z: 80 }),
    ];
    const drawn = () => {
      layer.sync({ ...content(nodes), selection });
      return drawnOf(layer);
    };
    let selection = content(nodes).selection;
    expect(drawn()).toEqual({ a: ["edges"], arrow: [], stroke: [], raised: [] });
    selection = { ...selection, nodeIds: new Set(nodes.map((n) => n.id)) };
    // A raised one still drops its stem to the floor.
    expect(drawn()).toEqual({ a: ["edges"], arrow: [], stroke: [], raised: ["stem"] });
    layer.dispose();
  });

  test("an item on the floor casts nothing however many lie before it; a raised one and a solid do", () => {
    const layer = new ItemLayer(look, false, () => {});
    const flat = Array.from({ length: 20 }, (_, i): CanvasNode => ({ ...a, id: `flat${i}` }));
    const nodes: CanvasNode[] = [
      ...flat,
      { ...a, id: "raised", z: 40 },
      { ...a, id: "solid", depth: 30 },
    ];
    layer.sync({
      ...content(nodes),
      selection: { nodeIds: new Set(["flat19"]), edgeIds: new Set() },
    });
    const drawn = drawnOf(layer);
    for (const { id } of flat) expect(drawn[id], id).toEqual(["edges"]);
    expect(drawn.raised).toEqual(["edges", "shadow"]);
    expect(drawn.solid).toEqual(["edges", "shadow"]);
    layer.dispose();
  });

  test("a resize stretches the face, then repaints it once sizes hold still", () => {
    vi.useFakeTimers();
    const wake = vi.fn();
    const layer = new ItemLayer(look, false, wake);
    layer.sync(content([a, b]));
    resetPaints();
    for (const width of [220, 240, 260]) layer.sync(content([{ ...a, width }, b]));
    expect(paints()).toBe(0);
    vi.advanceTimersByTime(200);
    expect(paints()).toBe(1);
    expect(wake).toHaveBeenCalledTimes(1);
    layer.dispose();
  });
});
