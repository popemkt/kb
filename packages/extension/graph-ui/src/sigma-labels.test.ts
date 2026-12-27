/**
 * 2D label avoidance reads the frame it draws, not the one before: sigma
 * announces a frame before it re-processes positions and rebuilds its camera
 * matrix, so the node boxes are sampled when the first label is placed. Here
 * the world moves between the announcement and the labels — a camera move
 * and a layout tick at once — and the label must avoid where the node *is*.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Settings } from "sigma/settings";
import {
  drawGraphHover,
  drawGraphLabel,
  graphLinkLabels,
  placeGraphLabels,
  reserveInGraphLabels,
  resetGraphLabels,
  setGraphLabelPaint,
  type GraphNodeBox,
} from "./sigma-labels.ts";
import { contributedTheme } from "./contributed-themes";

type LabelData = Parameters<Settings["defaultDrawNodeLabel"]>[1];

function fakeContext(pass: "sigma-labels" | "sigma-hovers" = "sigma-labels") {
  const drawn: { text: string; x: number; y: number }[] = [];
  const canvas = {
    width: 800,
    height: 600,
    classList: { contains: (name: string) => name === pass },
  };
  const ctx = {
    canvas,
    font: "",
    fillStyle: "",
    strokeStyle: "",
    shadowColor: "",
    shadowBlur: 0,
    lineWidth: 0,
    lineJoin: "",
    letterSpacing: "",
    textBaseline: "",
    globalAlpha: 1,
    fill: () => {},
    roundRect: () => {},
    measureText: (text: string) => ({ width: text.length * 6 }),
    save: () => {},
    beginPath: () => {},
    arc: () => {},
    stroke: () => {},
    restore: () => {},
    strokeText: () => {},
    translate: () => {},
    rotate: () => {},
    fillText: (text: string, x: number, y: number) => drawn.push({ text, x, y }),
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, canvas, drawn };
}

const settings = { labelSize: 12, labelFont: "sans-serif" } as unknown as Settings;

/** A world whose one blocking node moves with the layout and the camera. */
function world() {
  const state = { layoutX: 0, cameraX: 0 };
  const sample = (out: GraphNodeBox[]) => {
    // Viewport position = layout position shifted by the camera.
    const x = 300 + state.layoutX - state.cameraX;
    out.push({ id: "other", x: x - 10, y: 290, width: 20, height: 20, degree: 0 });
  };
  return { state, sample };
}

/** One node box covering the whole frame, of `degree`. */
function around(degree: number) {
  return (out: GraphNodeBox[]) => {
    out.push({ id: "wall", x: 0, y: 0, width: 800, height: 600, degree });
  };
}

function label(x: number): LabelData {
  return { x, y: 300, size: 4, label: "A label", color: "#000" };
}

/** A hub at the middle of the frame with `count` leaves round it. */
const star = (count: number, ring: number) => [
  { x: 400, y: 300, size: 30, label: "The hub", degree: count },
  ...Array.from({ length: count }, (_, i) => {
    const turn = (2 * Math.PI * i) / count;
    const [x, y] = [400 + ring * Math.cos(turn), 300 + ring * Math.sin(turn)];
    return { x, y, size: 9, label: `Leaf ${i}`, degree: 1 };
  }),
];

/** How far a point is from that hub. */
const fromHub = (at: { x: number; y: number }) => Math.hypot(at.x - 400, at.y - 300);

/** A small node with a name. */
const leafAt = (x: number, y: number) => ({ x, y, size: 5, label: "A small node", degree: 1 });

/** A node that blocks a leaf's name, and has none itself. */
const wall = (x: number, y: number) => ({ x, y, size: 20, label: "", degree: 1 });

describe("2D label placement samples the drawn frame", () => {
  const INK = { text: "#111", ground: "#fff" };
  beforeAll(() => setGraphLabelPaint(INK, contributedTheme("matte").labels));
  const g = globalThis as Record<string, unknown>;
  beforeAll(() => {
    g.window = { devicePixelRatio: 1 };
  });
  afterAll(() => {
    delete g.window;
  });

  it("avoids the node where the frame draws it, after a camera move and a layout tick", () => {
    const { ctx, canvas, drawn } = fakeContext();
    const { state, sample } = world();
    // The frame is announced while the node still sits at x = 300…
    resetGraphLabels([canvas as unknown as HTMLCanvasElement], sample);
    // …then sigma processes: a layout tick moves the node right, the camera
    // pans left, and the node is drawn at x = 300 + 60 + 20 = 380.
    state.layoutX = 60;
    state.cameraX = -20;
    // A label for a node at 330 would sit on the right, over x 340–390,
    // which is where the moved node is: it must go to the left instead.
    drawGraphLabel(ctx, label(330), settings);
    placeGraphLabels(canvas as unknown as HTMLCanvasElement);
    expect(drawn).toHaveLength(1);
    expect(drawn[0]?.x).toBeLessThan(330);
  });

  it("does not avoid where the node used to be (the stale frame)", () => {
    const { ctx, canvas, drawn } = fakeContext();
    const { state, sample } = world();
    resetGraphLabels([canvas as unknown as HTMLCanvasElement], sample);
    // The node leaves x = 300 before the labels are drawn.
    state.layoutX = -200;
    // A label right of a node at 270 covers 280–330: the old place, now empty.
    drawGraphLabel(ctx, label(270), settings);
    placeGraphLabels(canvas as unknown as HTMLCanvasElement);
    expect(drawn[0]?.x).toBeGreaterThan(270);
  });

  it("samples once per frame, and again on the next", () => {
    const { ctx, canvas } = fakeContext();
    let samples = 0;
    const counting = (out: GraphNodeBox[]) => {
      samples++;
      out.length = 0;
    };
    resetGraphLabels([canvas as unknown as HTMLCanvasElement], counting);
    drawGraphLabel(ctx, label(100), settings);
    placeGraphLabels(canvas as unknown as HTMLCanvasElement);
    drawGraphLabel(ctx, label(500), settings);
    placeGraphLabels(canvas as unknown as HTMLCanvasElement);
    expect(samples).toBe(1);
    resetGraphLabels([canvas as unknown as HTMLCanvasElement], counting);
    drawGraphLabel(ctx, label(100), settings);
    placeGraphLabels(canvas as unknown as HTMLCanvasElement);
    expect(samples).toBe(2);
  });

  it("keeps the hover label off other nodes after the label pass has drawn", () => {
    const labels = fakeContext("sigma-labels");
    const hovers = fakeContext("sigma-hovers");
    const { state, sample } = world();
    let samples = 0;
    const counting = (out: GraphNodeBox[]) => {
      samples++;
      sample(out);
    };
    // One frame, both canvases, as sigma-graph resets them in beforeRender.
    resetGraphLabels([labels.canvas, hovers.canvas] as unknown as HTMLCanvasElement[], counting);
    state.layoutX = 60;
    // Sigma's order: the label pass first (it samples the nodes)…
    drawGraphLabel(labels.ctx, label(100), settings);
    // …then the hover pass, whose right side would cover the node at 360.
    drawGraphHover(hovers.ctx, label(330), settings);
    expect(samples).toBe(1);
    expect(hovers.drawn).toHaveLength(1);
    expect(hovers.drawn[0]?.x).toBeLessThan(330);
  });

  it("always draws the hover label, even when no side is clear", () => {
    const hovers = fakeContext("sigma-hovers");
    resetGraphLabels([hovers.canvas] as unknown as HTMLCanvasElement[], (out) =>
      out.push({ id: "wall", x: 0, y: 0, width: 800, height: 600, degree: 0 }),
    );
    drawGraphHover(hovers.ctx, label(330), settings);
    expect(hovers.drawn).toHaveLength(1);
  });
  it("places labels by priority, not in the order sigma asks: a hub before a leaf", () => {
    const { ctx, canvas, drawn } = fakeContext();
    resetGraphLabels([canvas as unknown as HTMLCanvasElement], () => {});
    // Two nodes whose labels would take the same place: the leaf asks first.
    drawGraphLabel(ctx, { ...label(100), key: "leaf", label: "leaf", degree: 1 }, settings);
    drawGraphLabel(ctx, { ...label(104), key: "hub", label: "hub", degree: 40 }, settings);
    expect(drawn).toHaveLength(0);
    placeGraphLabels(canvas as unknown as HTMLCanvasElement);
    expect(drawn.map((d) => d.text)).toContain("hub");
    expect(drawn[0]?.text).toBe("hub");
  });

  it("names a hub ringed by leaves over a leaf, but never covers a better-connected node", () => {
    const { ctx, canvas, drawn } = fakeContext();
    const el = canvas as unknown as HTMLCanvasElement;
    // Every place round the node is covered by one node box.
    resetGraphLabels([el], around(2));
    drawGraphLabel(ctx, { ...label(300), key: "hub", label: "hub", degree: 30 }, settings);
    placeGraphLabels(el);
    expect(drawn.map((d) => d.text)).toEqual(["hub"]);
    drawn.length = 0;
    resetGraphLabels([el], around(40));
    drawGraphLabel(ctx, { ...label(300), key: "hub", label: "hub", degree: 30 }, settings);
    placeGraphLabels(el);
    expect(drawn).toHaveLength(0);
  });

  it("keeps a match's label off its own node at the frame's edge", () => {
    const { ctx, canvas, drawn } = fakeContext();
    const el = canvas as unknown as HTMLCanvasElement;
    // What a search names may stand over any node, but its own dot is what it names.
    resetGraphLabels([el], () => {});
    const at = { ...label(790), key: "match", matched: true };
    drawGraphLabel(ctx, at, settings);
    placeGraphLabels(el);
    const [name] = drawn;
    if (name === undefined) throw new Error("the match is not named");
    const [right, half] = [name.x + name.text.length * 6, settings.labelSize / 2];
    expect(right).toBeLessThanOrEqual(800);
    const beside = right < at.x - at.size;
    expect(beside || Math.abs(name.y - at.y) > at.size + half).toBe(true);
  });

  it("names the node in focus once, though both passes ask", () => {
    const labels = fakeContext("sigma-labels");
    const hovers = fakeContext("sigma-hovers");
    const el = labels.canvas as unknown as HTMLCanvasElement;
    const { sample } = world();
    resetGraphLabels([labels.canvas, hovers.canvas] as unknown as HTMLCanvasElement[], sample);
    // A match may stand over the node on its right; the hover pass goes left of it.
    const focused = { ...label(270), key: "focused", matched: true, highlighted: true };
    drawGraphLabel(labels.ctx, focused, settings);
    drawGraphLabel(labels.ctx, { ...label(200), key: "other", degree: 9 }, settings);
    drawGraphHover(hovers.ctx, focused, settings);
    placeGraphLabels(el);
    expect(hovers.drawn).toHaveLength(1);
    expect(hovers.drawn[0]?.x).toBeLessThan(270);
    // The other node's label keeps clear of the one the hover pass placed.
    expect(labels.drawn).toHaveLength(1);
    expect(labels.drawn[0]?.x).toBeLessThan(200 - 42);
  });

  it("keeps a label off a box the frame reserved first (a cluster title)", () => {
    const { ctx, canvas, drawn } = fakeContext();
    const el = canvas as unknown as HTMLCanvasElement;
    resetGraphLabels([el], () => {});
    expect(reserveInGraphLabels(el, { x: 0, y: 0, width: 800, height: 600 })).toBe(true);
    drawGraphLabel(ctx, label(100), settings);
    placeGraphLabels(el);
    expect(drawn).toHaveLength(0);
  });

  it("sets a label in its theme's style: capitals where the theme says so", () => {
    const { ctx, canvas, drawn } = fakeContext();
    const el = canvas as unknown as HTMLCanvasElement;
    setGraphLabelPaint(INK, contributedTheme("fresnel").labels);
    resetGraphLabels([el], () => {});
    drawGraphLabel(ctx, { ...label(100), label: "Hub" }, settings);
    placeGraphLabels(el);
    setGraphLabelPaint(INK, contributedTheme("matte").labels);
    expect(drawn.map((d) => d.text)).toEqual(["HUB"]);
  });

  /** Draw the names of `nodes` in one frame over them, and answer what was drawn where. */
  function named(
    nodes: readonly (Pick<LabelData, "x" | "y" | "size" | "label"> & { degree: number })[],
  ) {
    const { ctx, canvas, drawn } = fakeContext();
    const el = canvas as unknown as HTMLCanvasElement;
    resetGraphLabels([el], (out) => {
      nodes.forEach(({ x, y, size, degree }, i) =>
        out.push({
          id: `n${i}`,
          x: x - size,
          y: y - size,
          width: size * 2,
          height: size * 2,
          degree,
        }),
      );
    });
    nodes.forEach((node, i) =>
      drawGraphLabel(ctx, { ...node, key: `n${i}`, color: "#000" }, settings),
    );
    placeGraphLabels(el);
    return drawn;
  }

  it("names a hub and every leaf round it, a leaf at its side on its outer side", () => {
    const nodes = star(28, 200);
    const drawn = named(nodes);
    expect(new Set(drawn.map((d) => d.text))).toEqual(new Set(nodes.map((n) => n.label)));
    for (const { text, x, y } of drawn) {
      const node = nodes.find((n) => n.label === text);
      if (node === undefined || Math.abs(node.x - 400) <= Math.abs(node.y - 300)) continue;
      const middle = { x: x + (text.length * 6) / 2, y };
      expect(fromHub(middle)).toBeGreaterThan(fromHub(node));
    }
  });

  it("sets a long name shorter where it finds no place whole, rather than not at all", () => {
    const long = "A name much longer than the room there is";
    // Its neighbours leave no side of it room for the whole name.
    const drawn = named([
      { x: 400, y: 300, size: 5, label: long, degree: 1 },
      wall(230, 300),
      wall(570, 300),
      wall(400, 265),
      wall(400, 335),
    ]);
    expect(drawn).toHaveLength(1);
    expect(drawn[0]?.text).toMatch(/^A name.*…$/);
    expect((drawn[0]?.text.length ?? 0) * 6).toBeLessThanOrEqual(110);
  });

  it("never sets a leaf's name where its hub's would stand", () => {
    // The leaf's one free side is its left, where a long name would run over the hub's top.
    const drawn = named([
      { x: 400, y: 300, size: 30, label: "", degree: 9 },
      { x: 500, y: 257, size: 5, label: "A leaf's long name", degree: 1 },
      { x: 590, y: 257, size: 60, label: "", degree: 9 },
    ]);
    for (const { text, x, y } of drawn) {
      const [right, bottom] = [x + text.length * 6, y + 10];
      expect(right > 370 && x < 430 && bottom > 262).toBe(false);
    }
  });

  it("cuts a name to the room before the frame's edge only where all of it has no place", () => {
    const [node, away] = [
      { x: 700, y: 300, size: 5, label: "A name longer than that", degree: 1 },
      { x: 100, y: 300, size: 5, label: "", degree: 1 },
    ];
    const [whole] = named([node, away]);
    expect(whole?.text).toBe(node.label);
    // Nodes over it, under it and before it: only the side toward the edge is free.
    const [cut] = named([node, away, wall(700, 265), wall(700, 335), wall(660, 300)]);
    expect(cut?.text).toMatch(/^A name.*…$/);
    expect(cut?.x).toBeGreaterThan(705);
    expect((cut?.x ?? 0) + (cut?.text.length ?? 0) * 6).toBeLessThanOrEqual(800);
  });

  it("names no node panned out of the frame, whose name at the edge would read as another's", () => {
    const past = [leafAt(806, 300), leafAt(-6, 300), leafAt(400, 606), leafAt(400, -6)];
    expect(named(past)).toEqual([]);
    expect(named([leafAt(803, 300)])).toHaveLength(1);
  });

  describe("a link's name", () => {
    const linkSettings = { ...settings, edgeLabelSize: 10, edgeLabelColor: { color: "#555" } };
    /** Ask for the names of links from (`from`) to (`to`), each called "contains", in one frame; how many were drawn. */
    function linkNames(
      links: readonly (readonly [{ x: number; y: number }, { x: number; y: number }])[],
      reserved: readonly { x: number; y: number; width: number; height: number }[] = [],
    ) {
      const { ctx, canvas, drawn } = fakeContext();
      const el = canvas as unknown as HTMLCanvasElement;
      resetGraphLabels([el], () => {});
      for (const box of reserved) reserveInGraphLabels(el, box);
      for (const [from, to] of links)
        graphLinkLabels(0)(
          ctx,
          { label: "contains", color: "#000", size: 1 },
          { ...from, size: 5 },
          { ...to, size: 5 },
          linkSettings,
        );
      placeGraphLabels(el);
      return drawn.map((d) => d.text);
    }
    const hub = { x: 400, y: 300 };

    it("is drawn along its link, cut to the room between the two nodes, or left out where that says nothing", () => {
      expect(linkNames([[hub, { x: 600, y: 300 }]])).toEqual(["contains"]);
      expect(linkNames([[hub, { x: 446, y: 300 }]])).toEqual(["conta…"]);
      expect(linkNames([[hub, { x: 424, y: 300 }]])).toEqual([]);
    });

    it("is left out where it would lie on a node's name, or on another link's", () => {
      const across = { x: 480, y: 290, width: 60, height: 20 };
      expect(linkNames([[hub, { x: 600, y: 300 }]], [across])).toEqual([]);
      const [left, right] = [
        { x: 380, y: 100 },
        { x: 420, y: 100 },
      ];
      expect(linkNames([[hub, left]])).toHaveLength(1);
      expect(
        linkNames([
          [hub, left],
          [hub, { x: 384, y: 100 }],
        ]),
      ).toHaveLength(1);
      expect(
        linkNames([
          [hub, left],
          [hub, right],
        ]),
      ).toHaveLength(2);
    });
  });
});
