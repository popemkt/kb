import {
  applyViewFilters,
  fieldContextOf,
  flattenBoardOrder,
  frameViewOf,
  getViewConfig,
  groupChildrenForBoard,
  type NodeMap,
  type OutlineNode,
  providedFrameViews,
  projectedRowKey,
  type SchemaIndex,
  schemaOf,
  schemaOfGraph,
  syncUiPlugins,
} from "@kb/ui-sdk";
import { createElement, act } from "react";
import { createRoot } from "react-dom/client";
import { installDomGlobals } from "@kb/ui-test-kit";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lockRecords } from "@kb/bundled";
import { defaultViewIdOf, present, viewOptionOf, SYSTEM_IDS } from "@kb/model";
import { mutations } from "@/actions/mutations";
import { fixtureGraph } from "@/api/fixture-graph";
import { framedAs, viewFieldNodes, type FrameViewName } from "@/fixtures/view-fields";
import { useDebugFieldsStore } from "@/stores/debug-fields.store";
import { useWorkspaceStore } from "@/stores/workspace.store";
import { useGraphStore } from "@/stores/graph.store";
import { pageCommandApi, pageCommandTarget } from "@/stores/page-commands";
import { usePrefsStore } from "@/stores/prefs.store";
import { useUiStore } from "@/stores/ui.store";
import type { WireNode } from "@kb/contracts";
import { type FrameViewKey, OutlineListView, paramsFrom, parseViewFilterEdn } from "@kb/views";
import { Result } from "effect";
import { syncPagePlugins } from "@/test-support/page-plugins";
import {
  collectVisibleInstances,
  frameFieldCandidates,
  outlineFrameSubject,
  outlineNodes,
  outlineSource,
  ViewToolbar,
  ZoomedRootHeader,
} from "@kb/outline-ui";
import { outlineUiPlugin } from "@/test-support/outline-plugin";
import { CollectionBoardView, CollectionCardsView } from "@kb/collections";
import { BoardCardsView, collectionsUiPlugin } from "@kb/collections-ui";

/** These views draw no row's children, so the host's are never asked for. */
const NoRowChildren = () => null;

// The outline runs as the app boots it: its frame views provided, and the
// store's row walk wired to them.
beforeAll(() => syncPagePlugins([outlineUiPlugin, collectionsUiPlugin]));
afterAll(() => syncUiPlugins([]));

/** The frame views provided, as the outline's hosts resolve against them. */
function frameViewKeys() {
  return providedFrameViews().map(({ key }) => key);
}

/** frame1's view as its host resolves it (`frameViewOf`): board or cards, with the settings it reads. */
function columnsView() {
  const nodes = outlineNodes();
  const view = frameViewOf(
    nodes.get("frame1"),
    schemaOf(useGraphStore.getState()),
    frameViewKeys(),
  );
  if (view === null) throw new Error("no frame view is provided");
  const { key, params } = view;
  if (key === CollectionCardsView)
    return {
      key: CollectionCardsView,
      params: Result.getOrThrow(paramsFrom(CollectionCardsView, params)),
    };
  if (key === CollectionBoardView)
    return {
      key: CollectionBoardView,
      params: Result.getOrThrow(paramsFrom(CollectionBoardView, params)),
    };
  throw new Error(`frame1 is shown in ${key.id}, not in columns`);
}

/** The view frame1's default view node names now. */
function viewOf(): string | null {
  const nodes = outlineNodes();
  return viewOptionOf(nodes.get(defaultViewIdOf(nodes.get("frame1")) ?? ""));
}

/** The one constructor, over an unscoped graph: the whole map is the schema. */
function schemaFor(nodes: NodeMap): SchemaIndex {
  return schemaOfGraph(nodes);
}

const FRAME1: WireNode = {
  id: "frame1",
  text: "Board Frame",
  props: {},
  children: ["c1", "c2", "c3"],
  createdAt: "",
  updatedAt: "",
};
const GROUPED = { [SYSTEM_IDS.viewGroupField]: [{ t: "ref" as const, v: "f_status" }] };

/** The mock graph with frame1 shown as `view`, its view node carrying `settings`. */
function withFrame1(view: FrameViewName, settings: WireNode["props"]): WireNode[] {
  const shown = framedAs(FRAME1, view, settings);
  return mockWire
    .filter((n) => n.id !== shown[1].id)
    .flatMap((n) => (n.id === FRAME1.id ? shown : [n]));
}

const mockWire: WireNode[] = [
  ...viewFieldNodes,
  ...framedAs(FRAME1, "board", GROUPED),
  {
    id: "c1",
    text: "Alpha",
    props: {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: "tag_todo" }],
      f_status: [{ t: "str", v: "doing" }],
    },
    children: [],
    createdAt: "",
    updatedAt: "",
  },
  {
    id: "c2",
    text: "Beta",
    props: {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: "tag_todo" }],
      f_status: [{ t: "str", v: "done" }],
    },
    children: [],
    createdAt: "",
    updatedAt: "",
  },
  {
    id: "c3",
    text: "Gamma",
    props: {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: "tag_todo" }],
    },
    children: [],
    createdAt: "",
    updatedAt: "",
  },
  {
    id: "tag_todo",
    text: "todo",
    props: {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
      [SYSTEM_IDS.fieldsField]: [{ t: "ref", v: "f_status" }],
    },
    children: [],
    createdAt: "",
    updatedAt: "",
  },
  {
    id: "f_status",
    text: "status",
    props: {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }],
    },
    children: [],
    createdAt: "",
    updatedAt: "",
  },
];

/** The head of the page of `node`, shown in `view`. */
const headOf = (node: OutlineNode, view: FrameViewKey) =>
  renderToStaticMarkup(createElement(ZoomedRootHeader, { node, view }));

describe("W7.1 BoardCardsView + toolbar", () => {
  beforeEach(() => {
    useGraphStore.getState().hydrateFromWire(mockWire, 1, "fixtures");
    useUiStore.setState({ viewToolbars: {}, toasts: [] });
  });

  afterEach(() => {
    useGraphStore.getState().hydrateFromWire(fixtureGraph.nodes, fixtureGraph.rev, "fixtures");
  });

  it("a page's title line holds its view control, quiet on a list until the head is pointed at", () => {
    const nodes = outlineNodes();
    const frame = present(nodes.get("frame1"), "frame1");
    expect(frameViewOf(frame, schemaFor(nodes), frameViewKeys())?.key).toBe(CollectionBoardView);
    // A frame that names no view node is shown as a list.
    for (const [html, mode] of [
      [headOf(frame, CollectionBoardView), "board"],
      [headOf({ ...frame, props: {} }, OutlineListView), "list"],
    ] as const) {
      expect(html).toContain('data-zoomed-root-header="true"');
      expect(html).toContain(`data-active-mode="${mode}"`);
      expect(/kb-hidden[^"]*group-hover\/header:kb-shown/.test(html)).toBe(mode === "list");
      // The toolbar stands over the page's rows, not in its head.
      expect(html).not.toContain("data-view-toolbar");
    }
  });

  it("board groups by view.group field with No status column", () => {
    const html = renderToStaticMarkup(
      createElement(BoardCardsView, {
        frame: outlineFrameSubject(
          { RowChildren: NoRowChildren, frameId: "frame1", isQuerySource: false, depth: 0 },
          1,
        ),
        view: columnsView(),
        nodes: outlineNodes(),
        context: fieldContextOf(outlineSource()),
        widthPref: "full",
      }),
    );
    expect(html).toContain('data-view-mode="board"');
    expect(html).toContain("doing");
    expect(html).toContain("done");
    expect(html).toContain("No status");
    expect(html).toContain("Alpha");
    expect(html).toContain("Gamma");
    expect(html).toContain('data-view-card="true"');
    expect(html).toContain("node-row");
  });

  it("offers dragging a card only when the grouping value can change", () => {
    for (const locked of [true, false]) {
      useGraphStore.getState().hydrateFromWire(
        mockWire.map((n) =>
          n.id === "c1" && locked
            ? {
                ...n,
                props: {
                  ...n.props,
                  [lockRecords.ids.lockField]: [
                    {
                      t: "str" as const,
                      v: JSON.stringify({
                        holder: "person",
                        parts: ["values"],
                        fields: ["f_status"],
                      }),
                    },
                  ],
                },
              }
            : n,
        ),
        2,
        "fixtures",
      );
      const html = renderToStaticMarkup(
        createElement(BoardCardsView, {
          frame: outlineFrameSubject(
            { RowChildren: NoRowChildren, frameId: "frame1", isQuerySource: false, depth: 0 },
            1,
          ),
          view: columnsView(),
          nodes: outlineNodes(),
          context: fieldContextOf(outlineSource()),
          widthPref: "full",
        }),
      );

      const card = html.match(/<div [^>]*data-view-card="true"[^>]*data-node-id="c1"[^>]*>/)?.[0];
      expect(card).toContain('draggable="' + String(!locked) + '"');
    }
  });

  it("cards mode renders ungrouped CSS grid (no board columns)", () => {
    // The view is the frame's own, resolved the way its host resolves it.
    useGraphStore.getState().hydrateFromWire(withFrame1("cards", GROUPED), 3, "fixtures");
    const html = renderToStaticMarkup(
      createElement(BoardCardsView, {
        frame: outlineFrameSubject(
          { RowChildren: NoRowChildren, frameId: "frame1", isQuerySource: false, depth: 0 },
          1,
        ),
        view: columnsView(),
        nodes: outlineNodes(),
        context: fieldContextOf(outlineSource()),
      }),
    );
    expect(html).toContain('data-view-mode="cards"');
    expect(html).toContain('data-cards-grid="true"');
    expect(html).not.toContain("No status");
    expect(html).toContain("Alpha");
    expect(html).toContain("Beta");
    // A card's fields are the outline's value stack: one per field, one slot
    // per value, and the one empty slot for a card that holds none.
    expect(html.match(/data-field-values="f_status"/g)?.length).toBe(3);
    expect(html.match(/data-field-value="true"/g)?.length).toBe(2);
    expect(html).toContain('aria-label="Remove this value"');
  });

  it("board drag unsets ALL group values then sets one; children[] untouched", async () => {
    const multi = mockWire.map((n) =>
      n.id === "c1"
        ? {
            ...n,
            props: {
              ...n.props,
              f_status: [
                { t: "str" as const, v: "doing" },
                { t: "str" as const, v: "blocked" },
              ],
            },
          }
        : n,
    );
    useGraphStore.getState().hydrateFromWire(multi, 3, "fixtures");
    const before = [...present(outlineNodes().get("frame1"), "frame1").children];
    await mutations.moveToGroup("c1", "f_status", { t: "str", v: "done" });
    const after = outlineNodes();
    const c1 = present(after.get("c1"), "c1");
    expect(c1.props.f_status).toEqual([{ t: "str", v: "done" }]);
    expect(present(after.get("frame1"), "frame1").children).toEqual(before);
  });

  it("query-source board uses ref:row instance keys", () => {
    const html = renderToStaticMarkup(
      createElement(BoardCardsView, {
        frame: outlineFrameSubject(
          {
            RowChildren: NoRowChildren,
            frameId: "frame1",
            rowIds: ["c1", "c2"],
            isQuerySource: true,
            depth: 0,
          },
          1,
        ),
        view: columnsView(),
        nodes: outlineNodes(),
        context: fieldContextOf(outlineSource()),
        widthPref: "full",
      }),
    );
    expect(html).toContain(`data-instance-key="${projectedRowKey("frame1", "c1")}"`);
    expect(html).toContain(`data-instance-key="${projectedRowKey("frame1", "c2")}"`);
  });

  it("setFrameView board/cards persists on the frame's view node", async () => {
    await mutations.setFrameView("frame1", CollectionCardsView);
    expect(viewOf()).toBe(CollectionCardsView.option);
    await mutations.setFrameView("frame1", CollectionBoardView);
    expect(viewOf()).toBe(CollectionBoardView.option);
    // The group setting the view node held is kept across the switch.
    expect(columnsView().params).toMatchObject({ groupFieldId: "f_status" });
  });

  it("collectVisibleInstances board column order matches flattenBoardOrder", () => {
    const nodes = outlineNodes();
    const frame = present(nodes.get("frame1"), "frame1");
    const kids = frame.children.map((id) => present(nodes.get(id), id));
    const cols = groupChildrenForBoard(kids, "f_status", schemaFor(nodes));
    const expected = flattenBoardOrder(cols).map((n) => n.id);
    useGraphStore.getState().zoomTo("frame1");
    const visible = collectVisibleInstances("frame1", {
      nodes,
      schema: schemaFor(nodes),
      run: null,
      views: frameViewKeys(),
      chain: [],
      pages: {},
      expansion: new Set(),
      references: new Set(),
      details: {},
      days: {},
      today: "2026-11-14",
    });
    // zoomed root itself + projected cards in board order
    const projected = visible.filter((v) => v.nodeId !== "frame1").map((v) => v.nodeId);
    expect(projected).toEqual(expected);
    expect(expected[0]).toBe("c1"); // doing
    expect(expected).toContain("c3"); // empty column last
  });

  it("the view settings' fields lead with the projected rows' tag fields", () => {
    const nodes = outlineNodes();
    const opts = frameFieldCandidates("frame1", nodes, schemaFor(nodes));
    expect(opts[0]?.id).toBe("f_status");
  });

  it("list/table filter smoke: text + eq filters apply", () => {
    const nodes = outlineNodes();
    const kids = ["c1", "c2", "c3"].map((id) => present(nodes.get(id), id));
    const textF = present(parseViewFilterEdn('{:text "Alph"}'), "text filter");
    const eqF = present(parseViewFilterEdn('{:field f_status :eq "done"}'), "eq filter");
    expect(applyViewFilters(kids, [textF], schemaFor(nodes)).map((n) => n.id)).toEqual(["c1"]);
    expect(applyViewFilters(kids, [eqF], schemaFor(nodes)).map((n) => n.id)).toEqual(["c2"]);
    const cfg = getViewConfig({
      [SYSTEM_IDS.viewFilterField]: [{ t: "str", v: '{:field f_status :eq "doing"}' }],
    });
    expect(cfg.filters).toHaveLength(1);
    expect(applyViewFilters(kids, cfg.filters, schemaFor(nodes)).map((n) => n.id)).toEqual(["c1"]);
  });
});

describe("Filter…", () => {
  beforeEach(() => {
    useGraphStore.getState().hydrateFromWire(mockWire, 1, "fixtures");
    useUiStore.setState({ viewToolbars: {}, toasts: [] });
  });

  it("shows the frame's view toolbar", async () => {
    const { runCommand } = await import("@/lib/commands");
    useGraphStore.getState().zoomTo("frame1");
    await runCommand(SYSTEM_IDS.cmdViewFilter, {
      target: pageCommandTarget(),
      outline: pageCommandApi(),
      prefs: usePrefsStore.getState(),
      ui: useUiStore.getState(),
      debugFields: useDebugFieldsStore.getState(),
      workspace: useWorkspaceStore.getState(),
      palette: { close: () => {}, openStep: () => {} },
      writes: mutations,
    });
    expect(useUiStore.getState().viewToolbars).toEqual({ frame1: true });
  });
});

/** frame1's view node's props now. */
function viewNodeProps(): WireNode["props"] {
  const nodes = outlineNodes();
  return present(nodes.get(defaultViewIdOf(nodes.get("frame1")) ?? ""), "view node").props;
}

describe("a board's groups (DESIGN-UI.md → Groups)", () => {
  beforeEach(() => {
    useGraphStore.getState().hydrateFromWire(mockWire, 1, "fixtures");
  });

  afterEach(() => {
    useGraphStore.getState().hydrateFromWire(fixtureGraph.nodes, fixtureGraph.rev, "fixtures");
  });

  const board = () =>
    createElement(BoardCardsView, {
      frame: outlineFrameSubject(
        { RowChildren: NoRowChildren, frameId: "frame1", isQuerySource: false, depth: 0 },
        1,
      ),
      view: columnsView(),
      nodes: outlineNodes(),
      context: fieldContextOf(outlineSource()),
      widthPref: "full",
    });

  it("a header is the button that folds its group, written to the view node", async () => {
    const { Window } = await import("happy-dom");
    const win = new Window({ url: "https://kb.test/" });
    const g = globalThis as typeof globalThis & { window: Window; document: Document };
    const prev = { window: g.window, document: g.document, ResizeObserver: g.ResizeObserver };
    g.window = win as unknown as Window & typeof globalThis.window;
    g.document = win.document as unknown as Document;
    // The board measures its scroller's edges (`useEdgeFade`).
    g.ResizeObserver = win.ResizeObserver;
    const host = win.document.createElement("div");
    win.document.body.appendChild(host);
    const root = createRoot(host as unknown as Element);
    try {
      await act(async () => root.render(board()));
      const header = () =>
        present(
          host.querySelector('[data-board-column="str:doing"] [data-group-header="true"]'),
          "doing's header",
        );
      expect(header().tagName).toBe("BUTTON");
      expect(header().getAttribute("aria-expanded")).toBe("true");
      expect(header().getAttribute("aria-label")).toBe("doing, 1 row");

      await act(async () => (header() as unknown as HTMLElement).click());
      await vi.waitFor(() =>
        expect(viewNodeProps()[SYSTEM_IDS.viewCollapsedField]).toEqual([
          { t: "str", v: "str:doing" },
        ]),
      );

      await act(async () => root.render(board()));
      const column = present(host.querySelector('[data-board-column="str:doing"]'), "doing");
      expect(column.getAttribute("data-collapsed")).toBe("true");
      expect(column.querySelector('[data-view-card="true"]')).toBeNull();
      expect(header().getAttribute("aria-expanded")).toBe("false");
      expect(header().querySelector('[data-group-count="true"]')?.textContent).toBe("1");

      await act(async () => (header() as unknown as HTMLElement).click());
      await vi.waitFor(() =>
        expect(viewNodeProps()[SYSTEM_IDS.viewCollapsedField] ?? []).toEqual([]),
      );
    } finally {
      await act(async () => root.unmount());
      g.window = prev.window;
      g.document = prev.document;
      g.ResizeObserver = prev.ResizeObserver;
    }
  });

  it("the toolbar offers to hide empty groups, and hiding drops No status", async () => {
    useUiStore.setState({ viewToolbars: { frame1: true } });
    const dom = installDomGlobals();
    const root = createRoot(document.body.appendChild(document.createElement("div")));
    try {
      await act(async () =>
        root.render(createElement(ViewToolbar, { frameId: "frame1", depth: 0 })),
      );
      await vi.waitFor(() =>
        expect(
          document.querySelector('[aria-label="Hide empty groups"]')?.getAttribute("aria-pressed"),
        ).toBe("false"),
      );
    } finally {
      act(() => root.unmount());
      dom.restore();
    }

    // Every row holds a status, so "No status" is empty, and hiding drops it.
    const hiding = withFrame1("board", {
      ...GROUPED,
      [SYSTEM_IDS.viewHideEmptyField]: [{ t: "bool", v: true }],
    }).map((n) =>
      n.id === "c3"
        ? { ...n, props: { ...n.props, f_status: [{ t: "str" as const, v: "done" }] } }
        : n,
    );
    useGraphStore.getState().hydrateFromWire(hiding, 2, "fixtures");
    const html = renderToStaticMarkup(board());
    expect(html).not.toContain("No status");
    expect(html).toContain('data-board-column="str:done"');
  });
});
