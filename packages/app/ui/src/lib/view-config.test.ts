import {
  paletteStepsPlugin,
  applyViewFilters,
  familyViews,
  frameConfigOf,
  frameViewOf,
  getViewConfig,
  groupChildrenForBoard,
  type NodeMap,
  type OutlineNode,
  resolveTableColumns,
  type SchemaIndex,
  schemaOfGraph,
  sortChildrenForTable,
  ViewPoint,
  wireToOutlineMap,
} from "@kb/ui-sdk";
import { describe, expect, it } from "vitest";
import { declaredOptionId, present, SYSTEM_IDS, VIEW_FAMILY_OPTIONS } from "@kb/model";
import { Effect } from "effect";
import { makeKernel } from "@kb/plugin";
import { browserHostUiPlugin } from "@/browser-host";
import {
  DEFAULT_VIEW_CONFIG,
  FRAME_VIEW_FAMILY,
  isFrameViewKey,
  OutlineListView,
  parseViewFilterEdn,
  serializeViewFilter,
} from "@kb/views";
import type { WireNode } from "@kb/contracts";
import { framedAs, viewOptionNodes } from "@/fixtures/view-fields";
import { outlineUiPlugin } from "@/test-support/outline-plugin";
import { CollectionBoardView, CollectionCardsView, CollectionTableView } from "@kb/collections";
import { collectionsUiPlugin } from "@kb/collections-ui";

/** The frame views the outline plugin provides, as its hosts resolve against them. */
const FRAME_VIEWS = (() => {
  const kernel = makeKernel({ host: "page" });
  Effect.runSync(kernel.load(browserHostUiPlugin));
  Effect.runSync(kernel.load(paletteStepsPlugin));
  Effect.runSync(kernel.load(outlineUiPlugin));
  Effect.runSync(kernel.load(collectionsUiPlugin));
  return familyViews(kernel.contributions(ViewPoint), isFrameViewKey).map(({ key }) => key);
})();

/** The one constructor, over an unscoped graph: the whole map is the schema. */
function schemaFor(nodes: NodeMap): SchemaIndex {
  return schemaOfGraph(nodes);
}

/** The schema of a graph given as wire nodes. */
function schemaOfWires(wires: WireNode[]): SchemaIndex {
  return schemaFor(wireToOutlineMap(wires));
}

describe("view-config", () => {
  it("returns default view config when props are empty or undefined", () => {
    expect(getViewConfig(undefined)).toEqual(DEFAULT_VIEW_CONFIG);
    expect(getViewConfig({})).toEqual(DEFAULT_VIEW_CONFIG);
    expect(DEFAULT_VIEW_CONFIG.groupFieldId).toBeNull();
    expect(DEFAULT_VIEW_CONFIG.filters).toEqual([]);
  });

  it("resolves a frame with no view node through the graph's group default", () => {
    const frame = { id: "f", text: "f", props: {}, children: [], createdAt: "", updatedAt: "" };
    const group = declaredOptionId(VIEW_FAMILY_OPTIONS, FRAME_VIEW_FAMILY);
    const options = viewOptionNodes.map((node) =>
      node.id === group
        ? {
            ...node,
            props: {
              ...node.props,
              [SYSTEM_IDS.viewDefaultField]: [{ t: "ref" as const, v: CollectionBoardView.option }],
            },
          }
        : node,
    );
    const schema = schemaOfWires([frame, ...options]);
    expect(frameViewOf(frame, schema, FRAME_VIEWS)?.key).toBe(CollectionBoardView);
    // The board's family off: the frame is a list until it is on again.
    expect(frameViewOf(frame, schema, [OutlineListView])?.key).toBe(OutlineListView);
  });

  it("shows a frame in the view its default view node names, and the list when it names none", () => {
    const frame = { id: "f", text: "f", props: {}, children: [], createdAt: "", updatedAt: "" };
    const shownAs = (...nodes: WireNode[]) =>
      frameViewOf(nodes[0], schemaOfWires([...nodes, ...viewOptionNodes]), FRAME_VIEWS)?.key;
    for (const [name, key] of [
      ["table", CollectionTableView],
      ["board", CollectionBoardView],
      ["cards", CollectionCardsView],
      ["list", OutlineListView],
    ] as const)
      expect(shownAs(...framedAs(frame, name)), name).toBe(key);
    expect(shownAs(frame)).toBe(OutlineListView);
    // A view node naming a view that is no frame view is ignored for the list.
    const [host, view] = framedAs(frame, "table");
    const graph = {
      ...view,
      props: { [SYSTEM_IDS.viewField]: [{ t: "ref" as const, v: "sys.view.graph.tree" }] },
    };
    expect(shownAs(host, graph)).toBe(OutlineListView);
    // The first view node a frame names is its default.
    const second = { ...view, id: "v.second" };
    const both = {
      ...host,
      props: {
        [SYSTEM_IDS.viewsField]: [
          { t: "ref" as const, v: view.id },
          { t: "ref" as const, v: second.id },
        ],
      },
    };
    const cards = framedAs(frame, "cards")[1];
    expect(shownAs(both, { ...cards, id: view.id }, second)).toBe(CollectionCardsView);
  });

  it("shows a frame through the first frame view it names, past a view of another kind", () => {
    const frame = { id: "f", text: "f", props: {}, children: [], createdAt: "", updatedAt: "" };
    const [, table] = framedAs(frame, "table");
    const snippet = {
      ...table,
      id: "v.snippet",
      props: { [SYSTEM_IDS.viewField]: [{ t: "ref" as const, v: "sys.view.outline.snippet" }] },
    };
    const host = {
      ...frame,
      props: {
        [SYSTEM_IDS.viewsField]: [
          { t: "ref" as const, v: snippet.id },
          { t: "ref" as const, v: table.id },
        ],
      },
    };
    const schema = schemaOfWires([host, snippet, table, ...viewOptionNodes]);
    expect(frameViewOf(host, schema, FRAME_VIEWS)?.key).toBe(CollectionTableView);
  });

  it("decodes a frame's settings from its view node, not from its own props", () => {
    const sort = { [SYSTEM_IDS.viewPagesizeField]: [{ t: "num" as const, v: 7 }] };
    const frame = { id: "f", text: "f", props: sort, children: [], createdAt: "", updatedAt: "" };
    expect(frameConfigOf(frame, schemaOfWires([frame]), FRAME_VIEWS).pagesize).toBe(
      DEFAULT_VIEW_CONFIG.pagesize,
    );
    const [host, view] = framedAs({ ...frame, props: {} }, "table", sort);
    const schema = schemaOfWires([host, view, ...viewOptionNodes]);
    expect(frameConfigOf(host, schema, FRAME_VIEWS).pagesize).toBe(7);
  });

  it("shows a node by the settings of the view it opens in by default, until its own say otherwise", () => {
    const trash = {
      id: SYSTEM_IDS.trash,
      text: "",
      props: {},
      children: [],
      createdAt: "",
      updatedAt: "",
    };
    const columns = CollectionTableView.defaultFor[trash.id]?.[SYSTEM_IDS.viewDisplayField];
    const named = columns?.flatMap((value) => (value.t === "ref" ? [value.v] : []));
    const schema = schemaOfWires([trash, ...viewOptionNodes]);
    expect(named).toHaveLength(3);
    const shown = frameViewOf(trash, schema, FRAME_VIEWS);
    expect([shown?.key, shown?.params.display]).toEqual([CollectionTableView, named]);
    expect(frameConfigOf(trash, schema, FRAME_VIEWS).display).toEqual(named);
    // A view node of its own that says only how long a page is keeps the columns.
    const [host, view] = framedAs(trash, "table", {
      [SYSTEM_IDS.viewPagesizeField]: [{ t: "num" as const, v: 7 }],
    });
    const own = frameViewOf(host, schemaOfWires([host, view, ...viewOptionNodes]), FRAME_VIEWS);
    expect(own?.params).toMatchObject({ display: named, pagesize: 7 });
    // The table's family off: a list, with none of the table's settings.
    const list = frameViewOf(trash, schema, [OutlineListView]);
    expect([list?.key, frameConfigOf(trash, schema, [OutlineListView]).display]).toEqual([
      OutlineListView,
      [],
    ]);
  });

  it("pairs sort refs and sort dirs correctly", () => {
    const config = getViewConfig({
      [SYSTEM_IDS.viewSortField]: [
        { t: "ref", v: "field1" },
        { t: "ref", v: "field2" },
      ],
      [SYSTEM_IDS.viewSortDirField]: [
        { t: "str", v: "desc" },
        // field2 has no dir -> default asc
      ],
    });

    expect(config.sort).toEqual([
      { fieldId: "field1", dir: "desc" },
      { fieldId: "field2", dir: "asc" },
    ]);
  });

  it("reads a Name sort saved under the old __name__ sentinel as the node-text field", () => {
    const config = getViewConfig({
      [SYSTEM_IDS.viewSortField]: [
        { t: "ref", v: "__name__" },
        { t: "ref", v: "field1" },
      ],
      [SYSTEM_IDS.viewSortDirField]: [
        { t: "str", v: "desc" },
        { t: "str", v: "asc" },
      ],
    });
    expect(config.sort).toEqual([
      { fieldId: SYSTEM_IDS.nodeTextField, dir: "desc" },
      { fieldId: "field1", dir: "asc" },
    ]);
  });

  it("reads a Name width saved under __name__ as the node-text field; the real id wins", () => {
    const legacy = getViewConfig({
      [SYSTEM_IDS.viewColwidthField]: [{ t: "str", v: JSON.stringify({ __name__: 240, f1: 90 }) }],
    });
    expect(legacy.colwidth).toEqual({ [SYSTEM_IDS.nodeTextField]: 240, f1: 90 });

    const both = getViewConfig({
      [SYSTEM_IDS.viewColwidthField]: [
        {
          t: "str",
          v: JSON.stringify({ [SYSTEM_IDS.nodeTextField]: 300, __name__: 240 }),
        },
      ],
    });
    expect(both.colwidth).toEqual({ [SYSTEM_IDS.nodeTextField]: 300 });
  });

  it("reads display refs, colwidth JSON, and pagesize", () => {
    const config = getViewConfig({
      [SYSTEM_IDS.viewDisplayField]: [
        { t: "ref", v: "f1" },
        { t: "ref", v: "f2" },
      ],
      [SYSTEM_IDS.viewColwidthField]: [{ t: "str", v: JSON.stringify({ f1: 200, f2: 150 }) }],
      [SYSTEM_IDS.viewPagesizeField]: [{ t: "num", v: 50 }],
    });

    expect(config.display).toEqual(["f1", "f2"]);
    expect(config.colwidth).toEqual({ f1: 200, f2: 150 });
    expect(config.pagesize).toBe(50);
  });

  it("handles colwidth JSON parse errors gracefully", () => {
    const config = getViewConfig({
      [SYSTEM_IDS.viewColwidthField]: [{ t: "str", v: "{bad json" }],
    });
    expect(config.colwidth).toEqual({});
  });

  it("rejects a colwidth map containing anything that is not a width", () => {
    // `sys.f.view.colwidth` is one prop holding one JSON object, so the whole
    // prop is either a legal width map or it is not: a single bad entry falls
    // the field back to its default and is reported, rather than being dropped
    // silently while the rest is kept.
    const config = getViewConfig({
      [SYSTEM_IDS.viewColwidthField]: [
        {
          t: "str",
          v: JSON.stringify({
            ok: 180,
            zero: 0,
            neg: -10,
            str: "200",
            nil: null,
            nan: Number.NaN,
          }),
        },
      ],
    });
    expect(config.colwidth).toEqual({});

    expect(
      getViewConfig({
        [SYSTEM_IDS.viewColwidthField]: [{ t: "str", v: JSON.stringify({ ok: 180, also: 90 }) }],
      }).colwidth,
    ).toEqual({ ok: 180, also: 90 });

    const arr = getViewConfig({
      [SYSTEM_IDS.viewColwidthField]: [{ t: "str", v: JSON.stringify([1, 2]) }],
    });
    expect(arr.colwidth).toEqual({});
  });

  it("resolves columns from display refs or tag field fallback", () => {
    const nodes = new Map<string, OutlineNode>();
    nodes.set("tag1", {
      id: "tag1",
      text: "todo",
      parentId: null,
      children: [],
      collapsed: false,
      props: {
        [SYSTEM_IDS.fieldsField]: [
          { t: "ref", v: "f_status" },
          { t: "ref", v: "f_due" },
        ],
      },
      createdAt: "",
      updatedAt: "",
      tags: [],
    });
    nodes.set("f_status", {
      id: "f_status",
      text: "status",
      parentId: null,
      children: [],
      collapsed: false,
      props: {},
      createdAt: "",
      updatedAt: "",
      tags: [],
    });
    nodes.set("f_due", {
      id: "f_due",
      text: "due",
      parentId: null,
      children: [],
      collapsed: false,
      props: {},
      createdAt: "",
      updatedAt: "",
      tags: [],
    });

    const childNode: OutlineNode = {
      id: "c1",
      text: "Task 1",
      parentId: null,
      children: [],
      collapsed: false,
      props: {},
      createdAt: "",
      updatedAt: "",
      tags: [{ id: "tag1", name: "todo", state: "live", color: "#fff" }],
    };

    // Case 1: display refs present
    const colsDisplay = resolveTableColumns(
      { ...DEFAULT_VIEW_CONFIG, display: ["f_status"] },
      [childNode],
      schemaFor(nodes),
    );
    expect(colsDisplay).toEqual([{ fieldId: "f_status", label: "status" }]);

    // Case 2: fallback to tag fields
    const colsFallback = resolveTableColumns(DEFAULT_VIEW_CONFIG, [childNode], schemaFor(nodes));
    expect(colsFallback).toEqual([
      { fieldId: "f_status", label: "status" },
      { fieldId: "f_due", label: "due" },
    ]);

    // Case 3: a pinned field leads, as it does among a row's own fields
    const due = present(nodes.get("f_due"), "f_due");
    nodes.set("f_due", { ...due, props: { [SYSTEM_IDS.pinnedField]: [{ t: "bool", v: true }] } });
    expect(
      resolveTableColumns(DEFAULT_VIEW_CONFIG, [childNode], schemaFor(nodes)).map((c) => c.fieldId),
    ).toEqual(["f_due", "f_status"]);
  });

  it("sorts children for table render projection without mutating original children array", () => {
    const nodes = new Map<string, OutlineNode>();
    const c1: OutlineNode = {
      id: "c1",
      text: "Banana",
      parentId: null,
      children: [],
      collapsed: false,
      props: { f_val: [{ t: "num", v: 20 }] },
      createdAt: "",
      updatedAt: "",
      tags: [],
    };
    const c2: OutlineNode = {
      id: "c2",
      text: "Apple",
      parentId: null,
      children: [],
      collapsed: false,
      props: { f_val: [{ t: "num", v: 10 }] },
      createdAt: "",
      updatedAt: "",
      tags: [],
    };

    const originalChildren = [c1, c2];

    // Sort by name asc
    const sortedByName = sortChildrenForTable(
      originalChildren,
      [{ fieldId: SYSTEM_IDS.nodeTextField, dir: "asc" }],
      schemaFor(nodes),
    );
    expect(sortedByName.map((n) => n.id)).toEqual(["c2", "c1"]);

    // Sort by f_val desc
    const sortedByValDesc = sortChildrenForTable(
      originalChildren,
      [{ fieldId: "f_val", dir: "desc" }],
      schemaFor(nodes),
    );
    expect(sortedByValDesc.map((n) => n.id)).toEqual(["c1", "c2"]);

    // INVARIANT CHECK: Original array is untouched
    expect(originalChildren.map((n) => n.id)).toEqual(["c1", "c2"]);
  });

  it("reads filter EDN as conditions (good) and ignores bad EDN", () => {
    const eq = parseViewFilterEdn('{:field field.status :eq "doing"}');
    expect(eq).toEqual({
      kind: "field-is",
      field: "field.status",
      values: [{ t: "label", v: "doing" }],
    });
    const text = parseViewFilterEdn('{:text "ship"}');
    expect(text).toEqual({ kind: "anywhere-contains", text: "ship", exactCase: false });
    expect(parseViewFilterEdn("{:field f :eq :doing}")).toEqual({
      kind: "field-is",
      field: "f",
      values: [{ t: "label", v: "doing" }],
    });
    expect(parseViewFilterEdn("{:bogus}")).toBeNull();
    expect(parseViewFilterEdn("not edn")).toBeNull();
    expect(
      serializeViewFilter({ kind: "field-is", field: "f", values: [{ t: "label", v: "x" }] }),
    ).toBe('{:field f :eq "x"}');
  });

  it("getViewConfig collects filters and group field; warns on bad EDN", () => {
    const warn = console.warn;
    const warns: string[] = [];
    console.warn = (...args: unknown[]) => {
      warns.push(String(args[0]));
    };
    try {
      const config = getViewConfig({
        [SYSTEM_IDS.viewGroupField]: [{ t: "ref", v: "field.status" }],
        [SYSTEM_IDS.viewFilterField]: [
          { t: "str", v: '{:field field.status :eq "doing"}' },
          { t: "str", v: "{bad" },
          { t: "str", v: '{:text "kb"}' },
        ],
      });
      expect(config.groupFieldId).toBe("field.status");
      expect(config.filters).toHaveLength(2);
      expect(config.filters[0]?.kind).toBe("field-is");
      expect(config.filters[1]?.kind).toBe("anywhere-contains");
      expect(warns.some((w) => w.includes(`${SYSTEM_IDS.viewFilterField}[1] ignored`))).toBe(true);
    } finally {
      console.warn = warn;
    }
  });

  it("applyViewFilters ANDs eq + text filters", () => {
    const nodes = new Map<string, OutlineNode>();
    const a: OutlineNode = {
      id: "a",
      text: "Ship kb",
      parentId: null,
      children: [],
      collapsed: false,
      props: { "field.status": [{ t: "str", v: "doing" }] },
      createdAt: "",
      updatedAt: "",
      tags: [],
    };
    const b: OutlineNode = {
      id: "b",
      text: "Other",
      parentId: null,
      children: [],
      collapsed: false,
      props: { "field.status": [{ t: "str", v: "todo" }] },
      createdAt: "",
      updatedAt: "",
      tags: [],
    };
    const filtered = applyViewFilters(
      [a, b],
      [
        { kind: "field-is", field: "field.status", values: [{ t: "label", v: "doing" }] },
        { kind: "anywhere-contains", text: "ship", exactCase: false },
      ],
      schemaFor(nodes),
    );
    expect(filtered.map((n) => n.id)).toEqual(["a"]);
  });

  it("groupChildrenForBoard groups by field + empty column; cards = single column", () => {
    const nodes = new Map<string, OutlineNode>();
    nodes.set("field.status", {
      id: "field.status",
      text: "status",
      parentId: null,
      children: [],
      collapsed: false,
      props: {},
      createdAt: "",
      updatedAt: "",
      tags: [],
    });
    const doing: OutlineNode = {
      id: "d",
      text: "Doing",
      parentId: null,
      children: [],
      collapsed: false,
      props: { "field.status": [{ t: "str", v: "doing" }] },
      createdAt: "",
      updatedAt: "",
      tags: [],
    };
    const empty: OutlineNode = {
      id: "e",
      text: "Empty",
      parentId: null,
      children: [],
      collapsed: false,
      props: {},
      createdAt: "",
      updatedAt: "",
      tags: [],
    };
    const cols = groupChildrenForBoard([doing, empty], "field.status", schemaFor(nodes));
    expect(cols.map((c) => c.key)).toContain("__empty__");
    expect(cols.find((c) => c.label === "doing")?.nodes.map((n) => n.id)).toEqual(["d"]);
    expect(cols.find((c) => c.key === "__empty__")?.nodes.map((n) => n.id)).toEqual(["e"]);

    const cards = groupChildrenForBoard([doing, empty], null, schemaFor(nodes));
    expect(cards).toHaveLength(1);
    expect(present(cards[0], "cards column").nodes.map((n) => n.id)).toEqual(["d", "e"]);
  });
});
