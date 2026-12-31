/**
 * What a row shows, per node shape and per view mode.
 *
 * `NodeBlock` computed `hasFields`, `showsQueryResults`, `showsChildren`,
 * `hasFrameRows`, `isExpandable`, `showsViewControl`, `projected` and `bulletIsRef`
 * in its own body and then branched on all eight in JSX. These rows are that
 * decision, read off the DOM: which sections mount, whether the bullet promises
 * a toggle, and whether the create-child strip is offered.
 *
 * Written before `resolveRowChrome`, unchanged through it.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  commandKey,
  outlineInstanceKey,
  projectedRowKey,
  syncUiPlugins,
  WORKSPACE_ROOT_ID,
} from "@kb/ui-sdk";
import { lockRecords } from "@kb/bundled";
import { SYSTEM_IDS } from "@kb/model";
import type { WireNode } from "@kb/contracts";
import { installDomGlobals, type InstalledDom } from "@kb/ui-test-kit";
import { useGraphStore } from "@/stores/graph.store";
import { useUiStore } from "@/stores/ui.store";
import { resetOutlineStore, rowClosed } from "@/test-support/outline-store";
import { framedAs, viewOptionNodes } from "@/fixtures/view-fields";
import { syncPagePlugins } from "@/test-support/page-plugins";
import { NodeBlock, outlineNodes, useOutlineStore } from "@kb/outline-ui";
import { outlineUiPlugin } from "@/test-support/outline-plugin";
import { collectionsUiPlugin } from "@kb/collections-ui";

const ISO = "2026-08-08T05:00:00.000Z";

function wire(partial: Pick<WireNode, "id" | "text"> & Partial<WireNode>): WireNode {
  return { props: {}, children: [], createdAt: ISO, updatedAt: ISO, ...partial };
}

/** Rows hydrate collapsed; open one so its chrome renders. */
async function expand(nodeId: string) {
  await act(async () => {
    if (rowClosed(nodeId))
      useOutlineStore.getState().toggleCollapse(outlineInstanceKey(nodeId, outlineNodes()));
  });
}

/**
 * One graph covering every chrome case: a leaf, a parent, a fields-only row, a
 * query node, and a frame projected as a table.
 */
function graph(): WireNode[] {
  return [
    wire({ id: WORKSPACE_ROOT_ID, text: "root", children: ["n.parent", "n.query", "n.table"] }),
    wire({ id: "f.status", text: "status" }),
    wire({ id: "n.leaf", text: "Leaf" }),
    wire({ id: "n.parent", text: "Parent", children: ["n.leaf"] }),
    wire({
      id: "n.fields-only",
      text: "Fields only",
      props: { "f.status": [{ t: "str", v: "doing" }] },
    }),
    wire({
      id: "n.query",
      text: "Query",
      props: {
        [SYSTEM_IDS.queryField]: [
          { t: "str", v: '[:find ?id :where [?n :node/id ?id] [(= ?id "n.leaf")]]' },
        ],
      },
    }),
    ...framedAs(wire({ id: "n.table", text: "Table frame", children: ["n.row"] }), "table"),
    ...viewOptionNodes,
    wire({ id: "n.row", text: "Row" }),
  ];
}

describe("row chrome", () => {
  let dom: InstalledDom;
  let container: HTMLDivElement;
  let root: Root;

  beforeAll(() => {
    // A frame's children are shown by the views the outline plugin provides.
    syncPagePlugins([outlineUiPlugin, collectionsUiPlugin]);
    dom = installDomGlobals();
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterAll(() => {
    syncUiPlugins([]);
    delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
    dom.restore();
  });

  beforeEach(() => {
    resetOutlineStore();
    useGraphStore.getState().hydrateFromWire(graph(), 1, "fixtures");
    container = dom.window.document.createElement("div") as unknown as HTMLDivElement;
    dom.window.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function render(nodeId: string, opts: { instanceKey?: string } = {}) {
    await act(async () => {
      root.render(<NodeBlock nodeId={nodeId} depth={0} instanceKey={opts.instanceKey} />);
    });
  }

  const has = (selector: string) => container.querySelector(selector) !== null;
  const toggles = () =>
    container.querySelector("[data-node-id] [data-bullet-kind]")?.getAttribute("title") ===
    `Click to toggle, ${commandKey("click")} to focus`;

  it("a leaf: no children container, no toggle promise", async () => {
    await render("n.leaf");
    expect(has(".children-container")).toBe(false);
    expect(toggles()).toBe(false);
  });

  it("an expanded parent: children, guide line, no ghost row under them, no toolbar", async () => {
    await expand("n.parent");
    await render("n.parent");
    expect(has(".children-container")).toBe(true);
    expect(has('[data-node-id="n.leaf"]')).toBe(true);
    // Enter at the end of the last child adds the next (DESIGN-UI.md → "A ghost row is an add row").
    expect(has('[data-create-child-zone="n.parent"]')).toBe(false);
    expect(has("[data-view-button]")).toBe(false);
    expect(toggles()).toBe(true);
  });

  it("a collapsed parent: the toggle is promised but nothing under it renders", async () => {
    await render("n.parent");
    expect(rowClosed("n.parent")).toBe(true);
    expect(has(".children-container")).toBe(false);
    expect(has('[data-node-id="n.leaf"]')).toBe(false);
    expect(toggles()).toBe(true);
  });

  it("fields alone make a row expandable, and its fields render", async () => {
    await expand("n.fields-only");
    await render("n.fields-only");
    expect(toggles()).toBe(true);
    expect(has('[data-fields-for="n.fields-only"]')).toBe(true);
    expect(has('[data-field-values="f.status"]')).toBe(true);
    // No children: the create-child strip is still offered on a non-reference row.
    expect(has('[data-create-child-zone="n.fields-only"]')).toBe(true);
  });

  it("a query node projects results instead of children", async () => {
    await expand("n.query");
    await render("n.query");
    expect(has('[data-query-results-for="n.query"]')).toBe(true);
    expect(toggles()).toBe(true);
  });

  it.each(["focusin", "pointerdown"])(
    "a locked query opens the extra controls on %s",
    async (event) => {
      const nodes = graph().map((node) =>
        node.id === "n.query"
          ? {
              ...node,
              props: {
                ...node.props,
                [lockRecords.ids.lockField]: [
                  { t: "str" as const, v: JSON.stringify({ holder: "person", parts: ["node"] }) },
                ],
              },
            }
          : node,
      );
      useGraphStore.getState().hydrateFromWire(nodes, 2, "fixtures");
      await expand("n.query");
      await render("n.query");
      expect(has("[data-read-only]")).toBe(true);
      expect(has("[data-query-toggle]")).toBe(false);
      act(() => {
        container.querySelector("[data-node-row]")?.dispatchEvent(new window.Event(event));
      });
      expect(has("[data-query-toggle]")).toBe(true);
      expect(has("[data-view-button]")).toBe(false);
      const more = container.querySelector<HTMLButtonElement>('button[aria-label="1 more"]');
      expect(more).toBeTruthy();
      act(() => more?.click());
      const button = document.querySelector<HTMLButtonElement>(
        '[role="dialog"] [data-view-button]',
      );
      expect(button).toBeTruthy();
      expect(document.activeElement).toBe(button);
      act(() => button?.click());
      expect(has('[data-view-toolbar="n.query"]')).toBe(true);
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      expect(has("[data-view-button]")).toBe(true);
      act(() => useUiStore.setState({ viewToolbars: {} }));
    },
  );

  it("a query node rendered as a reference does not re-run its query", async () => {
    await expand("n.query");
    await render("n.query", { instanceKey: projectedRowKey("n.other", "n.query") });
    expect(has('[data-query-results-for="n.query"]')).toBe(false);
    // …and a reference row is never offered the create-child strip.
    expect(has('[data-create-child-zone="n.query"]')).toBe(false);
  });

  it("a projected frame swaps the child list for the projection, and shows its view control", async () => {
    await expand("n.table");
    await render("n.table");
    expect(has('[data-table-view="true"]')).toBe(true);
    expect(has("[data-view-button]")).toBe(false);
    act(() => {
      container.querySelector("[data-node-row]")?.dispatchEvent(new window.Event("pointerover"));
    });
    expect(has("[data-view-button]")).toBe(true);
    // The nested list is gone, and so is the create-child strip: rows are the
    // projection's business now.
    expect(has('[data-node-block="true"][data-node-id="n.row"]')).toBe(false);
    expect(has('[data-create-child-zone="n.table"]')).toBe(false);
  });

  it("a collapsed projected frame shows no view control — chrome follows the rows", async () => {
    await render("n.table");
    expect(rowClosed("n.table")).toBe(true);
    expect(has("[data-view-button]")).toBe(false);
    expect(has('[data-table-view="true"]')).toBe(false);
  });

  it("a list's row shows its view control once its toolbar is up, to hide it with", async () => {
    await expand("n.parent");
    await render("n.parent");
    expect(has("[data-view-button]")).toBe(false);
    await act(async () => useUiStore.getState().showViewToolbar("n.parent", true));
    expect(has('[data-view-toolbar="n.parent"]')).toBe(true);
    expect(has("[data-view-button]")).toBe(true);
    await act(async () => useUiStore.setState({ viewToolbars: {} }));
    expect(has('[data-view-toolbar="n.parent"]')).toBe(false);
  });

  it("a reference row's bullet takes the dashed ring", async () => {
    await render("n.parent", { instanceKey: projectedRowKey("n.other", "n.parent") });
    expect(has('[data-bullet-ref="true"]')).toBe(true);
  });

  it("an ordinary row's bullet does not", async () => {
    await render("n.parent");
    expect(has('[data-bullet-ref="true"]')).toBe(false);
  });
});
