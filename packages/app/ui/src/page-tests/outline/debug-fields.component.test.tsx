/**
 * Debug field rows are per node, in the rendered outline.
 *
 * The store test pins the set; this pins the thing the owner asked for — "debug
 * 1 node instead of turn on for everything". Two sibling rows, one flag: only
 * the flagged node reveals the rows its fields' nodes hide.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Window } from "happy-dom";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { WireNode } from "@kb/contracts";
import { syncUiPlugins, useGraphRead } from "@kb/ui-sdk";
import { bundledSeed } from "@kb/bundled";
import { present, SYSTEM_IDS } from "@kb/model";
import { useDebugFieldsStore } from "@/stores/debug-fields.store";
import { useGraphStore } from "@/stores/graph.store";
import { resetOutlineStore } from "@/test-support/outline-store";
import { syncPagePlugins } from "@/test-support/page-plugins";
import { outlineUiPlugin } from "@/test-support/outline-plugin";
import { FieldsSection, useRowFields } from "@kb/outline-ui";

const ISO = "2026-08-08T05:00:00.000Z";

function wire(partial: Pick<WireNode, "id" | "text"> & Partial<WireNode>): WireNode {
  return { props: {}, children: [], createdAt: ISO, updatedAt: ISO, ...partial };
}

/** Two ordinary rows, each with one visible field and the type field, which its seeded node hides. */
function graph(): WireNode[] {
  const props = {
    [SYSTEM_IDS.typeField]: [{ t: "ref" as const, v: "t.x" }],
    "f.status": [{ t: "str" as const, v: "doing" }],
  };
  return [
    present(
      bundledSeed(ISO).find((n) => n.id === SYSTEM_IDS.typeField),
      SYSTEM_IDS.typeField,
    ),
    wire({
      id: "f.status",
      text: "status",
      props: { [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }] },
    }),
    wire({ id: "n.a", text: "Node A", props }),
    wire({ id: "n.b", text: "Node B", props }),
  ];
}

function seed() {
  resetOutlineStore();
  useGraphStore.getState().hydrateFromWire(graph(), 1, "fixtures");
  useDebugFieldsStore.setState({ ids: new Set() });
}

/** The section as a row draws it: the row resolves its fields and owns the opened ones. */
function Section({ nodeId, instanceKey }: { nodeId: string; instanceKey: string }) {
  const { outline } = useGraphRead();
  const fields = useRowFields(outline.get(nodeId), nodeId, instanceKey);
  return (
    <FieldsSection
      nodeId={nodeId}
      depth={0}
      instanceKey={instanceKey}
      props={fields.props}
      inline={new Set()}
      opened={new Set(fields.opened.keys())}
      onOpen={fields.openField}
      onClose={fields.closeField}
      landing={fields.landing}
      onLanded={fields.landNothing}
    />
  );
}

describe("per-node debug field rows", () => {
  let dom: Window;
  let container: HTMLDivElement;
  let root: Root;

  beforeAll(() => {
    dom = new Window();
    const g = globalThis as Record<string, unknown>;
    g.window = dom;
    g.document = dom.document;
    g.HTMLElement = dom.HTMLElement;
    g.KeyboardEvent = dom.KeyboardEvent;
    g.MouseEvent = dom.MouseEvent;
    g.Node = dom.Node;
    g.CSS = { escape: (s: string) => s };
    syncPagePlugins([outlineUiPlugin]);
  });

  afterAll(() => syncUiPlugins([]));

  beforeEach(() => {
    seed();
    container = dom.document.createElement("div") as unknown as HTMLDivElement;
    dom.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function render() {
    await act(async () => {
      root.render(
        <>
          <Section nodeId="n.a" instanceKey="tree/n.a" />
          <Section nodeId="n.b" instanceKey="tree/n.b" />
        </>,
      );
    });
  }

  const debugRows = (nodeId: string) =>
    container.querySelectorAll(`[data-fields-for="${nodeId}"] [data-debug-field="true"]`).length;

  it("shows no debug rows until a node asks for them", async () => {
    await render();
    expect(container.querySelector('[data-fields-for="n.a"]')).toBeTruthy();
    expect(
      container.querySelector('[data-fields-for="n.a"] [data-field-values="f.status"]'),
    ).toBeTruthy();
    expect(debugRows("n.a")).toBe(0);
    expect(debugRows("n.b")).toBe(0);
  });

  it("reveals them on the flagged node only", async () => {
    act(() => useDebugFieldsStore.getState().toggle("n.a"));
    await render();
    expect(debugRows("n.a")).toBeGreaterThan(0);
    expect(debugRows("n.b")).toBe(0);
    expect(
      container.querySelector(
        `[data-fields-for="n.a"] [data-field-values="${SYSTEM_IDS.typeField}"]`,
      ),
    ).toBeTruthy();
    expect(
      container.querySelector(
        `[data-fields-for="n.b"] [data-field-values="${SYSTEM_IDS.typeField}"]`,
      ),
    ).toBeNull();
  });

  it("turning it back off hides them again", async () => {
    act(() => useDebugFieldsStore.getState().toggle("n.a"));
    await render();
    expect(debugRows("n.a")).toBeGreaterThan(0);
    act(() => useDebugFieldsStore.getState().toggle("n.a"));
    await render();
    expect(debugRows("n.a")).toBe(0);
  });
});
