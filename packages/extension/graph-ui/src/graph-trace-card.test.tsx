import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Window } from "happy-dom";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { traceOf } from "@kb/graph";
import type { LensNode } from "./graph-lens";
import type { GraphTraceAnswer } from "./graph-trace";
import { GraphTraceCard } from "./graph-trace-card";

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

const wire = (id: string, text: string, children: string[] = []) => ({
  id,
  text,
  props: {},
  children,
});
const nodes = [wire("a", "A on [[b|B]]"), wire("b", "B", ["c"]), wire("c", "C")];
const lens = (id: string): LensNode => ({
  id,
  label: id.toUpperCase(),
  tags: [],
  degree: 1,
  color: "#888",
  size: 4,
  clusterKey: "",
});

it("lists each path's hops as sentences, and saves it", () => {
  const onSave = vi.fn();
  const answer = { ...traceOf(nodes, { from: "a", to: "c" }), undrawn: null };
  act(() =>
    root.render(
      createElement(GraphTraceCard, {
        trace: { from: "a", to: "c" },
        answer,
        nodes: ["a", "b", "c"].map(lens),
        onSave,
        onClose: () => {},
      }),
    ),
  );
  const text = container.textContent;
  expect(text).toContain("A → C");
  expect(text).toContain("A on B mentions B");
  expect(text).toContain("B contains C");
  const save = [...container.querySelectorAll("button")].find((b) =>
    b.textContent.includes("Save as perspective"),
  );
  act(() => save?.click());
  expect(onSave).toHaveBeenCalledWith("A → C");
});

it("while picking says what to do; with no path says why", () => {
  act(() =>
    root.render(
      createElement(GraphTraceCard, {
        trace: { from: "a", to: null },
        answer: null,
        nodes: [lens("a")],
        onClose: () => {},
      }),
    ),
  );
  expect(container.textContent).toContain("Pick the node to trace to");
  const unreached = {
    ...traceOf([wire("x", "X"), wire("y", "Y")], { from: "x", to: "y" }),
    undrawn: null,
  };
  act(() =>
    root.render(
      createElement(GraphTraceCard, {
        trace: { from: "x", to: "y" },
        answer: unreached,
        nodes: [lens("x"), lens("y")],
        onSave: () => {},
        onClose: () => {},
      }),
    ),
  );
  expect(container.textContent).toContain("Nothing connects X and Y within 6 steps.");
  expect(container.textContent).not.toContain("Save as perspective");
});

it("offers the node a search went to as the trace's end", () => {
  const onTraceTo = vi.fn();
  const show = (landed: string | null) =>
    act(() =>
      root.render(
        createElement(GraphTraceCard, {
          trace: { from: "a", to: null },
          answer: null,
          nodes: ["a", "b"].map(lens),
          landed,
          onTraceTo,
          onClose: () => {},
        }),
      ),
    );
  // Where the trace starts is no end for it.
  show("a");
  expect(container.textContent).toContain("Pick the node to trace to");
  show("b");
  expect(container.textContent).toContain("Trace from A");
  const offer = [...container.querySelectorAll("button")].find(
    (b) => b.textContent === "Trace to this",
  );
  act(() => offer?.click());
  expect(onTraceTo).toHaveBeenCalledWith("b");
});

it("paths the graph does not draw are said to be so, and drawing them is offered instead of saving", () => {
  const onDraw = vi.fn();
  const show = (undrawn: GraphTraceAnswer["undrawn"]) =>
    act(() =>
      root.render(
        createElement(GraphTraceCard, {
          trace: { from: "a", to: "b" },
          answer: { ...traceOf(nodes, { from: "a", to: "b" }), undrawn },
          nodes: ["a", "b"].map(lens),
          onSave: () => {},
          onDraw,
          onClose: () => {},
        }),
      ),
    );
  const buttons = () => [...container.querySelectorAll("button")].map((b) => b.textContent);
  show({ kinds: ["prop:f.rule"], by: ["rule"] });
  expect(container.textContent).toContain(
    "Not joined by what this graph draws. Joined by rule:Path 1 · 1 hopA on B mentions B",
  );
  expect(buttons()).toEqual(["✕", "Draw it"]);
  act(() => [...container.querySelectorAll("button")].at(-1)?.click());
  expect(onDraw).toHaveBeenCalledOnce();

  show({ kinds: [], by: [] });
  expect(container.textContent).toContain("Joined through nodes it leaves out:");
  expect(buttons()).toEqual(["✕"]);
});
