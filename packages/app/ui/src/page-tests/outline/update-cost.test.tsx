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
 * For the mount times (React in happy-dom, excluding graph hydration), run
 * from packages/app/ui: bun run test update-cost --run --silent=false --reporter=verbose
 *
 * A row render is counted where every row render passes: its chrome
 * (`resolveRowChrome`), keyed by the row's instance.
 */
import { act } from "react";
import { Effect } from "effect";
import { definePlugin } from "@kb/plugin";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { backdropClassAt } from "@kb/appearance-kit";
import { collectionsUiPlugin } from "@kb/collections-ui";
import { OUTLINE_IDS } from "@kb/outline";
import {
  checkRuleOf,
  extensionNodeId,
  isQueryNode,
  present,
  SYSTEM_IDS,
  type PropValue,
} from "@kb/model";
import type { WireNode } from "@kb/contracts";
import {
  outlineInstanceKey,
  referenceCandidates,
  resolveRowChrome,
  resolveVisibleProps,
  syncUiPlugins,
  tagOpeningOf,
  tagRowViewOf,
  WORKSPACE_ROOT_ID,
} from "@kb/ui-sdk";
import type * as Model from "@kb/model";
import type * as KbPlugin from "@kb/plugin";
import type * as UiSdk from "@kb/ui-sdk";
import { installDomGlobals, type InstalledDom } from "@kb/ui-test-kit";
import { framedAs } from "@/fixtures/view-fields";
import { resetOutlineStore, rowKey } from "@/test-support/outline-store";
import { useGraphStore } from "@/stores/graph.store";
import { bundledSeed } from "@kb/bundled";
import { syncPagePlugins } from "@/test-support/page-plugins";
import { FrameViewSlot, outlineNodes, RowPartPoint, useOutlineStore } from "@kb/outline-ui";
import { outlineUiPlugin } from "@/test-support/outline-plugin";

// Count live UI kernel subscriptions to verify per-row views/chips share one
// view-boundary subscription rather than subscribing O(rows) times.
const kernelSubs = vi.hoisted(() => ({ active: 0 }));
vi.mock("@kb/plugin", async (importOriginal) => {
  const actual = await importOriginal<typeof KbPlugin>();
  return {
    ...actual,
    makeKernel: (...args: Parameters<typeof actual.makeKernel>) => {
      const kernel = actual.makeKernel(...args);
      return {
        ...kernel,
        subscribe: (listener: () => void) => {
          kernelSubs.active += 1;
          const unsub = kernel.subscribe(listener);
          return () => {
            kernelSubs.active -= 1;
            unsub();
          };
        },
      };
    },
  };
});

// The `[[` popup asks from inside the kit (`NodeTextHost`), so the mock names the
// module that answers, not the barrel that re-exports it.
vi.mock("../../../../../kit/ui-sdk/src/lib/refs", async (importOriginal) => {
  const actual = await importOriginal<Pick<typeof UiSdk, "referenceCandidates">>();
  return { ...actual, referenceCandidates: vi.fn(actual.referenceCandidates) };
});

vi.mock("@kb/model", async (importOriginal) => {
  const model = await importOriginal<typeof Model>();
  return { ...model, checkRuleOf: vi.fn(model.checkRuleOf) };
});

vi.mock("../../../../../kit/ui-sdk/src/lib/field-visibility", async (importOriginal) => {
  const actual = await importOriginal<Pick<typeof UiSdk, "resolveVisibleProps">>();
  return { ...actual, resolveVisibleProps: vi.fn(actual.resolveVisibleProps) };
});

// Count both kinds of tag lookup at their source, including calls from inside the kit.
vi.mock("../../../../../kit/ui-sdk/src/lib/tag-opening", async (importOriginal) => {
  const actual = await importOriginal<Pick<typeof UiSdk, "tagOpeningOf" | "tagRowViewOf">>();
  return {
    ...actual,
    tagOpeningOf: vi.fn(actual.tagOpeningOf),
    tagRowViewOf: vi.fn(actual.tagRowViewOf),
  };
});

// A row asks for its chrome through the kit's entry, so the mock names the entry.
vi.mock("@kb/ui-sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof UiSdk>();
  return { ...actual, resolveRowChrome: vi.fn(actual.resolveRowChrome) };
});

const ISO = "2026-08-08T05:00:00.000Z";
const CHILDREN = 40;

function wire(
  id: string,
  text: string,
  children: string[] = [],
  props: Record<string, PropValue[]> = {},
): WireNode {
  return { id, text, props, children, createdAt: ISO, updatedAt: ISO };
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

function clearTagLookups() {
  vi.mocked(tagOpeningOf).mockClear();
  vi.mocked(tagRowViewOf).mockClear();
  vi.mocked(checkRuleOf).mockClear();
}

/** The nodes whose rows rendered since the last call, in render order. */
function renderedRows(): string[] {
  const ids = vi.mocked(resolveRowChrome).mock.calls.map(([input]) => input.node.id);
  vi.mocked(resolveRowChrome).mockClear();
  return ids;
}

function Broken(): never {
  throw new Error("broken component");
}

describe("outline update cost", () => {
  let dom: InstalledDom;
  let container: HTMLDivElement;
  let root: Root;
  let mentionWatches: () => string[];
  let mentionSubscriptions: () => string[];

  beforeAll(() => {
    syncPagePlugins([outlineUiPlugin, collectionsUiPlugin]);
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

  it("isolates a failing drawing, child or visibility check while parts come and go", async () => {
    const rows = rowCount();
    const probe = definePlugin({
      name: "row-probe",
      uses: [RowPartPoint.name],
      apply: (ctx) =>
        Effect.gen(function* () {
          const parts = yield* ctx.point(RowPartPoint);
          yield* ctx.contribute(parts, {
            id: "aside",
            value: {
              label: "Aside",
              places: ["before"],
              when: "point",
              atRest: ({ node }) => {
                if (node.id === "n.kid-4") throw new Error("broken visibility");
                return true;
              },
              draw: ({ node }) => {
                if (node.id === "n.kid-1") throw new Error("broken draw");
                if (node.id === "n.kid-2") return <Broken />;
                if (node.id === "n.kid-4") return "Hidden aside";
                return node.id === "n.kid-3" ? "One aside" : null;
              },
            },
          });
        }),
    });
    const row = present(container.querySelector('[data-node-row][data-node-id="n.kid-3"]'), "row");
    expect(row.closest(`[data-kb-point~="${RowPartPoint.name}"]`)).not.toBeNull();
    // This DOM has no viewport. The browser suite covers visibility.
    vi.stubGlobal("IntersectionObserver", undefined);
    try {
      await act(async () => syncPagePlugins([outlineUiPlugin, collectionsUiPlugin, probe]));
      expect(rowCount()).toBe(rows);
      for (const id of ["n.kid-1", "n.kid-4", "n.kid-5"]) {
        const untouched = present(
          container.querySelector('[data-node-row][data-node-id="' + id + '"]'),
          "untouched row",
        );
        expect(untouched.children).toHaveLength(2);
      }
      expect(row.children).toHaveLength(3);
      for (const id of ["n.kid-1", "n.kid-2"]) {
        expect(
          container.querySelector('[data-node-row][data-node-id="' + id + '"] .kb-text-row')
            ?.textContent,
        ).toBeTruthy();
      }
      expect(row.textContent).toContain("One aside");
    } finally {
      vi.unstubAllGlobals();
      await act(async () => syncPagePlugins([outlineUiPlugin, collectionsUiPlugin]));
    }
    expect(row.textContent).not.toContain("One aside");
  });

  it("resolves a row of thirty separate fields once", async () => {
    const { place } = OUTLINE_IDS.layout;
    const fields = Array.from({ length: 30 }, (_, i) =>
      wire("f.cash-" + i, "Cash " + i, [], {
        [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }],
        [place]: [{ t: "ref", v: place + ".after" }],
      }),
    );
    const props: Record<string, PropValue[]> = {};
    for (const field of fields) props[field.id] = [{ t: "str", v: field.text }];
    const row = wire("n.kid-3", "Fares", [], props);
    vi.mocked(resolveVisibleProps).mockClear();
    await act(async () => {
      useGraphStore.getState().applyTx([...fields, row], [], { rev: 2 });
    });
    expect(
      container.querySelectorAll('[data-node-row][data-node-id="n.kid-3"] [data-field-row]'),
    ).toHaveLength(fields.length);
    expect(
      vi.mocked(resolveVisibleProps).mock.calls.filter(([node]) => node.id === row.id),
    ).toHaveLength(1);
  });

  it("bounds the work of mounting and changing a 427-row outline", async () => {
    const size = 427;
    const tag = wire("t.item", "item", [], {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
    });
    const seed = bundledSeed(ISO).filter((node) => !isQueryNode(node));

    async function mount(props: WireNode["props"]) {
      act(() => root.unmount());
      const atRest = kernelSubs.active;
      // One open branch with one child among the siblings. Folding it moves
      // a single row in and out of the tree, whatever the size of the page.
      const rows = Array.from({ length: size }, (_, i) =>
        wire(`n.${i}`, `Row ${i}`, i === 0 ? ["n.1"] : [], props),
      );
      const frame = wire(
        "n.frame",
        "Frame",
        rows.filter((r) => r.id !== "n.1").map((r) => r.id),
      );
      useGraphStore.getState().hydrateFromWire([...seed, tag, frame, ...rows], 1, "fixtures");
      await useOutlineStore.getState().expandAllInScope();
      clearTagLookups();
      vi.mocked(resolveRowChrome).mockClear();
      root = createRoot(container);
      const start = performance.now();
      await act(async () => {
        root.render(<FrameViewSlot frameId={frame.id} depth={0} />);
      });
      const ms = Math.round(performance.now() - start);
      expect(rowCount()).toBe(size);
      expect(renderedRows()).toHaveLength(size);
      const openings = vi.mocked(tagOpeningOf).mock.calls.length;
      const rowViews = vi.mocked(tagRowViewOf).mock.calls.length;
      return {
        ms,
        openings,
        rowViews,
        checks: vi.mocked(checkRuleOf).mock.calls.length,
        subscriptions: kernelSubs.active - atRest,
      };
    }

    const plain = await mount({});
    // Include wrappers outside each marked block as well as the three elements
    // the open branch adds for its children and guide.
    const elements = container.querySelectorAll("*").length;
    const props: WireNode["props"] = { [SYSTEM_IDS.typeField]: [{ t: "ref", v: tag.id }] };
    const tagged = await mount(props);
    // Times are diagnostics under the suite’s generous 60 s timeout. Work counts
    // catch regressions even on a fast machine.
    console.info(
      `427 outline rows: plain ${plain.ms} ms, tagged ${tagged.ms} ms, ${elements} elements on the plain page, ${tagged.subscriptions} subscriptions, ${tagged.openings} opening and ${tagged.rowViews} row-view lookup, ${tagged.checks} checkbox rule lookup`,
    );
    // The suite's initial mount may have already planned untagged rows.
    expect(plain.openings).toBeLessThanOrEqual(1);
    expect(plain.rowViews).toBeLessThanOrEqual(1);
    expect(tagged.openings).toBe(1);
    expect(tagged.rowViews).toBe(1);
    expect(tagged.checks).toBe(1);
    expect(elements).toBeLessThanOrEqual(11 * size + 3);
    expect(plain.subscriptions).toBeLessThanOrEqual(3 * size + 8);
    expect(tagged.subscriptions).toBe(plain.subscriptions);

    clearTagLookups();
    const row = present(
      container.querySelector('[data-node-row][data-node-id="n.3"]'),
      "tagged row",
    );
    await act(async () => {
      row.dispatchEvent(new window.PointerEvent("pointerover", { bubbles: true }));
      row.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    expect(renderedRows()).toEqual([]);
    expect(tagOpeningOf).not.toHaveBeenCalled();
    expect(tagRowViewOf).not.toHaveBeenCalled();
    expect(checkRuleOf).not.toHaveBeenCalled();

    const updated = {
      ...wire("n.3", "Tagged three", [], props),
      updatedAt: "2026-08-09T00:00:00.000Z",
    };
    await act(async () => {
      useGraphStore.getState().applyTx([updated], [], { rev: 2 });
    });
    expect(renderedRows()).toEqual(["n.3"]);
    expect(tagOpeningOf).not.toHaveBeenCalled();
    expect(tagRowViewOf).not.toHaveBeenCalled();
    expect(checkRuleOf).not.toHaveBeenCalled();
    for (const [id, expected] of [
      ["n.3", ["n.3"]],
      ["n.4", ["n.3", "n.4"]],
    ] as const) {
      await act(async () => {
        useOutlineStore.getState().selectNode(id, rowKey(id));
      });
      expect(renderedRows().toSorted()).toEqual(expected);
    }
    for (const expected of [["n.0"], ["n.0", "n.1"]]) {
      await act(async () => {
        useOutlineStore.getState().toggleCollapse(rowKey("n.0"));
      });
      expect(renderedRows()).toEqual(expected);
    }
    expect(tagOpeningOf).not.toHaveBeenCalled();
    expect(tagRowViewOf).not.toHaveBeenCalled();
    expect(checkRuleOf).not.toHaveBeenCalled();

    // Every row depends on its tag, even when another row built the plan.
    await act(async () => {
      useGraphStore
        .getState()
        .applyTx([{ ...tag, text: "Renamed", updatedAt: updated.updatedAt }], [], { rev: 3 });
    });
    expect(tagOpeningOf).toHaveBeenCalledTimes(1);
    expect(tagRowViewOf).toHaveBeenCalledTimes(1);
    expect(checkRuleOf).toHaveBeenCalledTimes(1);
    expect(row.textContent).toContain("Renamed");

    // A new layout and later edits of its rule each reach all rows once.
    const family = present(
      seed.find((node) => node.id === extensionNodeId("outline")),
      "outline",
    );
    const layout = OUTLINE_IDS.layout;
    const rule = wire("layout.tags", "Tags", [], {
      [layout.part]: [{ t: "str", v: "outline.tags" }],
      [layout.place]: [{ t: "ref", v: layout.place + ".under" }],
    });
    const configured = {
      ...family,
      props: { ...family.props, [layout.rows]: [{ t: "ref" as const, v: rule.id }] },
    };
    const moved = {
      ...rule,
      props: { ...rule.props, [layout.place]: [{ t: "ref" as const, v: layout.place + ".right" }] },
    };
    for (const [rev, changes, count] of [
      [4, [configured, rule], 0],
      [5, [moved], size],
    ] as const) {
      clearTagLookups();
      vi.mocked(resolveRowChrome).mockClear();
      await act(async () => useGraphStore.getState().applyTx([...changes], [], { rev }));
      const draws = renderedRows();
      expect(draws).toHaveLength(size);
      expect(new Set(draws).size).toBe(size);
      expect(tagOpeningOf).toHaveBeenCalledTimes(1);
      expect(tagRowViewOf).toHaveBeenCalledTimes(1);
      expect(checkRuleOf).toHaveBeenCalledTimes(1);
      expect(container.querySelectorAll("[data-node-trailing] [data-tag-chip]")).toHaveLength(
        count,
      );
    }
  });

  it("resolves tagOpeningOf once per tagged row and bounds subscriptions in a tagged table", async () => {
    const untagged = Array.from({ length: CHILDREN }, (_, i) => wire(`n.utbl-${i}`, `Row ${i}`));
    const [untaggedFrame, untaggedViewNode] = framedAs(
      wire(
        "n.untagged-table",
        "Untagged table",
        untagged.map((k) => k.id),
      ),
      "table",
      { [SYSTEM_IDS.viewPagesizeField]: [{ t: "num", v: CHILDREN }] },
    );
    const tag = wire("t.item", "item", [], {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
    });
    const tagged = Array.from({ length: CHILDREN }, (_, i) =>
      wire(`n.tbl-${i}`, `Row ${i}`, [], {
        [SYSTEM_IDS.typeField]: [{ t: "ref", v: tag.id }],
      }),
    );
    const [tableFrame, tableViewNode] = framedAs(
      wire(
        "n.tagged-table",
        "Tagged table",
        tagged.map((k) => k.id),
      ),
      "table",
      { [SYSTEM_IDS.viewPagesizeField]: [{ t: "num", v: CHILDREN }] },
    );
    const seed = bundledSeed(ISO).filter((node) => !isQueryNode(node));

    await act(async () => {
      root.unmount();
    });
    const subsAtRest = kernelSubs.active;
    useGraphStore
      .getState()
      .hydrateFromWire([...seed, untaggedFrame, untaggedViewNode, ...untagged], 1, "fixtures");
    root = createRoot(container);
    await act(async () => {
      root.render(<FrameViewSlot frameId={untaggedFrame.id} depth={0} />);
    });
    const untaggedSubs = kernelSubs.active - subsAtRest;

    await act(async () => {
      root.unmount();
    });
    useGraphStore
      .getState()
      .hydrateFromWire([...seed, tag, tableFrame, tableViewNode, ...tagged], 1, "fixtures");
    vi.mocked(tagOpeningOf).mockClear();
    vi.mocked(resolveRowChrome).mockClear();
    root = createRoot(container);
    await act(async () => {
      root.render(<FrameViewSlot frameId={tableFrame.id} depth={0} />);
    });

    expect(container.querySelectorAll('[data-node-row="true"]')).toHaveLength(CHILDREN);
    // Table rows do not pre-resolve a row opening, so each tagged row resolves
    // `tagOpeningOf` once via `useContributions(ViewPoint)` (+1 listener per tagged row,
    // 0 for untagged rows).
    expect(kernelSubs.active - subsAtRest).toBe(untaggedSubs + CHILDREN);
    expect(vi.mocked(tagOpeningOf)).toHaveBeenCalledTimes(CHILDREN);

    const subsBeforeUpdate = kernelSubs.active;
    const updated = {
      ...wire("n.tbl-5", "Row five", [], {
        [SYSTEM_IDS.typeField]: [{ t: "ref", v: tag.id }],
      }),
      updatedAt: "2026-08-09T00:00:00.000Z",
    };
    await act(async () => {
      useGraphStore.getState().applyTx([updated], [], { rev: 2 });
    });
    expect(container.textContent).toContain("Row five");
    expect(kernelSubs.active).toBe(subsBeforeUpdate);
  });
});
