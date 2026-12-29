/**
 * A frame whose view is a collection view, on a page where the collections
 * family is switched off: the frame is a list, and its walk offers the rows
 * the list draws. Its view node stays, and the view comes back when the family
 * does. So Trash, whose table is the family's, is a list too.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { fixtureGraph } from "@/api/fixture-graph";
import { framedAs, viewFieldNodes } from "@/fixtures/view-fields";
import { useGraphStore } from "@/stores/graph.store";
import { resetOutlineStore } from "@/test-support/outline-store";
import { syncPagePlugins } from "@/test-support/page-plugins";
import { syncUiPlugins } from "@kb/ui-sdk";
import { FrameViewSlot, useOutlineStore } from "@kb/outline-ui";
import { outlineUiPlugin } from "@/test-support/outline-plugin";
import { collectionsUiPlugin } from "@kb/collections-ui";

const FRAME = "n.root-a";

function hydrateFramedAsTable(): void {
  const nodes = structuredClone(fixtureGraph.nodes).flatMap((w) =>
    w.id === FRAME ? framedAs(w, "table") : [w],
  );
  useGraphStore
    .getState()
    .hydrateFromWire([...nodes, ...viewFieldNodes], fixtureGraph.rev, "fixtures");
}

const slot = () => renderToStaticMarkup(createElement(FrameViewSlot, { frameId: FRAME, depth: 0 }));

describe("a collection view with the collections switched off", () => {
  beforeAll(() => syncPagePlugins([outlineUiPlugin]));
  afterAll(() => syncUiPlugins([]));

  beforeEach(() => {
    resetOutlineStore();
    hydrateFramedAsTable();
    useGraphStore.getState().zoomTo(FRAME);
  });

  it("draws the frame's rows as a list, and offers each to the keyboard", () => {
    const html = slot();
    expect(html).not.toContain('data-view-unavailable="true"');
    expect(html).not.toContain('data-table-view="true"');
    const rows = [...html.matchAll(/data-node-row="true"/g)];
    expect(rows.length).toBeGreaterThan(0);
    expect(useOutlineStore.getState().getVisibleInstances()).toHaveLength(rows.length);
  });

  it("draws the view again once the family is back", () => {
    syncPagePlugins([outlineUiPlugin, collectionsUiPlugin]);
    try {
      expect(slot()).toContain('data-table-view="true"');
      expect(useOutlineStore.getState().getVisibleInstances()).not.toEqual([]);
    } finally {
      syncPagePlugins([outlineUiPlugin]);
    }
  });
});
