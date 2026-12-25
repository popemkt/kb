/**
 * An edge's label is typed in place. The field writes it when it is left; an
 * edge deleted elsewhere meanwhile leaves the words with a toast.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { CanvasDoc } from "@kb/canvas";
import { present } from "@kb/model";
import { setToastSink } from "@kb/ui-sdk";
import { installDomGlobals, type InstalledDom } from "@kb/ui-test-kit";
import { CanvasEdgeLayer } from "./canvas-edge-layer";
import { EMPTY_SELECTION } from "./canvas-selection";

const box = { type: "text", text: "", y: 0, width: 120, height: 60 } as const;
const doc: CanvasDoc = {
  nodes: [
    { ...box, id: "a", x: 0 },
    { ...box, id: "b", x: 400 },
  ],
  edges: [{ id: "e", fromNode: "a", toNode: "b", label: "then" }],
};
const byId = new Map(doc.nodes.map((node) => [node.id, node]));
const actions = {
  onEdgeClick: () => undefined,
  onEdgeLabelCommit: () => undefined,
  onEditingEdgeLabelChange: () => undefined,
};

let dom: InstalledDom;
let host: HTMLElement;
let root: Root;
const held = vi.fn();

beforeAll(() => {
  dom = installDomGlobals("https://kb.test/");
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  setToastSink((_message, _kind, action) => held(action?.holds));
});
afterAll(() => dom.restore());
beforeEach(() => {
  held.mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

/** Draw `edges` with the label of the one edge open. */
const draw = (edges: CanvasDoc["edges"]) =>
  act(() =>
    root.render(
      <CanvasEdgeLayer
        doc={{ ...doc, edges }}
        nodes={new Map()}
        byId={byId}
        selection={EMPTY_SELECTION}
        editingEdgeLabel="e"
        window={null}
        actions={actions}
      />,
    ),
  );

it("leaves what was typed with a toast when the edge is deleted elsewhere", () => {
  const field = () => present(host.querySelector("input"), "the label's field");
  draw(doc.edges);
  expect(field().value).toBe("then");
  draw([]);
  expect(held).not.toHaveBeenCalled();

  draw(doc.edges);
  field().value = "then maybe";
  draw([]);
  expect(held).toHaveBeenCalledExactlyOnceWith({ of: "e", what: "Text", text: "then maybe" });
});
