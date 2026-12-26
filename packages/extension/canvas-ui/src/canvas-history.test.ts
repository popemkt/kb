import { describe, expect, test } from "vitest";
import type { CanvasDoc, CanvasTextNode } from "@kb/canvas";
import { UNDO_DEPTH } from "@kb/ui-sdk";
import { canRedo, canUndo, initHistory, pushHistory, redo, undo } from "./canvas-history.ts";

const d0: CanvasDoc = { nodes: [], edges: [] };
const d1: CanvasDoc = {
  nodes: [{ id: "a", type: "text", text: "", x: 0, y: 0, width: 100, height: 60 }],
  edges: [],
};
const d2: CanvasDoc = {
  nodes: [
    { id: "a", type: "text", text: "", x: 0, y: 0, width: 100, height: 60 },
    { id: "b", type: "text", text: "", x: 100, y: 0, width: 100, height: 60 },
  ],
  edges: [],
};

describe("canvas history", () => {
  test("initial state has no undo/redo", () => {
    const h = initHistory(d0);
    expect(canUndo(h)).toBe(false);
    expect(canRedo(h)).toBe(false);
    expect(h.present).toBe(d0);
  });

  test("push adds to past and clears future", () => {
    let h = initHistory(d0);
    h = pushHistory(h, d1);
    expect(h.present).toBe(d1);
    expect(h.past).toEqual([{ from: d0, to: d1 }]);
    expect(canUndo(h)).toBe(true);
    expect(canRedo(h)).toBe(false);
  });

  test("push same ref is a no-op", () => {
    const h = initHistory(d0);
    const h2 = pushHistory(h, d0);
    expect(h2).toBe(h);
  });

  test("undo restores previous state", () => {
    let h = initHistory(d0);
    h = pushHistory(h, d1);
    h = undo(h);
    expect(h.present).toBe(d0);
    expect(canRedo(h)).toBe(true);
  });

  test("redo after undo restores", () => {
    let h = initHistory(d0);
    h = pushHistory(h, d1);
    h = undo(h);
    h = redo(h);
    expect(h.present).toBe(d1);
  });

  test("push after undo clears redo stack", () => {
    let h = initHistory(d0);
    h = pushHistory(h, d1);
    h = undo(h);
    h = pushHistory(h, d2);
    expect(h.present).toBe(d2);
    expect(canRedo(h)).toBe(false);
  });

  test("undo at beginning is a no-op", () => {
    const h = initHistory(d0);
    const h2 = undo(h);
    expect(h2).toBe(h);
  });

  test("redo at end is a no-op", () => {
    let h = initHistory(d0);
    h = pushHistory(h, d1);
    const h2 = redo(h);
    expect(h2).toBe(h);
  });

  test("multiple undo/redo roundtrip", () => {
    let h = initHistory(d0);
    h = pushHistory(h, d1);
    h = pushHistory(h, d2);
    h = undo(h);
    expect(h.present).toBe(d1);
    h = undo(h);
    expect(h.present).toBe(d0);
    h = redo(h);
    expect(h.present).toBe(d1);
    h = redo(h);
    expect(h.present).toBe(d2);
  });
});

describe("how far back undo reaches", () => {
  test("the ring holds UNDO_DEPTH steps, the oldest dropped as a new one comes", () => {
    const docs = Array.from(
      { length: UNDO_DEPTH + 5 },
      (_, i): CanvasDoc => ({
        nodes: [{ id: `n${String(i)}`, type: "text", text: "", x: 0, y: 0, width: 1, height: 1 }],
        edges: [],
      }),
    );
    const h = docs.slice(1).reduce(pushHistory, initHistory(docs[0] ?? d0));
    expect(h.past).toHaveLength(UNDO_DEPTH);
    expect(h.past[0]?.from).toBe(docs[4]);
  });
});

const item = (id: string, text = "", x = 0): CanvasTextNode => ({
  id,
  type: "text",
  text,
  x,
  y: 0,
  width: 100,
  height: 60,
});
const doc = (...nodes: CanvasDoc["nodes"]): CanvasDoc => ({ nodes, edges: [] });

describe("a step over a document someone else edited since", () => {
  /** Two edits made here: the words of `a`, then its place. */
  const written = pushHistory(initHistory(d1), doc(item("a", "mine")));
  const moved = pushHistory(written, doc(item("a", "mine", 40)));

  test("takes back its own edit and no more, each way", () => {
    const theirs = { ...moved, present: doc(item("a", "mine", 40), item("agent", "theirs")) };
    const back = undo(theirs);
    expect(back.present).toEqual(doc(item("a", "mine"), item("agent", "theirs")));
    expect(undo(back).present).toEqual(doc(item("a"), item("agent", "theirs")));
    expect(redo(redo(undo(back))).present).toEqual(theirs.present);
  });

  test("leaves what they wrote of the words it takes back", () => {
    const theirs = { ...written, present: doc(item("a", "mine, and theirs")) };
    expect(undo(theirs).present).toEqual(doc(item("a", ", and theirs")));
  });
});
