/**
 * The workspace's arrangement and focus: per device, the URL naming the
 * focused pane, and "Save workspace" writing a layout node through the one
 * check a proposed view goes through (`view.propose`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { present } from "@kb/model";
import { LayoutView, layoutPanes, type LayoutTree } from "@kb/views";
import { installDomGlobals, type InstalledDom } from "@kb/ui-test-kit";
import { ontologyUiPlugin } from "@kb/ontologies-ui";
import { layoutUiPlugin } from "@/components/layout/plugin";
import { paneSubjects } from "@/stores/page-commands";
import { syncPagePlugins } from "@/test-support/page-plugins";
import type * as Runtime from "@/session/runtime";

const invoke = vi.fn();
vi.mock("@/session/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof Runtime>()),
  invoke: (id: string, input: unknown) => invoke(id, input),
  invokeLocal: ({ id, input }: { id: string; input: unknown }) => invoke(id, input),
  commitLocal: async ({ id, input }: { id: string; input: unknown }) => ({
    receipt: await invoke(id, input),
    touched: [],
    placed: null,
    commits: [],
  }),
  invokeSettled: async ({ id, input }: { id: string; input: unknown }) => {
    const receipt = await invoke(id, input);
    return { receipt, settled: Promise.resolve(receipt), commits: [] };
  },
}));

const { getPath, navigate } = await import("@kb/ui-sdk");
const { useUiStore } = await import("@/stores/ui.store");
const { startWorkspace, useWorkspaceStore, WORKSPACE_STORAGE_KEY } =
  await import("@/stores/workspace.store");

const paths = () => layoutPanes(useWorkspaceStore.getState().layout).map((pane) => pane.path);

describe("the workspace", () => {
  let dom: InstalledDom;
  let stop: () => void;

  beforeEach(() => {
    dom = installDomGlobals();
    syncPagePlugins([layoutUiPlugin, ontologyUiPlugin]);
    window.history.pushState({}, "", "/");
    useWorkspaceStore.setState({ layout: { tabs: [{ id: "main", path: "/" }] }, focused: "main" });
    stop = startWorkspace();
    invoke.mockReset();
  });

  afterEach(() => {
    stop();
    dom.restore();
  });

  it("opens beside the pane asked, focuses it and names it in the URL", () => {
    const id = useWorkspaceStore.getState().openBeside("main", "/node/n.a");
    expect(id).toBe("p2");
    expect(useWorkspaceStore.getState().focused).toBe("p2");
    expect(getPath()).toBe("/node/n.a");
    expect(JSON.parse(window.localStorage.getItem(WORKSPACE_STORAGE_KEY) ?? "{}")).toMatchObject({
      focused: "p2",
    });
  });

  it("moves the focused pane by the URL, and another pane without touching it", () => {
    useWorkspaceStore.getState().openBeside("main", "/node/n.a");
    navigate("/graph");
    expect(paths()).toEqual(["/", "/graph"]);
    useWorkspaceStore.getState().navigatePane("main", "/canvas");
    expect(paths()).toEqual(["/canvas", "/graph"]);
    expect(getPath()).toBe("/graph");
  });

  it("closing the focused pane focuses its neighbour, and the last pane stays", () => {
    useWorkspaceStore.getState().openBeside("main", "/node/n.a");
    useWorkspaceStore.getState().close("p2");
    expect(useWorkspaceStore.getState().focused).toBe("main");
    expect(getPath()).toBe("/");
    useWorkspaceStore.getState().close("main");
    expect(paths()).toEqual(["/"]);
  });

  it("replaces the arrangement with a saved layout, focusing its first pane", () => {
    const saved: LayoutTree = {
      split: "column",
      children: [{ tabs: [{ id: "x", path: "/graph" }] }, { tabs: [{ id: "y", path: "/canvas" }] }],
    };
    useWorkspaceStore.getState().replace(saved);
    expect(useWorkspaceStore.getState().layout).toEqual(saved);
    expect(useWorkspaceStore.getState().focused).toBe("x");
    expect(getPath()).toBe("/graph");
  });

  it("saves the arrangement as a layout node through view.propose, the zoom kept as its node", async () => {
    useWorkspaceStore.getState().navigatePane("main", "/outline/n.zoomed");
    useWorkspaceStore.getState().openBeside("main", "/graph");
    invoke.mockImplementation((_action: string, { id }: { id: string }) =>
      Promise.resolve({
        status: "succeeded",
        id: "view.propose",
        output: { id },
      }),
    );
    const saved = await useWorkspaceStore.getState().save("Morning");
    expect(saved).toEqual(expect.any(String));
    expect(invoke).toHaveBeenCalledWith("view.propose", {
      id: saved,
      view: LayoutView.id,
      text: "Morning",
      params: {
        root: {
          split: "row",
          children: [
            { tabs: [{ id: "main", path: "/node/n.zoomed" }] },
            { tabs: [{ id: "p2", path: "/graph" }] },
          ],
        },
      },
    });
  });

  it.each(["outline", "%6Futline"])(
    "keeps the graph and scoped home for %s beside a real zoom when saved and reopened",
    async (id) => {
      const scope = `/o/${id}`;
      const graph = `${scope}/graph`;
      const home = `${scope}/outline`;
      const { replace, save } = useWorkspaceStore.getState();
      replace({
        split: "row",
        children: [
          { tabs: [{ id: "graph", path: graph }] },
          { tabs: [{ id: "home", path: home }] },
          { tabs: [{ id: "zoom", path: `${home}/n%2Ezoomed` }] },
        ],
      });
      const subjects = { graph: "outline", home: "outline", zoom: "n.zoomed" };
      expect(Object.fromEntries(paneSubjects())).toEqual(subjects);
      let saved: LayoutTree | undefined;
      invoke.mockImplementation(
        (_action: string, input: { id: string; params: { root: LayoutTree } }) => {
          saved = input.params.root;
          return Promise.resolve({
            status: "succeeded",
            id: "view.propose",
            output: { id: input.id },
          });
        },
      );
      await save("Scoped");
      replace({ tabs: [{ id: "main", path: "/" }] });
      replace(present(saved, "saved layout"));
      expect(paths()).toEqual([graph, home, "/node/n.zoomed"]);
      expect(Object.fromEntries(paneSubjects())).toEqual(subjects);
    },
  );

  it("says why a save was refused, and saves nothing", async () => {
    invoke.mockResolvedValue({
      status: "failed",
      id: "view.propose",
      code: "invalid_input",
      message: "nope",
    });
    await expect(useWorkspaceStore.getState().save("Broken")).resolves.toBeNull();
    expect(useUiStore.getState().toasts.at(-1)?.text).toContain("nope");
  });
});
