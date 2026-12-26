/**
 * What a graph update costs the outline: work proportional to what changed,
 * not to how many rows are on screen.
 *
 * - A one-node change re-renders that node's row, not every row: rows read
 *   the graph through `useGraphRead` (`stores/graph-read.ts`, over the kit's
 *   `lib/graph-read`).
 * - Expanding or collapsing re-renders the toggled row and mounts or unmounts
 *   its subtree; its siblings stay as they were.
 * - A row added renders with its parent, and one row more: the one it moves
 *   below what a page's backdrop reaches (`backdropClassAt`).
 * - Moving the selection re-renders the two rows it moves between.
 * - No row asks for `[[` candidates while no popup is open.
 *
 * A row render is counted where every row render passes: its chrome
 * (`resolveRowChrome`), keyed by the row's instance.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { backdropClassAt } from "@kb/appearance-kit";
import { isQueryNode, present } from "@kb/model";
import type { WireNode } from "@kb/contracts";
import {
  outlineInstanceKey,
  referenceCandidates,
  resolveRowChrome,
  syncUiPlugins,
  WORKSPACE_ROOT_ID,
} from "@kb/ui-sdk";
import type * as UiSdk from "@kb/ui-sdk";
import { installDomGlobals, type InstalledDom } from "@kb/ui-test-kit";
import { resetOutlineStore, rowKey } from "@/test-support/outline-store";
import { useGraphStore } from "@/stores/graph.store";
import { bundledSeed } from "@kb/bundled";
import { syncPagePlugins } from "@/test-support/page-plugins";
import { FrameViewSlot, outlineNodes, useOutlineStore } from "@kb/outline-ui";
import { outlineUiPlugin } from "@/test-support/outline-plugin";

// The `[[` popup asks from inside the kit (`NodeTextHost`), so the mock names the
// module that answers, not the barrel that re-exports it.
vi.mock("../../../../../kit/ui-sdk/src/lib/refs", async (importOriginal) => {
  const actual = await importOriginal<Pick<typeof UiSdk, "referenceCandidates">>();
  return { ...actual, referenceCandidates: vi.fn(actual.referenceCandidates) };
});

// A row asks for its chrome through the kit's entry, so the mock names the entry.
vi.mock("@kb/ui-sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof UiSdk>();
  return { ...actual, resolveRowChrome: vi.fn(actual.resolveRowChrome) };
});

const ISO = "2026-08-08T05:00:00.000Z";
const CHILDREN = 40;

function wire(id: string, text: string, children: string[] = []): WireNode {
  return { id, text, props: {}, children, createdAt: ISO, updatedAt: ISO };
}

/**
 * One parent with many children, a few other roots, and one `[[` row. The
 * seed's query nodes are left out: their results are a live subscription
 * that answers after the render, and re-run on every transaction by design,
 * which is not the row cost measured here.
 */
function graph(): WireNode[] {
  const kids = Array.from({ length: CHILDREN }, (_, i) => wire(`n.kid-${i}`, `Kid ${i}`));
  return [
    ...bundledSeed(ISO).filter((node) => !isQueryNode(node)),
    wire(
      "n.parent",
      "Parent",
      kids.map((k) => k.id),
    ),
    ...kids,
    wire("n.other", "Other root [[n.other]]"),
    wire("n.typing", "[["),
  ];
}

/** The nodes whose rows rendered since the last call, in render order. */
function renderedRows(): string[] {
  const ids = vi.mocked(resolveRowChrome).mock.calls.map(([input]) => input.node.id);
  vi.mocked(resolveRowChrome).mockClear();
  return ids;
}

describe("outline update cost", () => {
  let dom: InstalledDom;
  let container: HTMLDivElement;
  let root: Root;
  let mentionWatches: () => string[];
  let mentionSubscriptions: () => string[];

  beforeAll(() => {
    syncPagePlugins([outlineUiPlugin]);
    dom = installDomGlobals();
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterAll(() => {
    delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
    dom.restore();
    syncUiPlugins([]);
  });

  beforeEach(async () => {
    resetOutlineStore();
    useGraphStore.getState().hydrateFromWire(graph(), 1, "fixtures");
    const queries = present(useGraphStore.getState().queries, "graph queries");
    const watch = vi.spyOn(queries, "watch");
    const subscribeTo = vi.spyOn(queries, "subscribeTo");
    mentionWatches = () =>
      watch.mock.calls.map(([edn]) => edn).filter((edn) => edn.includes(":node/mentions"));
    mentionSubscriptions = () =>
      subscribeTo.mock.calls.map(([edn]) => edn).filter((edn) => edn.includes(":node/mentions"));
    await useOutlineStore.getState().expandAllInScope();
    container = dom.window.document.createElement("div") as unknown as HTMLDivElement;
    dom.window.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
    await act(async () => {
      root.render(<FrameViewSlot frameId={WORKSPACE_ROOT_ID} depth={0} />);
    });
    vi.mocked(referenceCandidates).mockClear();
    vi.mocked(resolveRowChrome).mockClear();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function rowCount(): number {
    return container.querySelectorAll('[data-node-row="true"]').length;
  }

  it("renders every row of the expanded outline", () => {
    expect(rowCount()).toBe(useOutlineStore.getState().getVisibleNodes().length);
    expect(rowCount()).toBeGreaterThan(CHILDREN);
  });

  it("re-renders only the row of the node a transaction changed", async () => {
    const changed = { ...wire("n.kid-3", "Kid three"), updatedAt: "2026-08-09T00:00:00.000Z" };
    await act(async () => {
      useGraphStore.getState().applyTx([changed], [], { rev: 2 });
    });
    expect(container.textContent).toContain("Kid three");
    expect(new Set(renderedRows())).toEqual(new Set(["n.kid-3"]));
  });

  it("asks no mention query for the displayed rows", async () => {
    // A row draws no reference count (DESIGN-UI.md → References), so a
    // screen of rows watches nothing on the mention relation.
    expect(rowCount()).toBeGreaterThan(CHILDREN);
    expect(mentionWatches()).toEqual([]);
    expect(mentionSubscriptions()).toEqual([]);
  });

  it("re-renders only the row whose text gains a mention, not its target's", async () => {
    const changed = wire("n.kid-3", "See [[n.other|Other root]]");
    await act(async () => {
      useGraphStore.getState().applyTx([changed], [], { rev: 2 });
    });
    expect(new Set(renderedRows())).toEqual(new Set(["n.kid-3"]));
    expect(mentionWatches()).toEqual([]);
  });

  it("re-renders only the toggled row when a node collapses or expands", async () => {
    await act(async () => {
      useOutlineStore.getState().toggleCollapse(rowKey("n.parent"));
    });
    expect(rowCount()).toBe(useOutlineStore.getState().getVisibleNodes().length);
    expect(renderedRows()).toEqual(["n.parent"]);

    await act(async () => {
      useOutlineStore.getState().toggleCollapse(rowKey("n.parent"));
    });
    // The parent, and the children it mounts — nothing beside it.
    const rendered = renderedRows();
    expect(rendered.filter((id) => !id.startsWith("n.kid-"))).toEqual(["n.parent"]);
    expect(rendered).toHaveLength(CHILDREN + 1);
  });

  it("renders the row added, its parent, and the row it moves clear of a page's backdrop", async () => {
    const reached = Array.from({ length: CHILDREN }, (_, at) => at).findIndex(
      (at) => backdropClassAt(at) !== undefined,
    );
    const clear = () =>
      [...container.querySelectorAll(".kb-clear-of-backdrop")].map((el) =>
        el.getAttribute("data-node-id"),
      );
    const kids = Array.from({ length: CHILDREN }, (_, i) => `n.kid-${i}`);
    expect(clear()).toEqual(kids.slice(reached));

    const grown = [...kids.slice(0, 4), "n.kid-new", ...kids.slice(4)];
    await act(async () => {
      useGraphStore
        .getState()
        .applyTx([wire("n.kid-new", "New"), wire("n.parent", "Parent", grown)], [], { rev: 2 });
    });
    expect(clear()).toEqual(grown.slice(reached));
    expect(new Set(renderedRows())).toEqual(
      new Set(["n.parent", "n.kid-new", present(grown[reached], "the row that crosses")]),
    );
  });

  it("re-renders only the rows the selection moves between", async () => {
    const nodes = outlineNodes();
    await act(async () => {
      useOutlineStore.getState().selectNode("n.kid-1", outlineInstanceKey("n.kid-1", nodes));
    });
    expect(renderedRows()).toEqual(["n.kid-1"]);
    await act(async () => {
      useOutlineStore.getState().selectNode("n.kid-2", outlineInstanceKey("n.kid-2", nodes));
    });
    expect(new Set(renderedRows())).toEqual(new Set(["n.kid-1", "n.kid-2"]));
  });

  it("asks for no `[[` candidates while no popup is open", async () => {
    const changed = { ...wire("n.kid-3", "Kid three"), updatedAt: "2026-08-09T00:00:00.000Z" };
    await act(async () => {
      useGraphStore.getState().applyTx([changed], [], { rev: 2 });
    });
    expect(container.textContent).toContain("Kid three");
    expect(referenceCandidates).not.toHaveBeenCalled();

    // The popup opening is what asks: the test is not blind to the call.
    const key = outlineInstanceKey("n.typing", outlineNodes());
    await act(async () => {
      useOutlineStore.getState().activateNode("n.typing", 2, key);
    });
    expect(referenceCandidates).toHaveBeenCalled();
  });
});
