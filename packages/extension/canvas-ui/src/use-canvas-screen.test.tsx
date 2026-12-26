/**
 * The canvas's part of the screen: the camera of the projection showing, in
 * the document's pose shape, and the items that camera shows — the 2D view's
 * in 2D, the 3D view's in 3D, each as it came to rest.
 */
import { act, createElement, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Window } from "happy-dom";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { CanvasDoc } from "@kb/canvas";
import { SCREEN_APPLIED, type CanvasViewTarget, type ScreenAck } from "@kb/contracts";
import { viewOfPan, type CanvasView, type CanvasViewportControls } from "./canvas-camera";
import { EMPTY_SELECTION } from "./canvas-selection";
import { useCanvasScreen } from "./use-canvas-screen";
import { syncUiPlugins } from "@kb/ui-sdk";
import { testBrowserHost, testHostPlugin } from "@kb/ui-test-kit";

// The canvas reports its pane through the page's host: here, a test host,
// which holds the report and its carry-out as the shell's screen does.
const host = testBrowserHost();
beforeAll(() => syncUiPlugins([testHostPlugin(host)]));
afterAll(() => syncUiPlugins([]));

const doc: CanvasDoc = {
  nodes: [
    { id: "near", type: "text", text: "", x: 0, y: 0, width: 100, height: 50 },
    { id: "far", type: "text", text: "", x: 5000, y: 0, width: 100, height: 50 },
    { id: "frame", type: "group", x: 0, y: 200, width: 300, height: 200, rotation: { x: 90 } },
  ],
  edges: [],
};

const SIZE = { width: 800, height: 600 };
/** A panel over the stage's left half, which a look keeps clear of and a picture has none of. */
const COVERED = { ...SIZE, covered: () => [{ left: 0, top: 0, right: 400, bottom: 600 }] };
/** Where each camera target was shown: the views the viewport was pointed at. */
let shownViews: CanvasView[] = [];
/** The views pictures were drawn from. */
let drawnViews: CanvasView[] = [];
const viewport: CanvasViewportControls = {
  zoomBy: () => {},
  panBy: () => {},
  zoomAt: () => {},
  settle: () => {},
  zoomTo: () => {},
  frame: () => {},
  faceOn: () => {},
  look: () => {},
  toggleLens: () => {},
  show: (view) => shownViews.push(view),
};

let root: Root;
let container: HTMLElement;

beforeAll(() => {
  const win = new Window({ url: "https://kb.test/" });
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    HTMLElement: win.HTMLElement,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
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

function report(shown: "2d" | "3d", settled3d: CanvasView | null) {
  function Host() {
    const stage = useRef<HTMLElement>(null);
    useCanvasScreen({
      canvasId: "c",
      doc,
      pan: { x: 10, y: 20 },
      zoom: 1,
      shown,
      settled3d,
      stage,
      selection: EMPTY_SELECTION,
      setSelection: () => {},
      camera: () => ({ view: viewOfPan({ x: 10, y: 20 }, 1, SIZE), size: COVERED }),
      viewport,
      capture: (view) => {
        drawnViews.push(view);
        return Promise.resolve(SCREEN_APPLIED);
      },
    });
    return null;
  }
  act(() => root.render(createElement(Host)));
  return host.reports()[0]?.report.canvas;
}

describe("the canvas screen report", () => {
  it("in 2D is the top view, orthographic", () => {
    const canvas = report("2d", null);
    expect(canvas?.projection).toBe("2d");
    expect(canvas?.pose).toMatchObject({ yaw: 0, pitch: 0, fov: 0, zoom: 1, z: 0 });
  });

  it("in 3D is the 3D camera as it came to rest, and what it shows", () => {
    const view = { x: 50, y: 25, z: 0, zoom: 1, yaw: -0.4, pitch: 0.85, fov: 34 };
    const canvas = report("3d", view);
    expect(canvas?.projection).toBe("3d");
    expect(canvas?.pose).toEqual(view);
  });
});

describe("a camera target", () => {
  function look(target: CanvasViewTarget): ScreenAck {
    report("2d", null);
    const view = host.reports()[0];
    const answer = view?.carryOut({ kind: "look", target });
    if (answer === undefined || answer instanceof Promise) throw new Error("no answer now");
    return answer;
  }

  beforeEach(() => {
    shownViews = [];
  });

  it("frames the items it names, through the showing camera", () => {
    expect(look({ items: ["far"] })).toEqual({ outcome: "applied" });
    // Off the panel: the item's middle, x 5050, stands 66 right of the stage's.
    expect(shownViews[0]).toMatchObject({ x: 5050 - 66, y: 25, yaw: 0, pitch: 0 });
  });

  it("looks at a frame alone face-on, as go to frame does: a wall from in front", () => {
    expect(look({ items: ["frame"] })).toEqual({ outcome: "applied" });
    expect(shownViews[0]?.pitch).toBeCloseTo(Math.PI / 2, 6);
  });

  it("looks from a preset, and refuses an item the canvas does not hold", () => {
    expect(look({ preset: "front" })).toEqual({ outcome: "applied" });
    expect(shownViews[0]?.pitch).toBeCloseTo(Math.PI / 2, 6);
    expect(look({ items: ["ghost"] })).toEqual({
      outcome: "rejected",
      reason: "no item ghost on this canvas",
    });
  });

  it("a capture draws from the target, or the camera as it is, and moves no camera", async () => {
    drawnViews = [];
    report("2d", null);
    const view = host.reports()[0];
    expect(await view?.carryOut({ kind: "capture", view: { items: ["far"] } })).toEqual({
      outcome: "applied",
    });
    expect(await view?.carryOut({ kind: "capture" })).toEqual({ outcome: "applied" });
    expect(drawnViews[0]).toMatchObject({ x: 5050, y: 25 });
    expect(drawnViews[1]).toMatchObject({ yaw: 0, pitch: 0, fov: 0 });
    expect(shownViews).toEqual([]);
  });
});
