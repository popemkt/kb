/**
 * Parity between rendered frame rows and the visible-instance walk used for
 * keyboard navigation. These must agree: nav that targets an unrendered row
 * has nothing to focus or scroll to.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Window } from "happy-dom";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { syncUiPlugins } from "@kb/ui-sdk";
import { fixtureGraph } from "@/api/fixture-graph";
import { viewFieldNodes } from "@/fixtures/view-fields";
import { useGraphStore } from "@/stores/graph.store";
import { resetOutlineStore, rowKey } from "@/test-support/outline-store";
import { syncPagePlugins } from "@/test-support/page-plugins";
import { NodeBlock, useOutlineStore } from "@kb/outline-ui";
import { outlineUiPlugin } from "@/test-support/outline-plugin";
import { CollectionTableView } from "@kb/collections";
import { collectionsUiPlugin } from "@kb/collections-ui";

function seed() {
  resetOutlineStore();
  useGraphStore
    .getState()
    .hydrateFromWire([...fixtureGraph.nodes, ...viewFieldNodes], fixtureGraph.rev, "fixtures");
}

describe("frame row parity (render vs nav)", () => {
  let dom: Window;
  let container: HTMLDivElement;
  let root: Root;

  beforeAll(() => {
    // A frame's children are shown by the views the outline plugin provides.
    syncPagePlugins([outlineUiPlugin, collectionsUiPlugin]);
    dom = new Window();
    const g = globalThis as Record<string, unknown>;
    g.window = dom;
    g.document = dom.document;
    g.HTMLElement = dom.HTMLElement;
    g.KeyboardEvent = dom.KeyboardEvent;
    g.MouseEvent = dom.MouseEvent;
    g.Node = dom.Node;
    g.CSS = { escape: (s: string) => s };
    // The table measures its scroller's edges (`useEdgeFade`).
    g.ResizeObserver = dom.ResizeObserver;
  });

  afterAll(() => {
    syncUiPlugins([]);
  });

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

  it("a paginated table frame navigates only to rows it renders", async () => {
    const { mutations } = await import("@/actions/mutations");
    useGraphStore.getState().zoomTo("n.root-a");
    useOutlineStore.getState().toggleCollapse(rowKey("n.root-a"));

    await mutations.setFrameView("n.root-a", CollectionTableView);
    await mutations.setFrameSetting("n.root-a", "pagesize", 1);

    await act(async () => {
      root.render(<NodeBlock nodeId="n.root-a" depth={0} />);
    });

    const renderedKeys = [
      ...container.querySelectorAll("[data-table-view] tr[data-instance-key]"),
    ].map((el) => el.getAttribute("data-instance-key"));

    const navKeys = useOutlineStore
      .getState()
      .getVisibleInstances()
      .map((i) => i.instanceKey);

    // pagesize=1 over a 2-child frame: exactly one row is rendered.
    expect(renderedKeys).toHaveLength(1);
    // Nav must not offer the row that pagination withheld.
    expect(navKeys).toEqual(renderedKeys);
  });
});
