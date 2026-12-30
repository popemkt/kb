/**
 * What is in Trash is on no list the page draws (DESIGN.md → Removal → Out
 * of sight): a graph in which each thing a surface lists stands once live
 * and once in Trash, each surface drawn as a pane draws it, and one check
 * over all of them. It names what is live, and nothing that is in Trash.
 *
 * A surface joins by a row of {@link SURFACES}. A list that is no text, or
 * is offered by a picker alone, is held beside its reader.
 */
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { bundledSeed } from "@kb/bundled";
import { canvasUiPlugin } from "@kb/canvas-ui";
import { collectionsUiPlugin } from "@kb/collections-ui";
import type { WireNode } from "@kb/contracts";
import { graphUiPlugin } from "@kb/graph-ui";
import { type PropValue, SYSTEM_IDS, viewOptionId } from "@kb/model";
import { ONTOLOGY_IDS } from "@kb/ontologies";
import { ontologyUiPlugin } from "@kb/ontologies-ui";
import { syncUiPlugins } from "@kb/ui-sdk";
import { installDomGlobals, type InstalledDom } from "@kb/ui-test-kit";
import { PaneFrame } from "@/components/layout/pane-frame";
import { CommandPalette } from "@/components/palette/command-palette";
import { Sidebar } from "@/components/sidebar/sidebar";
import { useGraphStore } from "@/stores/graph.store";
import { useUiStore } from "@/stores/ui.store";
import { resetOutlineStore } from "@/test-support/outline-store";
import { outlineUiPlugin } from "@/test-support/outline-plugin";
import { syncPagePlugins } from "@/test-support/page-plugins";
import { until } from "@/test-support/until";
import { CORE_UI_PLUGINS } from "@/ui-plugins";

const AT = "2026-12-27T00:00:00.000Z";
const FRUIT = `[:find ?id :where [?n :f/${SYSTEM_IDS.typeField} ?t] [?t :node/id "t.fruit"] [?n :node/id ?id]]`;

const ref = (v: string): PropValue => ({ t: "ref", v });
const str = (v: string): PropValue => ({ t: "str", v });
const tagged = (tag: string): WireNode["props"] => ({ [SYSTEM_IDS.typeField]: [ref(tag)] });
const wire = (
  id: string,
  text: string,
  props: WireNode["props"] = {},
  children: string[] = [],
): WireNode => ({ id, text, props, children, createdAt: AT, updatedAt: AT });

/** One of each thing a surface lists, its name beginning with `name`. */
const things = (key: string, name: string): readonly WireNode[] => [
  wire(`${key}.fruit`, `${name} one, on [[target]]`, tagged("t.fruit"), [`${key}.under`]),
  wire(`${key}.under`, `${name} under, on [[target]]`, tagged("t.fruit")),
  wire(`${key}.words`, `${name} words, on Target place`),
  wire(`${key}.tagged`, `${name} of a tag in Trash`, tagged("t.old")),
  wire(`${key}.canvas`, `${name} canvas`, {
    ...tagged("sys.tag.canvas"),
    "sys.f.canvas": [str('{"nodes":[],"edges":[]}')],
  }),
  wire(`${key}.onto`, `${name} ontology`, tagged(ONTOLOGY_IDS.ontologyTag)),
  wire(`${key}.graph`, `${name} graph`, {
    [SYSTEM_IDS.viewField]: [ref(viewOptionId("graph.force2d"))],
  }),
  wire(`${key}.pin`, "", { [SYSTEM_IDS.refTargetField]: [ref(`${key}.fruit`)] }),
];
/** What `things` puts at the top: all but what is under another. */
const roots = (key: string): string[] =>
  things(key, "").flatMap(({ id }) => (id === `${key}.under` || id === `${key}.pin` ? [] : [id]));

const NODES: readonly WireNode[] = [
  wire("t.fruit", "fruit", tagged(SYSTEM_IDS.tag)),
  wire("t.old", "old", tagged(SYSTEM_IDS.tag)),
  wire("target", "Target place"),
  wire("query", "All of it", { [SYSTEM_IDS.queryField]: [str(FRUIT)] }),
  wire("onto", "Everything", {
    ...tagged(ONTOLOGY_IDS.ontologyTag),
    [ONTOLOGY_IDS.ontoIncludeField]: [ref("t.fruit"), ref("t.old")],
    [ONTOLOGY_IDS.ontoMemberField]: [ref("live.words"), ref("gone.words")],
  }),
  ...things("live", "Live"),
  ...things("gone", "Binned"),
];

const pane = (path: string) => <PaneFrame path={path} />;

interface Surface {
  readonly name: string;
  readonly draw: () => ReactElement;
  /** What is pressed first, where the surface rests closed. */
  readonly press?: string;
  /** The live ones it lists. */
  readonly lists: readonly string[];
}

const SURFACES: readonly Surface[] = [
  { name: "a query's rows", draw: () => pane("/node/query"), lists: ["Live one", "Live under"] },
  {
    name: "a page's References",
    draw: () => pane("/node/target"),
    press: ".references-section h2 button",
    lists: ["Live one", "Live under"],
  },
  {
    name: "the sidebar: pins, recent pages, canvases, ontologies and graphs",
    draw: () => {
      localStorage.setItem("kb-recent", JSON.stringify(["gone.words", "live.words"]));
      return <Sidebar />;
    },
    lists: ["Live one", "Live words", "Live canvas", "Live ontology", "Live graph"],
  },
  { name: "the canvases", draw: () => pane("/canvas"), lists: ["Live canvas"] },
  { name: "the ontologies", draw: () => pane("/o"), lists: ["Live ontology"] },
  {
    name: "an ontology's members: by a tag, by one in Trash, and pinned",
    draw: () => pane("/o/onto"),
    lists: ["Live one", "Live under", "Live of a tag in Trash", "Live words"],
  },
  {
    name: "search",
    draw: () => {
      useUiStore.setState({ globalPaletteQuery: "one" });
      return <CommandPalette onClose={() => undefined} />;
    },
    lists: ["Live one"],
  },
];

describe("what is in Trash", () => {
  let dom: InstalledDom;
  let container: HTMLDivElement;
  let root: Root;

  beforeAll(() => {
    dom = installDomGlobals();
    const g = globalThis as Record<string, unknown>;
    g.IS_REACT_ACT_ENVIRONMENT = true;
    g.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
    g.localStorage = dom.window.localStorage;
    syncPagePlugins([
      ...CORE_UI_PLUGINS,
      outlineUiPlugin,
      ontologyUiPlugin,
      collectionsUiPlugin,
      canvasUiPlugin,
      graphUiPlugin,
    ]);
  });
  afterAll(() => {
    syncUiPlugins([]);
    delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
    dom.restore();
  });
  beforeEach(() => {
    resetOutlineStore();
    const children = new Map<string, string[]>([
      [SYSTEM_IDS.trash, ["t.old", ...roots("gone")]],
      [SYSTEM_IDS.pinnedRoot, ["live.pin", "gone.pin"]],
    ]);
    const seed = bundledSeed(AT).map((node) => ({
      ...node,
      children: [...(children.get(node.id) ?? node.children)],
    }));
    useGraphStore.getState().hydrateFromWire([...seed, ...NODES], 1, "fixtures");
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it.each(SURFACES)("is not among $name", async ({ draw, press, lists }) => {
    await act(async () => root.render(draw()));
    if (press !== undefined) {
      const button = () => container.querySelector<HTMLElement>(press);
      await until(() => button() !== null);
      await act(async () => button()?.click());
    }
    await until(() => lists.every((name) => document.body.textContent.includes(name)));
    expect(document.body.textContent).not.toContain("Binned");
  });

  it("is a page like any other, opened by its id, with what is under it", async () => {
    await act(async () => root.render(pane("/node/gone.fruit")));
    await until(() => container.textContent.includes("Binned under"));
    expect(container.textContent).toContain("Binned one, on Target place");
  });
});
