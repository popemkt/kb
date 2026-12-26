/**
 * What is dimmed covers nothing that is present: every layer of the 3D graph
 * is drawn at a depth that follows how present each node is
 * (`standingDepth`), so a dimmed node stands behind the one pointed at from
 * wherever in the graph it is, and dimmed nodes still cover one another in
 * their own order.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Window } from "happy-dom";
import { cameraFar, cameraNear, positionView } from "three/tsl";
import {
  BufferAttribute,
  type LineSegments,
  type Mesh,
  type Node,
  type NodeMaterial,
  PerspectiveCamera,
  Vector3,
} from "three/webgpu";
import { NUMBER_OPS } from "@kb/scene";
import { colorUniform } from "@kb/scene-gpu";
import type { LensNode } from "./graph-lens";
import type { LensEdge } from "@kb/graph";
import { EmphasisFade } from "./graph-fade";
import { type Force3dFades, setEmphasisTargets, topologyOf } from "./force3d-emphasis";
import { standingDepth } from "./force3d-light";
import { linkLayer } from "./force3d-links";
import { bulletLayer } from "./force3d-bullets";
import { solidLayer } from "./force3d-nodes";
import { contributedTheme } from "./contributed-themes";

/** How present a node dimmed for a hover is, as the light and the depth read it: 0.2 squared. */
const DIMMED = 0.04;

const CAMERA = new PerspectiveCamera(50, 1.5, 1, 40_000);

/** The depth of a point `distance` ahead of the graph's camera, 0–1. */
function depthAt(distance: number): number {
  const { z } = new Vector3(0, 0, -distance).project(CAMERA);
  return z * 0.5 + 0.5;
}

describe("the depth a 3D node stands at", () => {
  it("is its own while it is present", () => {
    expect(standingDepth(NUMBER_OPS, depthAt(300), 1)).toBeCloseTo(depthAt(300), 12);
  });

  it("is behind every present node once it is dimmed, wherever in the graph each is", () => {
    const front = standingDepth(NUMBER_OPS, depthAt(150), DIMMED);
    const back = standingDepth(NUMBER_OPS, depthAt(3000), 1);
    expect(front).toBeGreaterThan(back);
    expect(front).toBeLessThan(1);
  });

  it("keeps the nearer of two dimmed nodes the nearer", () => {
    expect(standingDepth(NUMBER_OPS, depthAt(150), DIMMED)).toBeLessThan(
      standingDepth(NUMBER_OPS, depthAt(160), DIMMED),
    );
  });
});

/** What a layer's `depthNode` may be made of: the arithmetic below over numbers, the camera, and what a vertex holds. */
interface DepthTerm extends Node {
  readonly op?: string;
  readonly method?: string;
  readonly aNode?: Node;
  readonly bNode?: Node | null;
  readonly components?: string;
  readonly node?: Node;
  readonly value?: number | BufferAttribute;
  readonly _attributeName?: string;
}

const ARITHMETIC: Record<string, (a: number, b: number) => number> = {
  "+": (a, b) => a + b,
  "-": (a, b) => a - b,
  "*": (a, b) => a * b,
  "/": (a, b) => a / b,
  pow: (a, b) => a ** b,
  oneMinus: (a) => 1 - a,
};

/** The depth `layer` draws its vertex (or instance) `at` at, `distance` ahead of the camera: its material's own nodes, run in numbers as the GPU runs them. */
function drawnDepth({ geometry, material }: Mesh | LineSegments, at: number, distance: number) {
  const vectorOf = (term: DepthTerm): readonly number[] => {
    if (term === positionView) return [0, 0, -distance];
    const { value, _attributeName: name } = term;
    const held = name === undefined ? value : geometry.getAttribute(name);
    if (!(held instanceof BufferAttribute)) throw new Error(`a ${term.type} is no part of a depth`);
    return Array.from({ length: held.itemSize }, (_, axis) => held.getComponent(at, axis));
  };
  const numberOf = (term: DepthTerm): number => {
    if (term === cameraNear) return CAMERA.near;
    if (term === cameraFar) return CAMERA.far;
    if (typeof term.value === "number") return term.value;
    const work = ARITHMETIC[term.op ?? term.method ?? ""];
    if (work !== undefined && term.aNode !== undefined)
      return work(numberOf(term.aNode), term.bNode ? numberOf(term.bNode) : 0);
    if (term.components !== undefined && term.node !== undefined)
      return vectorOf(term.node)["xyzw".indexOf(term.components)] ?? Number.NaN;
    return term.node === undefined ? (vectorOf(term)[0] ?? Number.NaN) : numberOf(term.node);
  };
  const { depthNode } = material as NodeMaterial;
  if (depthNode === null) throw new Error("the layer is drawn at the depth it stands at");
  return numberOf(depthNode);
}

const link = (source: string, target: string): LensEdge => ({
  source,
  target,
  kind: "child",
  weight: 1,
});

describe("the 3D graph's layers, one node pointed at", () => {
  // A bullet sets its glyphs in the page's face, on a canvas of its own.
  beforeAll(() => {
    const dom = new Window();
    vi.stubGlobal("window", dom);
    vi.stubGlobal("document", dom.document);
    vi.stubGlobal("getComputedStyle", dom.getComputedStyle.bind(dom));
  });
  afterAll(() => {
    vi.unstubAllGlobals();
  });

  const nodes = ["a", "b", "c", "d"].map(
    (id): LensNode => ({
      id,
      label: id,
      color: "#888888",
      size: 1,
      clusterKey: "r",
      tags: [],
      degree: 1,
    }),
  );
  const topology = topologyOf(nodes, [link("a", "b"), link("c", "d")]);
  const fades: Force3dFades = {
    dim: new EmphasisFade(4, 0.2),
    glow: new EmphasisFade(4, 0.2, 0),
    lift: new EmphasisFade(4, 0.2, 0),
    focus: new EmphasisFade(4, 0.2, 0),
  };
  setEmphasisTargets(topology, { selectedNodeId: null }, "a", fades);
  for (const fade of Object.values(fades)) fade.snap();
  const positions = new Float32Array(12).map((_, i) => i);

  const colors = {
    ground: colorUniform(),
    edge: colorUniform(),
    hue: colorUniform(),
    ink: colorUniform(),
    accent: colorUniform(),
  };
  const palette = { ground: "#000", edge: "#000", hue: "#888", ink: "#fff", accent: "#f80" };
  const drawNodes = (layerOf: typeof bulletLayer, theme: string) => {
    const init = { topology, colors, fades, theme: contributedTheme(theme), palette };
    const layer = layerOf(init);
    layer.update(positions);
    return { drawn: layer.mesh as Mesh, dispose: () => layer.dispose() };
  };
  const drawLinks = () => {
    const tone = contributedTheme("matte").links;
    const layer = linkLayer(topology, fades, {
      curved: false,
      flowing: false,
      tone,
      ambientPeriod: 4,
    });
    layer.update(positions);
    return { drawn: layer.lines, dispose: () => {} };
  };

  // `a` is pointed at, and `c` dimmed; a link's first vertex is `a`'s, its third `c`'s.
  it.each([
    ["a sphere", () => drawNodes(solidLayer("sphere"), "matte")],
    ["a cube", () => drawNodes(solidLayer("cube"), "cube")],
    ["a bullet", () => drawNodes(bulletLayer, "bullet")],
    ["a link", drawLinks],
  ])("draw %s where it is while it is present, and behind the rest once dimmed", (_form, draw) => {
    const { drawn, dispose } = draw();
    const [present, dimmed] = [0, 2];
    expect(drawnDepth(drawn, present, 300)).toBeCloseTo(depthAt(300), 6);
    expect(drawnDepth(drawn, dimmed, 150)).toBeGreaterThan(drawnDepth(drawn, present, 3000));
    // As deep as every other layer draws what is dimmed as much.
    expect(drawnDepth(drawn, dimmed, 150)).toBeCloseTo(
      standingDepth(NUMBER_OPS, depthAt(150), DIMMED),
      6,
    );
    dispose();
  });
});
