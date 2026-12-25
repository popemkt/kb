import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Window } from "happy-dom";
import { Group, PerspectiveCamera, WebGPUCoordinateSystem } from "three/webgpu";
import { EmphasisFade } from "./graph-fade";
import type { LensNode } from "./graph-lens";
import { topologyOf } from "./force3d-emphasis";
import { LabelLayer, focusDisc } from "./force3d-labels";
import { contributedTheme } from "./contributed-themes";

/** A camera as the WebGPU renderer uses it: WebGPU's coordinate system. */
function webgpuCamera(): PerspectiveCamera {
  const camera = new PerspectiveCamera(50, 1.5, 10, 1000);
  camera.coordinateSystem = WebGPUCoordinateSystem;
  camera.updateProjectionMatrix();
  camera.position.set(0, 0, 100);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  return camera;
}

const SIZE = { width: 900, height: 600 };

describe("the focus disc labels keep clear of", () => {
  const camera = webgpuCamera();

  it("covers a focused node in view, sized by its depth", () => {
    const disc = focusDisc({ x: 0, y: 0, z: 0 }, 10, camera, SIZE);
    const focal = 300 / Math.tan((50 * Math.PI) / 360);
    const r = (10 * focal) / 100;
    expect(disc?.x).toBeCloseTo(450 - r);
    expect(disc?.width).toBeCloseTo(2 * r);
  });

  it("is not reserved for a node between the eye and the near plane, or behind the eye", () => {
    expect(focusDisc({ x: 0, y: 0, z: 95 }, 10, camera, SIZE)).toBeNull();
    expect(focusDisc({ x: 0, y: 0, z: 130 }, 10, camera, SIZE)).toBeNull();
  });

  it("is a new box per node, so two nodes in focus keep two discs", () => {
    const a = focusDisc({ x: -20, y: 0, z: 0 }, 5, camera, SIZE);
    const b = focusDisc({ x: 20, y: 0, z: 0 }, 5, camera, SIZE);
    expect(a).not.toBe(b);
    expect(a?.x).not.toBe(b?.x);
  });
});

/** One node's label, in `group`. */
const labelled = (group: Group, onFaceLoaded: () => void = () => {}) => {
  const nodes: LensNode[] = [
    { id: "n", label: "a node", color: "#888", size: 3, clusterKey: "r", tags: [], degree: 1 },
  ];
  const palette = { ground: "#000", edge: "#000", hue: "#888", ink: "#fff", accent: "#f80" };
  const style = contributedTheme("matte").labels;
  return new LabelLayer(group, topologyOf(nodes, []), palette, style, onFaceLoaded);
};

describe("a 3D label and its node's arrival", () => {
  const g = globalThis as Record<string, unknown>;
  const saved = new Map<string, unknown>();
  beforeAll(() => {
    const dom = new Window();
    const canvasProto = dom.HTMLCanvasElement.prototype as unknown as {
      getContext: (kind: string) => unknown;
    };
    canvasProto.getContext = () =>
      new Proxy(
        { measureText: (text: string) => ({ width: text.length * 6 }) },
        {
          get: (target, key) => (key === "measureText" ? target.measureText : () => {}),
          set: () => true,
        },
      );
    const globals = {
      window: dom,
      document: dom.document,
      getComputedStyle: dom.getComputedStyle.bind(dom),
    };
    for (const [key, value] of Object.entries(globals)) {
      saved.set(key, g[key]);
      g[key] = value;
    }
  });
  afterAll(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete g[key];
      else g[key] = value;
    }
  });

  it("is painted again once the face it was painted in has loaded", async () => {
    const { promise: ready, resolve: loaded } = Promise.withResolvers<void>();
    const fonts = { status: "loading", ready };
    Object.defineProperty(document, "fonts", { configurable: true, value: fonts });
    const group = new Group();
    let asked = 0;
    const layer = labelled(group, () => {
      asked += 1;
    });
    layer.want(new Set([0]), null);
    const first = group.children[0];
    fonts.status = "loaded";
    loaded();
    await fonts.ready;
    expect(asked).toBe(1);
    expect(group.children).toEqual([]);
    layer.want(new Set([0]), null);
    expect(group.children[0]).not.toBe(first);
    layer.dispose();
    Reflect.deleteProperty(document, "fonts");
  });

  it("shows only once its node has arrived, as in 2D (graph-arrival)", () => {
    const layer = labelled(new Group());
    const camera = webgpuCamera();
    layer.resize(camera, SIZE.height);
    layer.want(new Set([0]), null);
    const fades = {
      dim: new EmphasisFade(1, 0.2),
      glow: new EmphasisFade(1, 0.2, 0),
      lift: new EmphasisFade(1, 0.2, 0),
      focus: new EmphasisFade(1, 0.2, 0),
    };
    const shown = (arrival: number) => {
      const nodes = {
        positions: new Float32Array([0, 0, 0]),
        arrival: new Float32Array([arrival]),
        radius: () => 4,
      };
      layer.frame(nodes, camera, SIZE, fades);
      return layer.visibleCount();
    };
    expect(shown(0.3)).toBe(0);
    expect(shown(1)).toBe(1);
    layer.dispose();
  });
});
