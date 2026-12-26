import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Window } from "happy-dom";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { CANVAS_IDS, stringifyCanvasDoc, type CanvasDoc, type CanvasNode } from "@kb/canvas";
import { syncUiPlugins, useNodes, type OutlineNode } from "@kb/ui-sdk";
import { testHostPlugin } from "@kb/ui-test-kit";
import { readCanvasDoc } from "./canvas-api";
import { canvasHost } from "./test-support/canvas-host";
import { useCanvasDoc } from "./use-canvas-doc";

const { host, written } = canvasHost();
beforeAll(() => syncUiPlugins([testHostPlugin(host)]));
afterAll(() => syncUiPlugins([]));

const card = (id: string, x = 0): CanvasNode => ({
  id,
  type: "text",
  text: id,
  x,
  y: 0,
  width: 100,
  height: 60,
});
const doc = (...nodes: CanvasNode[]): CanvasDoc => ({ nodes, edges: [] });
const empty = doc();
const first = doc(card("a"));
const last = doc(card("a", 40));

/** Past the pause a run of edits is written in. */
const pause = () => act(async () => new Promise((done) => setTimeout(done, 350)));

const holding = (stored: CanvasDoc): OutlineNode => ({
  id: "canvas",
  text: "Canvas",
  parentId: null,
  children: [],
  collapsed: false,
  props: { [CANVAS_IDS.canvasField]: [{ t: "str", v: stringifyCanvasDoc(stored) }] },
  tags: [],
  createdAt: "",
  updatedAt: "",
});

describe("a canvas's document, as it is edited", () => {
  let container: HTMLDivElement;
  let root: Root;
  let canvas: ReturnType<typeof useCanvasDoc>;
  let gesture = false;

  beforeAll(() => {
    const dom = new Window({ url: "https://kb.test/" });
    const g = globalThis as Record<string, unknown>;
    g.window = dom;
    g.document = dom.document;
    g.HTMLElement = dom.HTMLElement;
    g.Node = dom.Node;
    g.IS_REACT_ACT_ENVIRONMENT = true;
  });

  const isInteracting = () => gesture;
  function Harness() {
    canvas = useCanvasDoc({
      canvasId: "canvas",
      canvasNode: useNodes().get("canvas"),
      isInteracting,
    });
    return null;
  }
  const draw = () => act(async () => root.render(<Harness />));
  /** Someone else writes the canvas: another tab, an agent, or the server's answer to a refused edit. */
  const elsewhere = (stored: CanvasDoc) => act(async () => host.setNodes([holding(stored)]));
  const stored = () => readCanvasDoc(host.node("canvas"));

  beforeEach(async () => {
    gesture = false;
    written.length = 0;
    host.setNodes([holding(empty)]);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await draw();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  test("an edit is in the page's graph at once, and a run of them is written once a pause", async () => {
    await act(async () => canvas.editDoc(first));
    expect(stored()).toEqual(first);
    await act(async () => {
      for (let x = 1; x <= 40; x++) canvas.editDoc(doc(card("a", x)));
    });
    expect(written).toEqual([first]);
    expect(canvas.doc).toEqual(last);
    await pause();
    expect(written).toEqual([first, last]);
    expect(stored()).toEqual(last);
    // Each edit of the run is its own step to undo.
    await act(async () => canvas.undo());
    expect(canvas.doc).toEqual(doc(card("a", 39)));
  });

  test("what a run still had to write is written when the canvas closes", async () => {
    await act(async () => canvas.editDoc(first));
    await act(async () => canvas.editDoc(last));
    await act(async () => root.render(null));
    expect(written).toEqual([first, last]);
    await pause();
    expect(written).toHaveLength(2);
  });

  test("what goes in the same write as another node's goes now", async () => {
    await act(async () => canvas.editDoc(first));
    await act(async () => canvas.editDoc(last, { nodeId: "n", set: [] }));
    expect(written).toEqual([first, last]);
    await pause();
    expect(written).toHaveLength(2);
  });

  test("a preview is not written, and an edit it ends in is one step from before it", async () => {
    await act(async () => canvas.editDoc(first));
    await act(async () => canvas.previewDoc(last));
    expect(stored()).toEqual(first);
    act(() => canvas.cancelPreview());
    expect(canvas.doc).toEqual(first);

    await act(async () => canvas.previewDoc(last));
    await act(async () => canvas.editDoc(last));
    await pause();
    expect(stored()).toEqual(last);
    await act(async () => canvas.undo());
    expect(canvas.doc).toEqual(first);
    await act(async () => canvas.redo());
    expect(canvas.doc).toEqual(last);
  });

  test("an edit made elsewhere is shown, and undo leaves it as it takes back one's own", async () => {
    await act(async () => canvas.editDoc(first));
    await act(async () => canvas.undo());
    expect(canvas.doc).toEqual(empty);
    await act(async () => canvas.redo());
    expect(canvas.doc).toEqual(first);
    await pause();

    await elsewhere(doc(card("a"), card("theirs")));
    expect(canvas.doc).toEqual(doc(card("a"), card("theirs")));
    await act(async () => canvas.undo());
    expect(canvas.doc).toEqual(doc(card("theirs")));
    await act(async () => canvas.undo());
    expect(stored()).toEqual(doc(card("theirs")));
  });

  test("a canvas the page stops showing for a while is not one that was emptied", async () => {
    await elsewhere(first);
    await act(async () => host.setNodes([]));
    expect(canvas.doc).toEqual(first);
    await elsewhere(first);
    expect(canvas.doc).toEqual(first);
    expect(written).toEqual([]);
  });

  test("an edit that was refused goes, and undo and redo make it again on what is there", async () => {
    await act(async () => canvas.editDoc(first));
    // The page went back to the server's document.
    await elsewhere(doc(card("theirs")));
    expect(canvas.doc).toEqual(doc(card("theirs")));
    await act(async () => canvas.undo());
    await act(async () => canvas.redo());
    await pause();
    expect(stored()).toEqual(doc(card("theirs"), card("a")));
  });

  test("an edit made elsewhere during a gesture waits, and is kept under what the gesture did", async () => {
    await act(async () => canvas.editDoc(first));
    gesture = true;
    await act(async () => canvas.previewDoc(last));
    await elsewhere(doc(card("a"), card("theirs")));
    expect(canvas.doc).toEqual(last);
    gesture = false;
    await act(async () => canvas.editDoc(last));
    await pause();
    expect(stored()).toEqual(doc(card("a", 40), card("theirs")));
    expect(canvas.doc).toEqual(stored());
  });

  test("an edit made elsewhere while a run is being written is kept under it", async () => {
    await act(async () => canvas.editDoc(first));
    await act(async () => canvas.editDoc(last));
    await elsewhere(doc(card("a"), card("theirs")));
    expect(canvas.doc).toEqual(last);
    await pause();
    expect(canvas.doc).toEqual(doc(card("a", 40), card("theirs")));
    expect(stored()).toEqual(canvas.doc);
  });

  test("a gesture that ends in nothing takes in what came meanwhile", async () => {
    gesture = true;
    await act(async () => canvas.previewDoc(last));
    await elsewhere(first);
    gesture = false;
    await act(async () => canvas.cancelPreview());
    expect(canvas.doc).toEqual(first);
    expect(written).toEqual([]);
  });
});
