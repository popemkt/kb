/**
 * The question before what is in Trash is deleted for good (DESIGN-UI.md →
 * Trash): it says what the server says of it, `trash.list`'s answer, and the
 * call it makes holds what was shown, so a server that finds something else
 * refuses and the question is asked again with what changed.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { z } from "zod";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionRequest, ActionResponse, WireNode } from "@kb/contracts";
import { present, type PropValue, SYSTEM_IDS } from "@kb/model";
import { nodePurgeDef, trashListDef } from "@kb/operations";
import { ActionApproval, getPath, syncUiPlugins } from "@kb/ui-sdk";
import { installDomGlobals, type InstalledDom } from "@kb/ui-test-kit";
import { layoutPanes, nodePath, openBeside, singlePane } from "@kb/views";
import { setPostAction } from "@/api/action";
import { resetPushLaneForTests } from "@/session/runtime";
import { useGraphStore } from "@/stores/graph.store";
import { useUiStore } from "@/stores/ui.store";
import { useWorkspaceStore } from "@/stores/workspace.store";
import { resetOutlineStore } from "@/test-support/outline-store";
import { outlineUiPlugin } from "@/test-support/outline-plugin";
import { syncPagePlugins } from "@/test-support/page-plugins";
import { withTrash } from "@/test-support/trash-graph";
import { until } from "@/test-support/until";
import { CORE_UI_PLUGINS } from "@/ui-plugins";
import { PurgeAsked } from "./purge-asked";

type Shown = z.infer<typeof trashListDef.outputSchema>;

const AT = "2026-12-27T00:00:00.000Z";
const ROWS = Array.from({ length: 20 }, (_, at) => `n.row${at}`);
const day: PropValue = { t: "date", v: "2026-12-27" };
const wire = (id: string, text: string, children: string[] = []): WireNode => ({
  id,
  text,
  props: {},
  children,
  createdAt: AT,
  updatedAt: AT,
});

const item = (id: string, text: string, more: Partial<Shown["items"][number]> = {}) => ({
  id,
  text,
  nodes: 1,
  at: "2026-12-27",
  from: null,
  referrers: { count: 0, first: [] },
  refused: null,
  ...more,
});

describe("the question before a node is deleted for good", () => {
  let dom: InstalledDom;
  let container: HTMLDivElement;
  let root: Root;
  /** What the server says of each node in Trash, who refers to them, and what each holds. */
  let items: Shown["items"] = [];
  let referrers: Shown["referrers"];
  let holds: Record<string, string> = {};
  /** What has gone from the server, which this page has not heard of. */
  let gone: ReadonlySet<string> = new Set();
  let purges: ActionRequest[] = [];
  /** The nodes the server was asked of, each time. */
  let listed: string[][] = [];

  const missing = (id: string, ids: readonly string[]): ActionResponse | undefined => {
    const first = ids.find((each) => gone.has(each));
    if (first === undefined) return undefined;
    return {
      status: "failed",
      id,
      code: "not_found",
      message: `node not found: ${first}`,
      details: { id: first },
    };
  };
  const answered = (request: ActionRequest): ActionResponse => {
    const { id } = request;
    const said = (output: unknown): ActionResponse => ({
      status: "succeeded",
      id,
      output,
      rev: 1,
    });
    if (id === trashListDef.id) {
      const { ids = [] } = trashListDef.inputSchema.parse(request.input);
      listed.push(ids);
      const held = Object.fromEntries(ids.map((each) => [each, holds[each] ?? "as it was"]));
      const refused = missing(id, ids);
      if (refused !== undefined) return refused;
      return said({
        on: true,
        items: items.filter((each) => ids.includes(each.id)),
        referrers,
        seen: { texts: {}, values: {}, gone: held },
      } satisfies Shown);
    }
    if (id !== nodePurgeDef.id) return said({});
    purges.push(request);
    const stale = Object.entries(request.seen?.gone ?? {}).some(
      ([each, digest]) => digest !== (holds[each] ?? "as it was"),
    );
    if (stale) return { status: "failed", id, code: "conflict", message: "it changed" };
    const { ids } = nodePurgeDef.inputSchema.parse(request.input);
    const deleted = items.reduce((sum, each) => sum + (ids.includes(each.id) ? each.nodes : 0), 0);
    return missing(id, ids) ?? said({ deleted, referrers: { count: 0, first: [] } });
  };

  beforeAll(() => {
    dom = installDomGlobals();
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    syncPagePlugins([...CORE_UI_PLUGINS, outlineUiPlugin]);
    setPostAction((request) => Promise.resolve(answered(request)));
  });
  afterAll(() => {
    syncUiPlugins([]);
    dom.restore();
  });
  beforeEach(() => {
    items = [item("n.plan", "Plan", { nodes: 3 }), item("n.memo", "Memo")];
    referrers = { count: 0, first: [] };
    holds = {};
    gone = new Set();
    purges = [];
    listed = [];
    resetPushLaneForTests();
    resetOutlineStore();
    useUiStore.setState({ purgeAsked: null, toasts: [] });
    const there = ["n.plan", "n.memo", ...ROWS];
    const nodes = withTrash(
      [
        wire("n.plan", "Plan", ["n.step"]),
        wire("n.memo", "Memo"),
        ...ROWS.map((id) => wire(id, id)),
      ],
      true,
    );
    const trash = present(
      nodes.find(({ id }) => id === SYSTEM_IDS.trash),
      "Trash",
    );
    useGraphStore
      .getState()
      .hydrateFromWire(
        [
          ...nodes.map((node) =>
            there.includes(node.id)
              ? { ...node, props: { [SYSTEM_IDS.trashAtField]: [day] } }
              : node === trash
                ? { ...trash, children: there }
                : node,
          ),
          wire("n.step", "First step"),
        ],
        1,
        "fixtures",
      );
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() => root.render(<PurgeAsked />));
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const part = (name: string) =>
    [...container.querySelectorAll(`[data-purge="${name}"] li`)].map((each) => each.textContent);
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find((each) => each.textContent === label);
  const ask = async (...ids: string[]) => {
    act(() => useUiStore.getState().askPurge(ids));
    await until(() => container.querySelector("[data-purge]") !== null);
  };
  const press = (label: string) => act(async () => present(button(label), label).click());
  const isClosed = () => container.querySelector('[role="dialog"]') === null;

  it("says how much goes and who refers to it before what goes, and purges what was shown", async () => {
    referrers = { count: 7, first: [{ id: "n.x", text: "Weekly" }] };
    await ask("n.plan", "n.memo");
    const parts = [...container.querySelectorAll<HTMLElement>("[data-purge]")];
    expect(parts.map((each) => each.dataset.purge)).toEqual(["count", "referrers", "items"]);
    expect(parts[0]?.textContent).toBe("4 nodes");
    expect(part("items")).toEqual(["Plan3 nodes", "Memo"]);
    expect(part("referrers")).toEqual(["Weekly", "+6"]);
    expect(purges).toEqual([]);
    await press("Delete for good");
    await until(isClosed);
    expect(purges).toMatchObject([
      {
        input: { ids: ["n.plan", "n.memo"] },
        seen: { gone: { "n.plan": "as it was", "n.memo": "as it was" } },
      },
    ]);
    const [said] = useUiStore.getState().toasts;
    expect(said).toMatchObject({ text: "Deleted 4 nodes for good" });
    // Nothing takes it back.
    expect(said?.action).toBeUndefined();
  });

  it("asks again when it is not what was shown, and says what changed", async () => {
    await ask("n.plan", "n.memo");
    expect(part("changed")).toEqual([]);
    holds = { "n.memo": "written since" };
    await press("Delete for good");
    await until(() => part("changed").length > 0);
    expect(part("changed")).toEqual(["Memo"]);
    // Said to who does not see it, and the keyboard is where it opened.
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("Changed sinceMemo");
    expect(document.activeElement).toBe(button("Cancel"));
    expect(useUiStore.getState().toasts).toEqual([]);
    await press("Delete for good");
    await until(isClosed);
    expect(purges.at(-1)?.seen?.gone).toMatchObject({ "n.memo": "written since" });
  });

  it("asks again without what went meanwhile, by the name it had", async () => {
    await ask("n.plan", "n.memo");
    gone = new Set(["n.memo"]);
    await press("Delete for good");
    await until(() => part("changed").length > 0);
    expect(part("changed")).toEqual(["Memo"]);
    expect(part("items")).toEqual(["Plan3 nodes"]);
    // It has gone from this page too by the next answer.
    const { wireNodes, refreshFromWire } = useGraphStore.getState();
    act(() =>
      refreshFromWire(
        wireNodes.filter(({ id }) => id !== "n.memo"),
        2,
      ),
    );
    gone = new Set(["n.plan", "n.memo"]);
    await press("Delete for good");
    await until(() => button("Delete for good") === undefined);
    expect(part("changed")).toEqual(["Plan"]);
    expect(document.activeElement).toBe(button("Cancel"));
  });

  it("names a few of many, and counts them all", async () => {
    items = ROWS.map((id) => item(id, id, { nodes: 2 }));
    await ask(...ROWS);
    expect(container.querySelector('[data-purge="count"]')?.textContent).toBe("40 nodes");
    expect(part("items")).toHaveLength(6);
    expect(part("items").at(-1)).toBe("+15");
  });

  it.each(["n.x uses it as a tag", "n.step: kept by Kitty"])(
    "leaves in Trash what cannot go (%s) and purges the rest",
    async (refused) => {
      items = [item("n.plan", "Plan", { nodes: 2, refused }), item("n.memo", "Memo")];
      await ask("n.plan", "n.memo");
      expect(part("stays")).toEqual([`Plan${refused}`]);
      expect(part("items")).toEqual(["Memo"]);
      // Who refers to what goes, and whether it can, depend on what goes with it.
      expect(listed).toEqual([["n.plan", "n.memo"], ["n.memo"]]);
      await press("Delete for good");
      await until(isClosed);
      expect(purges).toMatchObject([{ input: { ids: ["n.memo"] } }]);
    },
  );

  describe.each(["agent", "script"] as const)("a call the %s makes", (actor) => {
    const answer = vi.fn();
    const review = async (...ids: string[]) => {
      const invocation = { id: nodePurgeDef.id, actor, input: { ids } };
      act(() => root.render(<ActionApproval invocation={invocation} answer={answer} />));
      await until(() => container.querySelector('[data-purge], [role="alert"]') !== null);
      return invocation;
    };
    beforeEach(() => answer.mockReset());

    it("is shown as a person's is, and approved as it was made", async () => {
      referrers = { count: 1, first: [{ id: "n.x", text: "Weekly" }] };
      const invocation = await review("n.plan", "n.memo");
      expect(part("items")).toEqual(["Plan3 nodes", "Memo"]);
      expect(part("referrers")).toEqual(["Weekly"]);
      expect(container.textContent).not.toContain("n.plan");
      await press("Delete for good");
      expect(answer.mock.calls).toEqual([[true, invocation]]);
    });

    it("cannot be approved where one it names cannot go, which it says", async () => {
      items = [item("n.plan", "Plan", { refused: "n.x uses it as a tag" }), item("n.memo", "Memo")];
      await review("n.plan", "n.memo");
      expect(part("stays")).toEqual(["Plann.x uses it as a tag"]);
      expect(part("items")).toEqual([]);
      expect(button("Delete for good")).toBeUndefined();
      expect(button("Decline")).toBeDefined();
    });

    it("cannot be approved where one it names is not in Trash", async () => {
      gone = new Set(["n.memo"]);
      await review("n.plan", "n.memo");
      expect(container.querySelector('[role="alert"]')?.textContent).toBe("Memo is not in Trash");
      expect(button("Delete for good")).toBeUndefined();
    });
  });

  it("offers no deletion where nothing can go", async () => {
    items = [item("n.plan", "Plan", { refused: "n.x uses it as a tag" })];
    await ask("n.plan");
    expect(button("Delete for good")).toBeUndefined();
    await press("Cancel");
    expect(isClosed()).toBe(true);
    expect(purges).toEqual([]);
  });

  it("goes to Trash in every pane that shows a node it deletes, or one under it", async () => {
    const one = singlePane({ id: "main", path: nodePath("n.step") });
    const two = openBeside(one, "main", { id: "beside", path: nodePath("n.plan") });
    const layout = openBeside(two, "beside", { id: "other", path: nodePath("n.memo") });
    act(() => useWorkspaceStore.setState({ layout, focused: "main" }));
    await ask("n.plan");
    await press("Delete for good");
    await until(isClosed);
    expect(getPath()).toBe(nodePath(SYSTEM_IDS.trash));
    const paths = layoutPanes(useWorkspaceStore.getState().layout).map(({ id, path }) => [
      id,
      path,
    ]);
    // The focused pane moves by the address bar, which the workspace follows (`startWorkspace`).
    expect(Object.fromEntries(paths)).toMatchObject({
      beside: nodePath(SYSTEM_IDS.trash),
      other: nodePath("n.memo"),
    });
  });
});
