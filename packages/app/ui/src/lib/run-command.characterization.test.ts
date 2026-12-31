import { ONTOLOGY_IDS } from "@kb/ontologies";
import { ontologyScope, ontologyUiPlugin } from "@kb/ontologies-ui";
/**
 * Characterization of palette-command routing (closed gap
 * [[01M1MGCRNVNBE5HW27Z83PK67B]]).
 *
 * One case per `sys.command` id: what running it does, and what it toasts when
 * it cannot. The chain becomes a registry lookup, so this is the gate — the
 * assertions must pass unchanged; only `run` below rebinds, because gap
 * [[01M1RXMQPVJKREGDS7D37J1MWN]] moves the state from the runner's own imports
 * to an argument.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mutations } from "@/actions/mutations";
import {
  SYSTEM_IDS,
  defaultViewIdOf,
  fieldTypeValue,
  extensionNodeId,
  viewOptionId,
  viewOptionOf,
} from "@kb/model";
import { designSystemOptionId } from "@kb/appearance";
import type { WireNode } from "@kb/contracts";
import { fixtureGraph } from "@/api/fixture-graph";
import { syncUiPlugins, WORKSPACE_ROOT_ID, type CommandContext } from "@kb/ui-sdk";
import { useDebugFieldsStore } from "@/stores/debug-fields.store";
import { useWorkspaceStore } from "@/stores/workspace.store";
import { useGraphStore } from "@/stores/graph.store";
import { pageCommandApi, pageCommandTarget } from "@/stores/page-commands";
import { usePrefsStore } from "@/stores/prefs.store";
import { useUiStore } from "@/stores/ui.store";
import { installDomGlobals } from "@kb/ui-test-kit";
import { resetOutlineStore, rowClosed } from "@/test-support/outline-store";
import { offeredCommands, runCommand } from "@/lib/commands";
import { DEFAULT_QUERY_EDN } from "@/lib/query-node";
import { bundledSeed } from "@kb/bundled";
import { syncPagePlugins } from "@/test-support/page-plugins";
import { outlineNodes, useOutlineStore } from "@kb/outline-ui";
import { outlineUiPlugin } from "@/test-support/outline-plugin";
import { collectionsUiPlugin } from "@kb/collections-ui";
import { themesUiPlugin } from "@kb/themes-ui";
import { transistorUiPlugin } from "@kb/transistor-ui";
import { yorhaUiPlugin } from "@kb/yorha-ui";
import { zzzUiPlugin } from "@kb/zzz-ui";
import { designSystemsUiPlugin } from "@/design-systems";

// The outline runs as the app boots it: its frame views provided, and the
// store's row walk wired to them.
const pagePlugins = [
  designSystemsUiPlugin,
  themesUiPlugin,
  zzzUiPlugin,
  transistorUiPlugin,
  yorhaUiPlugin,
  outlineUiPlugin,
  collectionsUiPlugin,
];
beforeAll(() => syncPagePlugins([...pagePlugins, ontologyUiPlugin]));
afterAll(() => syncUiPlugins([]));

/**
 * The one line the registry refactor moved: the runner takes its state as an
 * argument now. Every assertion below is unchanged.
 */
async function run(commandId: string): Promise<void> {
  await runCommand(commandId, context());
}

/** The page's command context as it stands. */
function context(): CommandContext {
  return {
    target: pageCommandTarget(),
    outline: pageCommandApi(),
    prefs: usePrefsStore.getState(),
    ui: useUiStore.getState(),
    debugFields: useDebugFieldsStore.getState(),
    workspace: useWorkspaceStore.getState(),
    palette: { close: () => {}, openStep: () => {} },
    writes: mutations,
  };
}

/** The real `sys.*` seed plus the fixture's outline rows: commands zoom to
 * seeded roots and write seeded fields, so a partial graph would report a
 * routing failure that is really a missing node. */
function seedGraph(): WireNode[] {
  const seeded: WireNode[] = bundledSeed().map((n) => ({ ...n }));
  const seededIds = new Set(seeded.map((n) => n.id));
  // The saved-query root is created on demand, not seeded; `zoomTo` refuses an
  // id the node map does not hold, so the row has to be here to be reachable.
  seeded.push({
    id: SYSTEM_IDS.queriesRoot,
    text: "Queries",
    props: {},
    children: [],
    createdAt: "2026-08-08T05:00:00.000Z",
    updatedAt: "2026-08-08T05:00:00.000Z",
  });
  return [...seeded, ...structuredClone(fixtureGraph.nodes).filter((n) => !seededIds.has(n.id))];
}

function toasts(): string[] {
  return useUiStore.getState().toasts.map((t) => t.text);
}

function node(id: string) {
  return outlineNodes().get(id);
}

/** The view a frame's default view node names. */
function shownAs(frameId: string): string | null {
  const viewId = defaultViewIdOf(node(frameId));
  return viewId === null ? null : viewOptionOf(node(viewId));
}

/** Core's design-system setting as the graph holds it. */
function chosenDesignSystem() {
  return useGraphStore.getState().index?.getNode(extensionNodeId("core"))?.props[
    SYSTEM_IDS.designSystemField
  ];
}

describe("palette command routing (characterization)", () => {
  const dom = { restore: () => {} };

  beforeAll(() => {
    dom.restore = installDomGlobals().restore;
  });

  afterAll(() => {
    dom.restore();
  });

  beforeEach(() => {
    resetOutlineStore();
    useGraphStore.getState().hydrateFromWire(seedGraph(), fixtureGraph.rev, "fixtures");
    useUiStore.setState({
      toasts: [],
      globalPaletteOpen: false,
      viewToolbars: {},
    });
    useDebugFieldsStore.setState({ ids: new Set() });
    usePrefsStore.setState({ theme: "light", width: "centered" });
    window.history.pushState({}, "", "/");
  });

  it("add-node appends after the selected row", async () => {
    useOutlineStore.setState({ selectedNodeId: "n.root-b" });
    const before = useGraphStore.getState().wireNodes.length;
    await run(SYSTEM_IDS.cmdAddNode);
    expect(useGraphStore.getState().wireNodes.length).toBe(before + 1);
  });

  it("add-node with nothing selected mints an empty root row and jumps to it", async () => {
    const before = useGraphStore.getState().wireNodes.length;
    await run(SYSTEM_IDS.cmdAddNode);
    const after = useOutlineStore.getState();
    const graph = useGraphStore.getState();
    expect(graph.wireNodes.length).toBe(before + 1);
    expect(after.selectedNodeId).not.toBeNull();
    // What the person types is the whole text: "Untitled" is how a read view
    // shows an empty node, never a value the command writes.
    expect(node(after.selectedNodeId ?? "")?.text).toBe("");
  });

  it("add-tag mints a supertag and zooms to it", async () => {
    await run(SYSTEM_IDS.cmdAddTag);
    const zoomed = useGraphStore.getState().rootNodeId;
    expect(zoomed).not.toBe(WORKSPACE_ROOT_ID);
    expect(node(zoomed)?.text).toBe("untitled-tag");
  });

  it("define-field mints a field and zooms to it", async () => {
    await run(SYSTEM_IDS.cmdDefineField);
    const zoomed = useGraphStore.getState().rootNodeId;
    expect(node(zoomed)?.text).toBe("untitled-field");
  });

  it("go-query zooms to the saved-query root", async () => {
    await run(SYSTEM_IDS.cmdGoQuery);
    expect(useGraphStore.getState().rootNodeId).toBe(SYSTEM_IDS.queriesRoot);
  });

  it("new-query mints a query node and zooms to it", async () => {
    await run(SYSTEM_IDS.cmdNewQuery);
    const zoomed = useGraphStore.getState().rootNodeId;
    expect(zoomed).not.toBe(WORKSPACE_ROOT_ID);
    expect(node(zoomed)?.props[SYSTEM_IDS.queryField]).toEqual([
      { t: "str", v: DEFAULT_QUERY_EDN },
    ]);
  });

  it("leaves the stored commands out of the palette when their family is off", () => {
    syncPagePlugins(pagePlugins);
    try {
      const ctx = context();
      const available = offeredCommands(ctx);
      for (const id of [
        ONTOLOGY_IDS.cmdNewOntology,
        ONTOLOGY_IDS.cmdEnterOntology,
        ONTOLOGY_IDS.cmdExitOntology,
      ]) {
        expect(ctx.outline.wireNodes.some((n) => n.id === id)).toBe(true);
        expect(available.has(id)).toBe(false);
      }
    } finally {
      syncPagePlugins([...pagePlugins, ontologyUiPlugin]);
    }
  });

  it("new-ontology mints one and navigates to its page", async () => {
    await run(ONTOLOGY_IDS.cmdNewOntology);
    expect(window.location.pathname.startsWith("/o/")).toBe(true);
  });

  it("enter-ontology with none toasts an invitation", async () => {
    await run(ONTOLOGY_IDS.cmdEnterOntology);
    expect(toasts()).toEqual(["No ontologies yet — try “New ontology”"]);
    expect(window.location.pathname).toBe("/");
  });

  it("enter-ontology navigates to the one that exists", async () => {
    await run(ONTOLOGY_IDS.cmdNewOntology);
    const path = window.location.pathname;
    window.history.pushState({}, "", "/");
    await run(ONTOLOGY_IDS.cmdEnterOntology);
    expect(window.location.pathname).toBe(path);
  });

  it("exit-ontology outside an ontology toasts instead of navigating", async () => {
    await run(ONTOLOGY_IDS.cmdExitOntology);
    expect(toasts()).toEqual(["Not inside an ontology"]);
  });

  it("exit-ontology leaves another family's scope alone", async () => {
    const pageScope = { ...ontologyScope("team"), path: "/inbox/team" };
    useGraphStore.setState({ pageScope });
    window.history.pushState({}, "", pageScope.path);
    await run(ONTOLOGY_IDS.cmdExitOntology);
    expect(toasts()).toEqual(["Not inside an ontology"]);
    expect(window.location.pathname).toBe(pageScope.path);
    expect(useGraphStore.getState().pageScope).toBe(pageScope);
  });

  it("exit-ontology inside one returns to the root path", async () => {
    useGraphStore.setState({ pageScope: ontologyScope("o.some") });
    window.history.pushState({}, "", "/o/o.some");
    await run(ONTOLOGY_IDS.cmdExitOntology);
    expect(window.location.pathname).toBe("/");
  });

  it("Settings: Extensions opens Settings' Extensions part", async () => {
    await run(SYSTEM_IDS.cmdExtensions);
    expect(window.location.pathname).toBe("/settings/extensions");
  });

  it("settings opens the Settings page", async () => {
    await run(SYSTEM_IDS.cmdSettings);
    expect(window.location.pathname).toBe("/settings");
  });

  it("toggle-theme steps light → dark → system → light", async () => {
    await run(SYSTEM_IDS.cmdToggleTheme);
    expect(usePrefsStore.getState().theme).toBe("dark");
    await run(SYSTEM_IDS.cmdToggleTheme);
    expect(usePrefsStore.getState().theme).toBe("system");
    await run(SYSTEM_IDS.cmdToggleTheme);
    expect(usePrefsStore.getState().theme).toBe("light");
  });

  it("switch-design-system steps core's setting through the contributed systems and wraps", async () => {
    // Nothing chosen: the page shows the default, and the step is from it.
    await run(SYSTEM_IDS.cmdSwitchDesignSystem);
    expect(chosenDesignSystem()).toEqual([{ t: "ref", v: designSystemOptionId("themes.paper") }]);
    await run(SYSTEM_IDS.cmdSwitchDesignSystem);
    expect(chosenDesignSystem()).toEqual([
      { t: "ref", v: designSystemOptionId("themes.terminal") },
    ]);
    await run(SYSTEM_IDS.cmdSwitchDesignSystem);
    expect(chosenDesignSystem()).toEqual([{ t: "ref", v: designSystemOptionId("zzz.theme") }]);
    await run(SYSTEM_IDS.cmdSwitchDesignSystem);
    expect(chosenDesignSystem()).toEqual([
      { t: "ref", v: designSystemOptionId("transistor.theme") },
    ]);
    await run(SYSTEM_IDS.cmdSwitchDesignSystem);
    expect(chosenDesignSystem()).toEqual([{ t: "ref", v: designSystemOptionId("yorha.theme") }]);
    await run(SYSTEM_IDS.cmdSwitchDesignSystem);
    expect(chosenDesignSystem()).toEqual([{ t: "ref", v: designSystemOptionId("kb") }]);
  });

  it("toggle-width flips centered and full", async () => {
    await run(SYSTEM_IDS.cmdToggleWidth);
    expect(usePrefsStore.getState().width).toBe("full");
    await run(SYSTEM_IDS.cmdToggleWidth);
    expect(usePrefsStore.getState().width).toBe("centered");
  });

  it("undo and redo step through the page's writes, and say when there is none", async () => {
    await run(SYSTEM_IDS.cmdUndo);
    await run(SYSTEM_IDS.cmdRedo);
    expect(toasts()).toEqual(["Nothing to undo", "Nothing to redo"]);
    await mutations.deleteNode("n.root-b");
    expect(node("n.root-b")).toBeUndefined();
    await run(SYSTEM_IDS.cmdUndo);
    expect(node("n.root-b")).toBeDefined();
    await run(SYSTEM_IDS.cmdRedo);
    expect(node("n.root-b")).toBeUndefined();
  });

  it("debug-show-fields toggles the selected row's flag", async () => {
    useOutlineStore.setState({ selectedNodeId: "n.root-b" });
    await run(SYSTEM_IDS.cmdDebugShowFields);
    expect(useDebugFieldsStore.getState().ids.has("n.root-b")).toBe(true);
  });

  it("debug-show-fields prefers the selected row over the zoomed root", async () => {
    useOutlineStore.setState({ selectedNodeId: "n.root-b" });
    useGraphStore.setState({ rootNodeId: "n.root-a" });
    await run(SYSTEM_IDS.cmdDebugShowFields);
    expect(useDebugFieldsStore.getState().ids.has("n.root-b")).toBe(true);
    expect(useDebugFieldsStore.getState().ids.has("n.root-a")).toBe(false);
  });

  it("debug-show-fields falls back to the zoomed root, and toasts with neither", async () => {
    useGraphStore.setState({ rootNodeId: "n.root-a" });
    await run(SYSTEM_IDS.cmdDebugShowFields);
    expect(useDebugFieldsStore.getState().ids.has("n.root-a")).toBe(true);

    resetOutlineStore();
    await run(SYSTEM_IDS.cmdDebugShowFields);
    expect(toasts()).toEqual(["select a node first"]);
  });

  it("toggle-check toggles the selected row's box, and does nothing visible where it has none", async () => {
    // #todo's box is a `done` checkbox (DESIGN-UI.md → A tag's box).
    const graph = seedGraph().map((w) =>
      w.id === "tag.todo"
        ? {
            ...w,
            props: { ...w.props, [SYSTEM_IDS.tagCheckField]: [{ t: "ref" as const, v: "f.done" }] },
          }
        : w,
    );
    graph.push({
      id: "f.done",
      text: "done",
      props: {
        [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }],
        [SYSTEM_IDS.fieldTypeField]: [fieldTypeValue("checkbox")],
      },
      children: [],
      createdAt: "2026-08-08T05:00:00.000Z",
      updatedAt: "2026-08-08T05:00:00.000Z",
    });
    useGraphStore.getState().hydrateFromWire(graph, fixtureGraph.rev, "fixtures");
    useOutlineStore.setState({ selectedNodeId: "n.root-b" });
    await run(SYSTEM_IDS.cmdToggleCheck);
    await vi.waitFor(() =>
      expect(node("n.root-b")?.props["f.done"]).toEqual([{ t: "bool", v: true }]),
    );

    // ⌘K offers it here, where the row has a box.
    expect(offeredCommands(context()).has(SYSTEM_IDS.cmdToggleCheck)).toBe(true);

    // The box is opt-in and off: a row without one takes no write and no toast,
    // and ⌘K does not offer the command.
    useOutlineStore.setState({ selectedNodeId: "n.root-c" });
    const before = node("n.root-c")?.props;
    await run(SYSTEM_IDS.cmdToggleCheck);
    expect(toasts()).toEqual([]);
    expect(node("n.root-c")?.props).toEqual(before);
    expect(offeredCommands(context()).has(SYSTEM_IDS.cmdToggleCheck)).toBe(false);
  });

  it("expand-all and collapse-all move every expandable row in scope", async () => {
    await run(SYSTEM_IDS.cmdExpandAll);
    expect(rowClosed("n.root-a")).toBe(false);
    await run(SYSTEM_IDS.cmdCollapseAll);
    expect(rowClosed("n.root-a")).toBe(true);
  });

  it("the six view-as commands write the view onto the zoomed frame's view node", async () => {
    useGraphStore.setState({ rootNodeId: "n.root-a" });
    for (const [commandId, view] of [
      ["sys.cmd.view-as-list", "outline.list"],
      ["sys.cmd.view-as-table", "outline.table"],
      ["sys.cmd.view-as-board", "outline.board"],
      ["sys.cmd.view-as-cards", "outline.cards"],
      ["sys.cmd.view-as-detail", "collections.detail"],
      ["sys.cmd.view-as-calendar", "collections.calendar"],
    ] as const) {
      await run(commandId);
      expect(shownAs("n.root-a")).toBe(viewOptionId(view));
    }
  });

  it("view-as falls back to a selected non-sys row", async () => {
    useOutlineStore.setState({ selectedNodeId: "n.root-b" });
    await run("sys.cmd.view-as-table");
    expect(shownAs("n.root-b")).toBe(viewOptionId("outline.table"));
  });

  it("view-as with no frame toasts", async () => {
    useOutlineStore.setState({ selectedNodeId: SYSTEM_IDS.tag });
    await run("sys.cmd.view-as-list");
    expect(toasts()).toEqual(["select a frame first"]);
  });

  it("view-filter shows the target frame's view toolbar", async () => {
    useGraphStore.setState({ rootNodeId: "n.root-a" });
    await run(SYSTEM_IDS.cmdViewFilter);
    expect(useUiStore.getState().viewToolbars).toEqual({ "n.root-a": true });
  });

  it("view-filter with no frame toasts", async () => {
    await run(SYSTEM_IDS.cmdViewFilter);
    expect(toasts()).toEqual(["select a frame first"]);
    expect(useUiStore.getState().viewToolbars).toEqual({});
  });

  it("an unknown id toasts rather than failing silently", async () => {
    await run("sys.cmd.nope");
    expect(toasts()).toEqual(["Unknown command: sys.cmd.nope"]);
  });
});
