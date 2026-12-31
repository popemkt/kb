import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultViewIdOf, present, viewOptionOf, SYSTEM_IDS } from "@kb/model";
import { mutations } from "@/actions/mutations";
import { fixtureGraph } from "@/api/fixture-graph";
import { lockRecords } from "@kb/bundled";
import { framedAs, viewFieldNodes } from "@/fixtures/view-fields";
import {
  fieldContextOf,
  frameConfigOf,
  providedFrameViews,
  getViewConfig,
  outlineInstanceKey,
  schemaOf,
  syncUiPlugins,
} from "@kb/ui-sdk";
import { OutlineListView, paramsFrom } from "@kb/views";
import { Result } from "effect";
import { Window } from "happy-dom";
import { useGraphStore } from "@/stores/graph.store";
import { usePrefsStore } from "@/stores/prefs.store";
import { useUiStore } from "@/stores/ui.store";
import type { WireNode } from "@kb/contracts";
import { installDomGlobals } from "@kb/ui-test-kit";
import { syncPagePlugins } from "@/test-support/page-plugins";
import {
  outlineFrameSubject,
  outlineNodes,
  outlineSource,
  useOutlineStore,
  ViewToolbar,
} from "@kb/outline-ui";
import { outlineUiPlugin } from "@/test-support/outline-plugin";
import { CollectionTableView } from "@kb/collections";
import { collectionsUiPlugin, TableView } from "@kb/collections-ui";

/** These views draw no row's children, so the host's are never asked for. */
const NoRowChildren = () => null;

// The outline runs as the app boots it: its frame views provided, and the
// store's row walk wired to them.
beforeAll(() => syncPagePlugins([outlineUiPlugin, collectionsUiPlugin]));
afterAll(() => syncUiPlugins([]));

const mockWireNodes: WireNode[] = [
  ...viewFieldNodes,
  {
    id: "frame1",
    text: "Frame Node",
    props: {},
    children: ["child1", "child2"],
    createdAt: "",
    updatedAt: "",
  },
  {
    id: "child1",
    text: "Banana Task",
    props: {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: "tag_todo" }],
      f_status: [{ t: "str", v: "done" }],
      f_score: [{ t: "num", v: 10 }],
    },
    children: [],
    createdAt: "",
    updatedAt: "",
  },
  {
    id: "child2",
    text: "Apple Task",
    props: {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: "tag_todo" }],
      f_status: [{ t: "str", v: "in progress" }],
      f_score: [{ t: "num", v: 50 }],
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
      [SYSTEM_IDS.fieldsField]: [
        { t: "ref", v: "f_status" },
        { t: "ref", v: "f_score" },
      ],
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
  {
    id: "f_score",
    text: "score",
    props: {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }],
    },
    children: [],
    createdAt: "",
    updatedAt: "",
  },
];

/** A node that is its text and what is under it. */
const plain = (id: string, text: string, children: string[] = []): WireNode => ({
  id,
  text,
  props: {},
  children,
  createdAt: "",
  updatedAt: "",
});

/** The settings the table reads, decoded from frame1 the way its host decodes them. */
function tableSettings() {
  return Result.getOrThrow(
    paramsFrom(
      CollectionTableView,
      frameConfigOf(
        outlineNodes().get("frame1"),
        schemaOf(useGraphStore.getState()),
        providedFrameViews().map((view) => view.key),
      ),
    ),
  );
}

function getStoreNodes() {
  return outlineNodes();
}

describe("W7 TableView & ViewToolbar", () => {
  beforeEach(() => {
    useGraphStore.getState().hydrateFromWire(mockWireNodes, 1, "fixtures");
    usePrefsStore.getState().setWidth("centered");
  });

  afterEach(() => {
    useUiStore.setState({ viewToolbars: {} });
    useGraphStore.getState().hydrateFromWire(fixtureGraph.nodes, fixtureGraph.rev, "fixtures");
    usePrefsStore.getState().setWidth("centered");
  });

  it("ViewToolbar mode switch mutation updates frame node view.mode prop", async () => {
    useUiStore.setState({ viewToolbars: { frame1: true } });
    const html = renderToStaticMarkup(createElement(ViewToolbar, { frameId: "frame1", depth: 0 }));
    expect(html).toContain('data-mode-button="table"');
    expect(html).toContain('data-mode-button="list"');

    // The frame names no view yet, so the first switch makes its view node:
    // filed in the Views list, and named first by the frame.
    await mutations.setFrameView("frame1", CollectionTableView);

    const viewId = present(defaultViewIdOf(getStoreNodes().get("frame1")), "the frame's view node");
    expect(getStoreNodes().get(SYSTEM_IDS.viewsList)?.children).toEqual([viewId]);
    expect(viewOptionOf(getStoreNodes().get(viewId))).toBe(CollectionTableView.option);
    expect(Object.keys(getStoreNodes().get("frame1")?.props ?? {})).toEqual([
      SYSTEM_IDS.viewsField,
    ]);

    // The next switch edits that node; it makes no second one.
    await mutations.setFrameView("frame1", OutlineListView);
    expect(defaultViewIdOf(getStoreNodes().get("frame1"))).toBe(viewId);
    expect(viewOptionOf(getStoreNodes().get(viewId))).toBe(OutlineListView.option);
    expect(getStoreNodes().get(SYSTEM_IDS.viewsList)?.children).toEqual([viewId]);
  });

  it("renders TableView with fallback columns from tag fields and asserts NodeRow reuse via data-instance-key", () => {
    const html = renderToStaticMarkup(
      createElement(TableView, {
        frame: outlineFrameSubject(
          { RowChildren: NoRowChildren, frameId: "frame1", isQuerySource: false, depth: 0 },
          1,
        ),
        settings: tableSettings(),
        nodes: getStoreNodes(),
        context: fieldContextOf(outlineSource()),
      }),
    );

    expect(html).toContain("Name");
    expect(html).toContain("status");
    expect(html).toContain("score");
    expect(html).toContain("Banana Task");
    expect(html).toContain("Apple Task");
    expect(html).toContain('data-instance-key="tree/frame1/child1"');
    expect(html).toContain('data-instance-key="tree/frame1/child2"');
    expect(html).toContain("node-row");
  });

  it("field cells render through shared FieldRow (valueOnly)", () => {
    const html = renderToStaticMarkup(
      createElement(TableView, {
        frame: outlineFrameSubject(
          { RowChildren: NoRowChildren, frameId: "frame1", isQuerySource: false, depth: 0 },
          1,
        ),
        settings: tableSettings(),
        nodes: getStoreNodes(),
        context: fieldContextOf(outlineSource()),
      }),
    );
    expect(html).toContain('data-field-row="true"');
    expect(html).toContain('data-field-value-only="true"');
  });

  it("keeps a protected cell readable and its neighbour editable", () => {
    useGraphStore.getState().hydrateFromWire(
      mockWireNodes.map((n) =>
        n.id === "child1"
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
      createElement(TableView, {
        frame: outlineFrameSubject(
          { RowChildren: NoRowChildren, frameId: "frame1", isQuerySource: false, depth: 0 },
          1,
        ),
        settings: tableSettings(),
        nodes: getStoreNodes(),
        context: fieldContextOf(outlineSource()),
      }),
    );

    const page = new Window().document;
    page.body.innerHTML = html;
    const editable = (row: string) =>
      page.querySelector(
        'tr[data-node-id="' +
          row +
          '"] [data-field-values="f_status"] [aria-label="Remove this value"]',
      );
    expect(editable("child1")).toBeNull();
    expect(editable("child2")).not.toBeNull();
  });
  it("a cell is the outline's value stack, remove affordance and all", () => {
    const html = renderToStaticMarkup(
      createElement(TableView, {
        frame: outlineFrameSubject(
          { RowChildren: NoRowChildren, frameId: "frame1", isQuerySource: false, depth: 0 },
          1,
        ),
        settings: tableSettings(),
        nodes: getStoreNodes(),
        context: fieldContextOf(outlineSource()),
      }),
    );
    // One stack per cell, keyed by the field it shows, with one slot per value.
    expect(html).toContain('data-field-values="f_status"');
    expect(html).toContain('data-field-values="f_score"');
    expect(html.match(/data-field-value="true"/g)?.length).toBe(4);
    expect(html).toContain('aria-label="Remove this value"');
  });

  describe("a column of who refers to a row", () => {
    const mounted = (extra: readonly WireNode[]) => {
      const nodes = mockWireNodes.flatMap((node) => {
        if (node.id === "child1") return [{ ...node, children: ["under1"] }];
        if (node.id !== "frame1") return [node];
        const column = { t: "ref" as const, v: SYSTEM_IDS.nodeReferrersField };
        return framedAs(node, "table", { [SYSTEM_IDS.viewDisplayField]: [column] });
      });
      useGraphStore
        .getState()
        .hydrateFromWire([...nodes, plain("under1", "Skin"), ...extra], 1, "fixtures");
      const html = renderToStaticMarkup(
        createElement(TableView, {
          frame: outlineFrameSubject(
            { RowChildren: NoRowChildren, frameId: "frame1", isQuerySource: false, depth: 0 },
            1,
          ),
          settings: tableSettings(),
          nodes: getStoreNodes(),
        }),
      );
      const page = new Window().document;
      page.body.innerHTML = html;
      const cell = (row: string) =>
        page.querySelector(`tr[data-node-id="${row}"] [data-field-values]`);
      return { page, cell };
    };

    it("reads it off the graph, a reference to one under the row among them, and edits none", () => {
      const { cell } = mounted([
        plain("n1", "Asks for [[child1]]"),
        plain("n2", "Peels [[under1]]"),
        plain("under2", "alone"),
      ]);
      expect(cell("child1")?.textContent).toBe("Asks for Banana TaskPeels Skin");
      expect(cell("child1")?.querySelector('[aria-label="Remove this value"]')).toBeNull();
      expect(cell("child2")?.querySelectorAll("[data-field-value]").length).toBe(0);
    });

    it("draws the first of many and counts the rest", () => {
      const { cell } = mounted(
        Array.from({ length: 5 }, (_, i) => plain(`m${i}`, `[[child2]] ${i}`)),
      );
      expect(cell("child2")?.querySelector("[data-values-more]")?.textContent).toBe("+2");
    });
  });

  it("auto-full-width breakout when width pref is centered", () => {
    const centered = renderToStaticMarkup(
      createElement(TableView, {
        frame: outlineFrameSubject(
          { RowChildren: NoRowChildren, frameId: "frame1", isQuerySource: false, depth: 0 },
          1,
        ),
        settings: tableSettings(),
        nodes: getStoreNodes(),
        context: fieldContextOf(outlineSource()),
        widthPref: "centered",
      }),
    );
    expect(centered).toContain("kb-breakout");
    // The page's own frame spans the scroll region, a gutter on both sides.
    expect(centered).toContain('data-breakout="region"');
    expect(centered).toContain("px-4");

    // Under a row it keeps its left edge on its own box, the child column,
    // so its parent's guide line runs beside it: it reaches rightward only.
    const underRow = renderToStaticMarkup(
      createElement(TableView, {
        frame: outlineFrameSubject(
          { RowChildren: NoRowChildren, frameId: "frame1", isQuerySource: false, depth: 1 },
          1,
        ),
        settings: tableSettings(),
        nodes: getStoreNodes(),
        context: fieldContextOf(outlineSource()),
        widthPref: "centered",
      }),
    );
    expect(underRow).toContain("kb-breakout");
    expect(underRow).toContain('data-breakout="trailing"');
    expect(underRow).not.toContain("px-4");

    const full = renderToStaticMarkup(
      createElement(TableView, {
        frame: outlineFrameSubject(
          { RowChildren: NoRowChildren, frameId: "frame1", isQuerySource: false, depth: 0 },
          1,
        ),
        settings: tableSettings(),
        nodes: getStoreNodes(),
        context: fieldContextOf(outlineSource()),
        widthPref: "full",
      }),
    );
    expect(full).not.toContain("kb-breakout");
    expect(full).not.toContain("data-breakout");
  });

  it("renders TableView columns from explicit display refs when set", async () => {
    await mutations.setFrameSetting("frame1", "display", ["f_score"]);

    const html = renderToStaticMarkup(
      createElement(TableView, {
        frame: outlineFrameSubject(
          { RowChildren: NoRowChildren, frameId: "frame1", isQuerySource: false, depth: 0 },
          1,
        ),
        settings: tableSettings(),
        nodes: getStoreNodes(),
        context: fieldContextOf(outlineSource()),
      }),
    );

    expect(html).toContain("Name");
    expect(html).toContain("score");
    expect(html).not.toContain(">status<");
  });

  it("sorts table render order without mutating children[] array in store", async () => {
    const initialChildren = [...present(outlineNodes().get("frame1"), "frame1").children];
    expect(initialChildren).toEqual(["child1", "child2"]);

    await mutations.setFrameSetting("frame1", "sort", [
      { fieldId: SYSTEM_IDS.nodeTextField, dir: "asc" },
    ]);

    const html = renderToStaticMarkup(
      createElement(TableView, {
        frame: outlineFrameSubject(
          { RowChildren: NoRowChildren, frameId: "frame1", isQuerySource: false, depth: 0 },
          1,
        ),
        settings: tableSettings(),
        nodes: getStoreNodes(),
        context: fieldContextOf(outlineSource()),
      }),
    );

    const posApple = html.indexOf("Apple Task");
    const posBanana = html.indexOf("Banana Task");
    expect(posApple).toBeGreaterThan(-1);
    expect(posBanana).toBeGreaterThan(-1);
    expect(posApple).toBeLessThan(posBanana);

    const storeChildren = present(outlineNodes().get("frame1"), "frame1").children;
    expect(storeChildren).toEqual(["child1", "child2"]);
  });

  it("Enter split-at-cursor inserts after the edited node (visual row) and focuses with table instanceKey", async () => {
    await mutations.setFrameSetting("frame1", "sort", [
      { fieldId: SYSTEM_IDS.nodeTextField, dir: "asc" },
    ]);
    // Visual first row is Apple (child2); split mid-text.
    await mutations.splitNode("child2", "Apple".length);

    const frame = present(outlineNodes().get("frame1"), "frame1");
    const appleIdx = frame.children.indexOf("child2");
    expect(appleIdx).toBeGreaterThanOrEqual(0);
    const insertedId = present(frame.children[appleIdx + 1], "inserted id");
    expect(insertedId).not.toBe("child1");

    const apple = present(outlineNodes().get("child2"), "child2");
    const created = present(outlineNodes().get(insertedId), "inserted");
    expect(apple.text).toBe("Apple");
    expect(created.text).toBe(" Task");

    // Focus lands on new node with outline/table instance key.
    const store = useOutlineStore.getState();
    expect(store.activeNodeId).toBe(insertedId);
    expect(store.activeInstanceKey).toBe(outlineInstanceKey(insertedId, outlineNodes()));
    expect(store.activeInstanceKey).toBe(`tree/frame1/${insertedId}`);

    // children[] still Banana then Apple then New — sort projection unchanged rule.
    expect(frame.children[0]).toBe("child1");
  });

  it("the next sort or width write drops a Name setting saved as __name__", async () => {
    const legacy = mockWireNodes.flatMap((n) =>
      n.id === "frame1"
        ? framedAs(n, "table", {
            [SYSTEM_IDS.viewSortField]: [{ t: "ref" as const, v: "__name__" }],
            [SYSTEM_IDS.viewSortDirField]: [{ t: "str" as const, v: "desc" }],
            [SYSTEM_IDS.viewColwidthField]: [
              { t: "str" as const, v: JSON.stringify({ __name__: 240 }) },
            ],
          })
        : [n],
    );
    useGraphStore.getState().hydrateFromWire(legacy, 1, "fixtures");

    await mutations.toggleViewSort("frame1", "f_score");
    await mutations.setColumnWidth("frame1", "f_score", 120);

    // The settings are the frame's view node's.
    const props = present(outlineNodes().get("view.frame1"), "view").props;
    expect(props[SYSTEM_IDS.viewSortField]).toEqual([
      { t: "ref", v: "f_score" },
      { t: "ref", v: SYSTEM_IDS.nodeTextField },
    ]);
    expect(props[SYSTEM_IDS.viewSortDirField]).toEqual([
      { t: "str", v: "asc" },
      { t: "str", v: "desc" },
    ]);
    expect(props[SYSTEM_IDS.viewColwidthField]).toEqual([
      { t: "str", v: JSON.stringify({ [SYSTEM_IDS.nodeTextField]: 240, f_score: 120 }) },
    ]);
  });

  it("getViewConfig rejects bad colwidth shapes used by table resize path", () => {
    const bad = getViewConfig({
      [SYSTEM_IDS.viewColwidthField]: [{ t: "str", v: JSON.stringify({ a: "x", b: 0, c: 120 }) }],
    });
    expect(bad.colwidth).toEqual({});
  });
});

/**
 * frame1 as a table whose view node holds `settings`, with score a number
 * field and a third row that holds no score.
 */
function calcGraph(settings: WireNode["props"]): WireNode[] {
  const frame = present(
    mockWireNodes.find((n) => n.id === "frame1"),
    "frame1",
  );
  const shown = framedAs({ ...frame, children: ["child1", "child2", "child3"] }, "table", settings);
  return [
    ...mockWireNodes.flatMap((n) => {
      if (n.id === "frame1") return shown;
      if (n.id !== "f_score") return [n];
      return [
        {
          ...n,
          props: {
            ...n.props,
            [SYSTEM_IDS.fieldTypeField]: [{ t: "ref" as const, v: SYSTEM_IDS.ftNumber }],
          },
        },
      ];
    }),
    {
      id: "child3",
      text: "Cherry Task",
      props: { [SYSTEM_IDS.typeField]: [{ t: "ref", v: "tag_todo" }] },
      children: [],
      createdAt: "",
      updatedAt: "",
    },
  ];
}

const calcOf = (calc: Record<string, string>): WireNode["props"] => ({
  [SYSTEM_IDS.viewCalcField]: [{ t: "str", v: JSON.stringify(calc) }],
});

function tableHtml(): string {
  return renderToStaticMarkup(
    createElement(TableView, {
      frame: outlineFrameSubject(
        { RowChildren: NoRowChildren, frameId: "frame1", isQuerySource: false, depth: 0 },
        1,
      ),
      settings: tableSettings(),
      nodes: getStoreNodes(),
      context: fieldContextOf(outlineSource()),
      widthPref: "full",
    }),
  );
}

describe("a table's calculation row (DESIGN-UI.md → Calculations)", () => {
  afterEach(() => {
    useGraphStore.getState().hydrateFromWire(fixtureGraph.nodes, fixtureGraph.rev, "fixtures");
  });

  it("offers Calculate under every field column that has none", () => {
    useGraphStore.getState().hydrateFromWire(calcGraph({}), 1, "fixtures");
    const html = tableHtml();
    expect(html).toContain('data-calc-row="true"');
    expect(html).toContain('aria-label="Calculate status"');
    expect(html).toContain('aria-label="Calculate score"');
  });

  it("hides Calculate as every quiet action is hidden, so a press on blank space is not its", () => {
    useGraphStore.getState().hydrateFromWire(calcGraph({}), 1, "fixtures");
    const quiet =
      /<td[^>]*group\/column[^>]*data-calc-cell[^>]*><span class="([^"]*)" data-reveal="column"[^>]*><button[^>]*aria-label="Calculate status"/.exec(
        tableHtml(),
      )?.[1];
    expect(quiet).toContain("kb-hidden");
    // Where nothing hovers it is drawn.
    expect(quiet).toContain("[@media(hover:none)]:kb-shown");
  });

  it("calculates over every row the filter leaves, past the page drawn", () => {
    useGraphStore.getState().hydrateFromWire(
      calcGraph({
        ...calcOf({ f_score: "sum", f_status: "count" }),
        [SYSTEM_IDS.viewPagesizeField]: [{ t: "num", v: 1 }],
      }),
      1,
      "fixtures",
    );
    const html = tableHtml();
    // One row is drawn; the sum is of both scores, the count of both statuses.
    expect(html.match(/<tr[^>]*data-node-id="child/g)?.length).toBe(1);
    expect(html).toContain('aria-label="Sum of score: 60, copy"');
    expect(html).toContain('aria-label="Count of status: 2, copy"');
  });

  it("reads each row's number: average and median of 10 and 50", () => {
    useGraphStore
      .getState()
      .hydrateFromWire(calcGraph(calcOf({ f_score: "average" })), 1, "fixtures");
    expect(tableHtml()).toContain('aria-label="Average of score: 30, copy"');
    useGraphStore
      .getState()
      .hydrateFromWire(calcGraph(calcOf({ f_score: "median" })), 2, "fixtures");
    expect(tableHtml()).toContain('aria-label="Median of score: 30, copy"');
  });

  it("shows nothing for a calculation its column does not offer, and keeps it", () => {
    useGraphStore.getState().hydrateFromWire(calcGraph(calcOf({ f_status: "sum" })), 1, "fixtures");
    const html = tableHtml();
    expect(html).toMatch(/<td[^>]*data-calc-cell="f_status"[^>]*><\/td>/);
    expect(tableSettings().calc).toEqual({ f_status: "sum" });
  });

  it("copies a result as shown, and its name opens the choices under it", async () => {
    useGraphStore.getState().hydrateFromWire(calcGraph(calcOf({ f_score: "sum" })), 1, "fixtures");
    const { createRoot } = await import("react-dom/client");
    const { act } = await import("react");
    const dom = installDomGlobals();
    const { clipboard } = navigator;
    const writes: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text: string) => void writes.push(text) },
    });
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () =>
        root.render(
          createElement(TableView, {
            frame: outlineFrameSubject(
              { RowChildren: NoRowChildren, frameId: "frame1", isQuerySource: false, depth: 0 },
              1,
            ),
            settings: tableSettings(),
            nodes: getStoreNodes(),
            context: fieldContextOf(outlineSource()),
            widthPref: "full",
          }),
        ),
      );
      const cell = present(host.querySelector('[data-calc-cell="f_score"]'), "score's cell");
      const result = present(
        cell.querySelector<HTMLElement>('[data-calc-result="true"]'),
        "the result",
      );
      await act(async () => result.click());
      expect(writes).toEqual(["60"]);
      expect(useUiStore.getState().toasts.some((t) => t.text === "Sum copied")).toBe(true);

      const name = present(cell.querySelector("button"), "the calculation's name");
      await act(async () => name.click());
      const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
      expect(options.map((option) => option.textContent)).toEqual([
        "None",
        "Count",
        "Sum",
        "Average",
        "Median",
        "Min",
        "Max",
      ]);
      await act(async () => present(options[6], "Max").click());
      expect(tableSettings().calc).toEqual({ f_score: "max" });
    } finally {
      await act(async () => root.unmount());
      useUiStore.setState({ toasts: [] });
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: clipboard });
      dom.restore();
    }
  });
});
