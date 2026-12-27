/**
 * The hover card names the node it stands beside: it is clear of the node's
 * disc and inside the graph wherever the node is, and counts one connection
 * as one.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { LensNode } from "./graph-lens";
import { hoverCardPlace, hoverReport, type GraphHover } from "./graph-hover";
import { GraphTooltip } from "./graph-tooltip";

const host = { width: 1000, height: 700 };
const px = (value: unknown): number => (typeof value === "number" ? value : Number.NaN);

describe("where a hover card stands", () => {
  it.each([
    ["left half", 200, 300, 30],
    ["right half", 800, 300, 30],
    ["left edge", 4, 20, 12],
    ["right edge", 996, 690, 12],
    ["a disc as large as a card", 500, 350, 180],
  ])("is clear of the node's disc and inside the graph: %s", (_where, x, y, radius) => {
    const place = hoverCardPlace({ x, y, radius, host });
    const widest = Number(/, ([\d.]+)px\)$/.exec(String(place.maxWidth))?.[1]);
    if (place.left === undefined) {
      const right = host.width - px(place.right);
      expect(right).toBeLessThan(x - radius);
      expect(right - widest).toBeGreaterThanOrEqual(0);
    } else {
      expect(px(place.left)).toBeGreaterThan(x + radius);
      expect(px(place.left) + widest).toBeLessThanOrEqual(host.width);
    }
    expect(widest).toBeGreaterThanOrEqual(120);
    const edge = px(place.top ?? place.bottom);
    expect(edge).toBeGreaterThanOrEqual(8);
    expect(edge).toBeLessThan(host.height / 2);
  });

  it("still shows a card beside a node that fills the graph", () => {
    const place = hoverCardPlace({ x: 500, y: 350, radius: 900, host });
    expect(px(place.right ?? place.left)).toBeLessThanOrEqual(host.width - 120);
  });
});

const node = (degree: number): LensNode => ({
  id: "n",
  label: "Topsoil",
  color: "#888",
  size: 3,
  clusterKey: "r",
  tags: [],
  degree,
});

describe("a hover card's words", () => {
  const said = (degree: number) =>
    renderToStaticMarkup(
      createElement(GraphTooltip, {
        node: node(degree),
        at: { id: "n", x: 1, y: 1, radius: 1, host },
      }),
    );

  it("count one connection as one", () => {
    expect(said(1)).toContain(">1 connection<");
    expect(said(4)).toContain(">4 connections<");
  });
});

it("reports a hover as the node moves or grows, and not again while it holds still", () => {
  const report = vi.fn();
  const hover = hoverReport(report);
  const at: GraphHover = { id: "n", x: 10, y: 10, radius: 5, host };
  hover(null);
  hover(at);
  hover({ ...at, x: 10.2 });
  expect(report.mock.calls).toEqual([[at]]);
  hover({ ...at, radius: 8 });
  hover(null);
  hover(null);
  expect(report).toHaveBeenCalledTimes(3);
  expect(report).toHaveBeenLastCalledWith(null);
});
