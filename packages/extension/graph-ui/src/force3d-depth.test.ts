/**
 * What is dimmed covers nothing that is present: every layer of the 3D graph
 * is drawn at a depth that follows how present each node is
 * (`standingDepth`), so a dimmed node stands behind the one pointed at from
 * wherever in the graph it is, and dimmed nodes still cover one another in
 * their own order.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Window } from "happy-dom";
import {
  type BufferAttribute,
  type LineBasicNodeMaterial,
  type Mesh,
  type MeshBasicNodeMaterial,
  type Node,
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

/** The depth of a point `distance` ahead of the graph's camera, 0–1. */
function depthAt(distance: number): number {
  const camera = new PerspectiveCamera(50, 1.5, 1, 40_000);
  const { z } = new Vector3(0, 0, -distance).project(camera);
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

/** Every value the vertex and instance attributes `node` is worked out from hold. */
function attributeValues(node: Node | null, attributes: Mesh["geometry"]["attributes"]): number[] {
  const values: number[] = [];
  const seen = new Set<Node>();
  const visit = (at: Node) => {
    if (seen.has(at)) return;
    seen.add(at);
    const { value, _attributeName: name } = at as Node & {
      value?: BufferAttribute;
      _attributeName?: string;
    };
    const held = name === undefined ? value : (attributes[name] as BufferAttribute | undefined);
    if (held?.array !== undefined) values.push(...held.array);
    for (const child of at.getChildren()) visit(child);
  };
  if (node !== null) visit(node);
  return values.map((value) => Math.round(value * 100) / 100);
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

  it.each([
    ["sphere", solidLayer("sphere"), "matte"],
    ["cube", solidLayer("cube"), "cube"],
    ["bullet", bulletLayer, "bullet"],
  ])("draw a %s at the depth of how present its node is", (_form, layerOf, theme) => {
    const layer = layerOf({
      topology,
      colors: {
        ground: colorUniform(),
        edge: colorUniform(),
        hue: colorUniform(),
        ink: colorUniform(),
        accent: colorUniform(),
      },
      fades,
      theme: contributedTheme(theme),
      palette: { ground: "#000", edge: "#000", hue: "#888", ink: "#fff", accent: "#f80" },
    });
    layer.update(positions);
    const mesh = layer.mesh as Mesh;
    const { depthNode } = mesh.material as MeshBasicNodeMaterial;
    const read = attributeValues(depthNode, mesh.geometry.attributes);
    expect(read).toEqual(expect.arrayContaining([1, 0.2]));
    layer.dispose();
  });

  it("draw a link between dimmed nodes as deep as they stand, and the pointed-at one's in front", () => {
    const tone = contributedTheme("matte").links;
    const layer = linkLayer(topology, fades, {
      curved: false,
      flowing: false,
      tone,
      ambientPeriod: 4,
    });
    layer.update(positions);
    const { depthNode } = layer.lines.material as LineBasicNodeMaterial;
    expect(attributeValues(depthNode, layer.lines.geometry.attributes)).toEqual([
      1,
      1,
      DIMMED,
      DIMMED,
    ]);
  });
});
