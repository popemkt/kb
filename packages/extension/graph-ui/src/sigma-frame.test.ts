/**
 * The box sigma frames a graph in: never so small that a disc fills the
 * view, the graph's own extent otherwise, and still while it is held.
 */
import Graph from "graphology";
import type Sigma from "sigma";
import { describe, expect, it } from "vitest";
import { sigmaFrame, widened } from "./sigma-frame";

describe("widened", () => {
  it("gives a lone node the span of a neighbourhood round it", () => {
    expect(widened({ x: [12, 12], y: [-3, -3] })).toEqual({ x: [-38, 62], y: [-53, 47] });
  });

  it("widens a small graph evenly, less the nearer it is, and leaves one that spans enough", () => {
    expect(widened({ x: [0, 40], y: [0, 10] })).toEqual({ x: [-30, 70], y: [-30, 40] });
    expect(widened({ x: [0, 100], y: [0, 10] })).toBeNull();
    expect(widened({ x: [0, 3], y: [-900, 900] })).toBeNull();
  });
});

/** The part of sigma that frames: a box it is given, else the extent of the graph it last processed. */
function framing(...at: readonly number[]) {
  const graph = new Graph();
  at.forEach((x, i) => graph.addNode(String(i), { x, y: 0 }));
  const processing: Array<() => void> = [];
  let box: unknown = null;
  let set = 0;
  const sigma = {
    getGraph: () => graph,
    getCustomBBox: () => box,
    getBBox: () => "own",
    setCustomBBox: (next: unknown) => {
      box = next;
      set += 1;
    },
    on: (_event: "beforeProcess", listener: () => void) => processing.push(listener),
  };
  const frame = sigmaFrame(sigma as unknown as Sigma);
  return {
    frame,
    graph,
    process: () => processing.forEach((listener) => listener()),
    box: () => box,
    sets: () => set,
  };
}

describe("sigmaFrame", () => {
  it("follows the graph as it grows, and asks nothing of sigma for one that fills its own extent", () => {
    const small = framing(0);
    small.process();
    expect(small.box()).toEqual({ x: [-50, 50], y: [-50, 50] });
    small.graph.addNode("far", { x: 400, y: 0 });
    small.process();
    expect(small.box()).toBeNull();
    const large = framing(0, 400);
    large.process();
    expect(large.sets()).toBe(0);
  });

  it("stands still while it is held, and follows again once let go", () => {
    const { frame, graph, process, box } = framing(0);
    process();
    const before = box();
    frame.hold();
    graph.setNodeAttribute("0", "x", 30);
    process();
    expect(box()).toEqual(before);
    frame.release();
    expect(box()).toEqual({ x: [-20, 80], y: [-50, 50] });
    const large = framing(0, 400);
    large.frame.hold();
    expect(large.box()).toBe("own");
    large.frame.release();
    expect(large.box()).toBeNull();
  });
});
