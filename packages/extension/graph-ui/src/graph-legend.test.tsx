import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Window } from "happy-dom";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { present } from "@kb/model";
import type { LensNode } from "./graph-lens";
import { GraphLegend } from "./graph-legend";
let dom: Window, container: HTMLDivElement, root: Root;
beforeAll(() => {
  dom = new Window();
  Object.assign(globalThis, {
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    Node: dom.Node,
  });
});
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});
const legend = (nodes: LensNode[], compact: boolean, onFilterChange = vi.fn()) =>
  act(() => root.render(createElement(GraphLegend, { nodes, compact, onFilterChange })));
const node = (id: string, tag: string): LensNode => ({
  id,
  label: id,
  tags: [{ id: tag, name: "Same name", state: "live" }],
  color: "#123456",
  size: 5,
  degree: 0,
  clusterKey: "none",
});
it("keeps same-name tag nodes distinct and refreshes membership when live nodes change", () => {
  const filter = vi.fn();
  const render = (nodes: LensNode[]) => legend(nodes, false, filter);
  render([node("a", "tag.a"), node("b", "tag.b")]);
  const choices = container.querySelectorAll("button[aria-pressed]");
  expect(choices.length).toBe(2);
  void act(() =>
    present(choices[0], "first legend bucket").dispatchEvent(
      new dom.MouseEvent("click", { bubbles: true }) as unknown as MouseEvent,
    ),
  );
  expect(filter).toHaveBeenLastCalledWith(new Set(["b"]));
  render([node("a", "tag.a"), node("c", "tag.a"), node("b", "tag.b")]);
  expect(filter).toHaveBeenLastCalledWith(new Set(["b"]));
  render([node("b", "tag.b")]);
  expect(filter).toHaveBeenLastCalledWith(null);
  expect(container.querySelector("button[aria-pressed]")).toBeNull();
});

it("stands folded in a compact frame until opened, and keeps the fold a person chose", () => {
  const nodes = [node("a", "tag.a"), node("b", "tag.b")];
  const open = () => container.querySelectorAll("button[aria-pressed]").length > 0;
  legend(nodes, false);
  expect(open()).toBe(true);
  // One never touched follows the frame, both ways.
  legend(nodes, true);
  expect(open()).toBe(false);
  legend(nodes, false);
  expect(open()).toBe(true);
  legend(nodes, true);
  void act(() =>
    present(container.querySelector('[aria-label="Expand legend"]'), "legend title").dispatchEvent(
      new dom.MouseEvent("click", { bubbles: true }) as unknown as MouseEvent,
    ),
  );
  expect(open()).toBe(true);
  legend(nodes, false);
  legend(nodes, true);
  expect(open()).toBe(true);
});
