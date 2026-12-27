/**
 * The one look of a reference to a node that was deleted (DESIGN-UI.md →
 * References to what is deleted), over every surface that names what it
 * points at: a graph in which many places point at nodes that are gone, each
 * of its pages drawn as a pane draws it, and one check over all of them. The
 * last name a reference stores, or the word "deleted", is only ever drawn as
 * a mark (`data-ref-state`), a screen reader is told of a name that it was
 * deleted, and no id is shown, in words or in an attribute that is read out.
 *
 * A surface joins by a row of {@link SURFACES}. The canvas's painters are
 * held to the same in their look contract (`@kb/canvas-ui`).
 */
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bundledSeed } from "@kb/bundled";
import { canvasUiPlugin } from "@kb/canvas-ui";
import { ChartView, type ChartParams } from "@kb/chart";
import { chartUiPlugin } from "@kb/chart-ui";
import { collectionsUiPlugin } from "@kb/collections-ui";
import type { WireNode } from "@kb/contracts";
import { graphUiPlugin } from "@kb/graph-ui";
import { type PropValue, SYSTEM_IDS, viewOptionId } from "@kb/model";
import { useOutlineStore } from "@kb/outline-ui";
import { syncUiPlugins, ViewSlot } from "@kb/ui-sdk";
import { installDomGlobals, type InstalledDom } from "@kb/ui-test-kit";
import { PaneFrame } from "@/components/layout/pane-frame";
import { Sidebar } from "@/components/sidebar/sidebar";
import { useGraphStore } from "@/stores/graph.store";
import { resetOutlineStore } from "@/test-support/outline-store";
import { outlineUiPlugin } from "@/test-support/outline-plugin";
import { syncPagePlugins } from "@/test-support/page-plugins";
import { until } from "@/test-support/until";
import { CORE_UI_PLUGINS } from "@/ui-plugins";

// The graph's canvas needs a GPU: what is held here is what stands round it.
vi.mock("../../../extension/graph-ui/src/sigma-graph", () => ({
  SigmaGraph: () => createElement("div", { "data-testid": "sigma-graph" }),
}));

const AT = "2026-12-27T00:00:00.000Z";
/** What a text names, a filter's among them, and the graph no longer holds: text tells an id by its shape. */
const GONE = "01KX9GH0STN0DE000000000000";
/** What each kind of place stores and the graph no longer holds: a node may be given any id. */
const GONE_NODE = "ghost.node";
const GONE_TAG = "ghost.tag";
const GONE_OPTION = "ghost.option";
const GONE_FIELD = "ghost.field";
const GONE_ID = /01KX9GH0ST|ghost\./;

const ref = (v: string): PropValue => ({ t: "ref", v });
const str = (v: string): PropValue => ({ t: "str", v });
const tagged = (...tags: string[]) => ({ [SYSTEM_IDS.typeField]: tags.map(ref) });
const wire = (
  id: string,
  text: string,
  props: WireNode["props"] = {},
  children: string[] = [],
): WireNode => ({ id, text, props, children, createdAt: AT, updatedAt: AT });
/** A view node of `view`, with `settings`, and the frame that names it. */
const framed = (
  id: string,
  view: string,
  settings: WireNode["props"],
  children: string[],
): WireNode[] => [
  wire(id, id, { "sys.f.views": [ref(`${id}.view`)] }, children),
  wire(`${id}.view`, "", { [SYSTEM_IDS.viewField]: [ref(viewOptionId(view))], ...settings }),
];

const field = (id: string, text: string, type: string, children: string[] = []): WireNode =>
  wire(
    id,
    text,
    { ...tagged(SYSTEM_IDS.field), [SYSTEM_IDS.fieldTypeField]: [ref(`sys.ft.${type}`)] },
    children,
  );

const CANVAS = {
  nodes: [
    { id: "card", type: "kb-node", nodeId: GONE_NODE, x: 0, y: 0, width: 260, height: 90 },
    {
      id: "linked",
      type: "shape",
      shape: "rect",
      label: "Linked",
      x: 0,
      y: 160,
      width: 200,
      height: 90,
      link: { node: GONE_NODE },
    },
  ],
  edges: [],
};

const NODES: readonly WireNode[] = [
  wire("live", "Live one"),
  wire("t.task", "task", {
    ...tagged(SYSTEM_IDS.tag),
    [SYSTEM_IDS.fieldsField]: [ref("f.owner"), ref("f.stage")],
  }),
  wire("t.meeting", "meeting", {
    ...tagged(SYSTEM_IDS.tag),
    [SYSTEM_IDS.tagTitleField]: [str("Meeting with [[f.owner]]")],
  }),
  wire("t.doc", "article", {
    ...tagged(SYSTEM_IDS.tag),
    [SYSTEM_IDS.tagDocumentField]: [{ t: "bool", v: true }],
  }),
  field("f.owner", "Owner", "ref"),
  field("f.stage", "Stage", "ref", ["o.doing"]),
  wire("o.doing", "Doing"),
  field("f.note", "Note", "text"),
  wire("text", `Ask [[${GONE}|Ghost]] and [[${GONE}]]`),
  wire("t.templated", "templated", {
    ...tagged(SYSTEM_IDS.tag),
    [SYSTEM_IDS.fieldsField]: [ref(GONE_FIELD), ref("f.owner")],
  }),
  wire("related", "Related"),
  wire("relates", "Relates", { [GONE_FIELD]: [ref("related")] }),
  wire("words", "Read [[Reading list]] and [[Page|its page]]"),
  wire("reference", "", { [SYSTEM_IDS.refTargetField]: [ref(GONE_NODE)] }),
  wire("titled", "", { ...tagged("t.meeting"), "f.owner": [ref(GONE_NODE)] }),
  wire("tagged", "Tagged", tagged(GONE_TAG)),
  wire("valued", "Valued", {
    ...tagged("t.task"),
    "f.owner": [ref(GONE_NODE)],
    "f.stage": [ref(GONE_OPTION)],
    "f.note": [str(`See [[${GONE}|Ghost]]`)],
    [GONE_FIELD]: [str("kept")],
  }),
  wire("filed", "Filed", { "f.owner": [ref(GONE)] }),
  wire("outline", "Outline", {}, ["text", "reference", "titled", "tagged"]),
  wire("doc", `# Doc\n\nIt names [[${GONE}|Ghost]].\n\n- and [[${GONE}]]\n`, tagged("t.doc")),
  ...framed(
    "table",
    "outline.table",
    {
      [SYSTEM_IDS.viewDisplayField]: [ref("f.owner"), ref(GONE_FIELD)],
      [SYSTEM_IDS.viewFilterField]: [str(`{:field f.owner :eq "${GONE}"}`)],
    },
    ["filed"],
  ),
  ...framed("board", "outline.board", { [SYSTEM_IDS.viewGroupField]: [ref("f.stage")] }, [
    "valued",
  ]),
  wire("query", "Query", {
    [SYSTEM_IDS.queryField]: [
      str(
        `[:find ?id :where [?n :f/f.owner ?o] [?o :node/id "${GONE_NODE}"] [?n :f/${SYSTEM_IDS.typeField} ?t] [?t :node/id "${GONE_TAG}"] [?n :node/id ?id]]`,
      ),
    ],
  }),
  wire("walk", "Walk", {
    [SYSTEM_IDS.queryField]: [
      str(
        `[:find ?id :where [?n :node/id ?id] [?a :node/id "${GONE_NODE}"] (reach ?a :f/${GONE_FIELD} ?n)]`,
      ),
    ],
  }),
  wire("canvas", "Canvas", {
    ...tagged("sys.tag.canvas"),
    "sys.f.canvas": [str(JSON.stringify(CANVAS))],
  }),
  wire("onto", "Ontology", {
    ...tagged(SYSTEM_IDS.ontologyTag),
    [SYSTEM_IDS.ontoIncludeField]: [ref(GONE_TAG)],
    [SYSTEM_IDS.ontoExtendsField]: [ref(GONE_NODE)],
    [SYSTEM_IDS.ontoExcludeField]: [ref(GONE_OPTION)],
  }),
  wire("graph", "Graph", {
    [SYSTEM_IDS.viewField]: [ref(viewOptionId("graph.force2d"))],
    "sys.f.lens.color-by": [str("prop:f.owner")],
  }),
  wire("graph-by-tag", "By tag", {
    [SYSTEM_IDS.viewField]: [ref(viewOptionId("graph.force2d"))],
  }),
  wire("pin", "", { [SYSTEM_IDS.refTargetField]: [ref(GONE_NODE)] }),
];

const pane = (path: string) => <PaneFrame path={path} />;

interface Surface {
  readonly name: string;
  readonly draw: () => ReactElement;
  /** What is pressed first, where the surface rests closed. */
  readonly press?: string;
  /** What each mark on it says, in order: the name and what is heard after it, or the word. */
  readonly says: readonly string[];
}

const NAMED = "Ghost, deleted";
const BARE = "deleted";

const SURFACES: readonly Surface[] = [
  { name: "a page's title", draw: () => pane("/node/text"), says: [NAMED, BARE] },
  {
    name: "rows: a text, a reference, a title from a field, a tag",
    draw: () => pane("/node/outline"),
    says: [NAMED, BARE, BARE, BARE, BARE],
  },
  { name: "a reference's own page", draw: () => pane("/node/reference"), says: [BARE] },
  {
    name: "values: a node, an option, a text, a field",
    draw: () => pane("/node/valued"),
    says: [BARE, BARE, NAMED, BARE],
  },
  { name: "a document", draw: () => pane("/node/doc"), says: [NAMED, BARE] },
  {
    name: "a table: its filter, a column and a cell",
    draw: () => pane("/node/table"),
    says: [BARE, BARE, BARE],
  },
  {
    name: "a board: a column and a card's values",
    draw: () => pane("/node/board"),
    says: [BARE, BARE, BARE],
  },
  { name: "a query's conditions", draw: () => pane("/node/query"), says: [BARE, BARE] },
  {
    name: "a query's walk: the node it starts at and the field it follows",
    draw: () => pane("/node/walk"),
    says: [BARE, BARE],
  },
  { name: "a tag's own fields", draw: () => pane("/node/t.templated"), says: [BARE] },
  {
    name: "a page's References: the field one points here through",
    draw: () => pane("/node/related"),
    press: ".references-section h2 button",
    says: [BARE, BARE],
  },
  { name: "a canvas's card", draw: () => pane("/canvas/canvas"), says: [BARE] },
  {
    name: "an ontology: what it includes and extends, its warnings, what it leaves out",
    draw: () => pane("/o/onto"),
    says: [BARE, BARE, BARE, BARE, BARE],
  },
  { name: "a graph's legend, of two nodes", draw: () => pane("/graph/graph"), says: [BARE, BARE] },
  { name: "a graph's legend, by tag", draw: () => pane("/graph/graph-by-tag"), says: [BARE] },
  { name: "a pin", draw: () => <Sidebar />, says: [BARE] },
  {
    name: "a chart's heading",
    draw: () => (
      <ViewSlot<ChartParams>
        view={ChartView}
        params={{ source: GONE_NODE, spec: { mark: "bar", encoding: {} } }}
        placement="page"
        fallback={<p>No chart view</p>}
      />
    ),
    says: [BARE],
  },
];

/** The attributes a person reads or hears. */
const SAID_IN = ["title", "aria-label", "alt", "placeholder", "aria-description"];

describe("a reference to a deleted node", () => {
  let dom: InstalledDom;
  let container: HTMLDivElement;
  let root: Root;

  beforeAll(() => {
    dom = installDomGlobals();
    const g = globalThis as Record<string, unknown>;
    g.IS_REACT_ACT_ENVIRONMENT = true;
    g.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
    syncPagePlugins([
      ...CORE_UI_PLUGINS,
      outlineUiPlugin,
      collectionsUiPlugin,
      canvasUiPlugin,
      graphUiPlugin,
      chartUiPlugin,
    ]);
  });
  afterAll(() => {
    syncUiPlugins([]);
    delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
    dom.restore();
  });
  beforeEach(() => {
    resetOutlineStore();
    const seed = bundledSeed(AT).map((node) =>
      node.id === SYSTEM_IDS.pinnedRoot ? { ...node, children: ["pin"] } : node,
    );
    useGraphStore.getState().hydrateFromWire([...seed, ...NODES], 1, "fixtures");
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  /** The runs of text drawn, each with the element that holds it. */
  function runs(): { readonly text: string; readonly holder: Element }[] {
    const walk = document.createTreeWalker(container, 4 /* NodeFilter.SHOW_TEXT */);
    const found = [];
    for (let node = walk.nextNode(); node !== null; node = walk.nextNode()) {
      const holder = node.parentElement;
      if (holder !== null) found.push({ text: node.textContent ?? "", holder });
    }
    return found;
  }

  it.each(SURFACES)("$name", async ({ draw, press, says }) => {
    // A query's page draws its conditions while its builder is open.
    for (const query of ["query", "walk"])
      useOutlineStore.getState().setQueryBuilder(query, { open: true, tab: "conditions" });
    await act(async () => root.render(draw()));
    const marks = () => [...container.querySelectorAll("[data-ref-state]")];
    if (press !== undefined) {
      const button = () => container.querySelector<HTMLElement>(press);
      await until(() => button() !== null);
      await act(async () => button()?.click());
    }
    await until(() => marks().length >= says.length);

    expect(marks().map((mark) => mark.textContent)).toEqual(says);
    for (const mark of marks()) {
      expect(mark.getAttribute("data-ref-state")).toBe("gone");
      // The word says it; after a name, the tooltip does.
      expect(mark.getAttribute("title")).toBe(mark.textContent === BARE ? null : "Deleted");
      // It opens nothing.
      expect(mark.hasAttribute("href")).toBe(false);
    }

    // No id, seen or read out.
    const attributes = [...container.querySelectorAll("*")].flatMap((el) =>
      SAID_IN.flatMap((name) => el.getAttribute(name) ?? []),
    );
    expect(attributes.filter((said) => GONE_ID.test(said))).toEqual([]);
    expect(runs().filter(({ text }) => GONE_ID.test(text))).toEqual([]);

    // Named nowhere without the look, but where only a string fits: the page's crumb.
    const unmarked = runs().filter(
      ({ text, holder }) =>
        /\b(?:Ghost|deleted)\b/.test(text) &&
        holder.closest('[data-ref-state], nav[aria-label="Breadcrumb"]') === null,
    );
    expect(unmarked.map(({ text }) => text)).toEqual([]);
  });

  it("is not what words typed between brackets are: they name nothing, and read as words", async () => {
    await act(async () => root.render(pane("/node/words")));
    const title = () => container.querySelector('[data-zoom-title="true"]');
    await until(() => title() !== null);
    expect(title()?.textContent).toBe("Read Reading list and its page");
    expect(
      title()?.querySelectorAll("[data-ref-state], [data-kb-ref-id], a, [title]"),
    ).toHaveLength(0);
  });
});
