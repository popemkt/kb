/**
 * The question before what is in Trash is deleted for good (DESIGN-UI.md →
 * Trash): it says what the server says of it, `trash.list`'s answer, and the
 * call it makes holds what was shown, so a server that finds something else
 * refuses and the question is asked again with what changed.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { z } from "zod";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ActionRequest, ActionResponse, WireNode } from "@kb/contracts";
import { present, type PropValue, SYSTEM_IDS } from "@kb/model";
import { nodePurgeDef, trashListDef } from "@kb/operations";
import { getPath, syncUiPlugins } from "@kb/ui-sdk";
import { installDomGlobals, type InstalledDom } from "@kb/ui-test-kit";
import { nodePath, singlePane } from "@kb/views";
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
  let purges: ActionRequest[] = [];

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
      const gone = Object.fromEntries(ids.map((each) => [each, holds[each] ?? "as it was"]));
      return said({
        on: true,
        items: items.filter((each) => ids.includes(each.id)),
        referrers,
        seen: { texts: {}, values: {}, gone },
      } satisfies Shown);
    }
    if (id !== nodePurgeDef.id) return said({});
    purges.push(request);
    const stale = Object.entries(request.seen?.gone ?? {}).some(
      ([each, digest]) => digest !== (holds[each] ?? "as it was"),
    );
    if (stale) return { status: "failed", id, code: "conflict", message: "it changed" };
    const { ids } = nodePurgeDef.inputSchema.parse(request.input);
    return said({ ids });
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
    purges = [];
    resetPushLaneForTests();
    resetOutlineStore();
    useUiStore.setState({ purgeAsked: null, toasts: [] });
    const nodes = withTrash([wire("n.plan", "Plan", ["n.step"]), wire("n.memo", "Memo")], true);
    const trash = present(
      nodes.find(({ id }) => id === SYSTEM_IDS.trash),
      "Trash",
    );
    useGraphStore
      .getState()
      .hydrateFromWire(
        [
          ...nodes.map((node) =>
            node.id === "n.plan" || node.id === "n.memo"
              ? { ...node, props: { [SYSTEM_IDS.trashAtField]: [day] } }
              : node === trash
                ? { ...trash, children: ["n.plan", "n.memo"] }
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

  it("names what goes and who refers to it, and purges what was shown", async () => {
    referrers = { count: 7, first: [{ id: "n.x", text: "Weekly" }] };
    await ask("n.plan", "n.memo");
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
    expect(said).toMatchObject({ text: "Deleted 2 nodes for good" });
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

  it("leaves in Trash what cannot go, with why, and purges the rest", async () => {
    items = [item("n.plan", "Plan", { refused: "n.x uses it as a tag" }), item("n.memo", "Memo")];
    await ask("n.plan", "n.memo");
    expect(part("stays")).toEqual(["Plann.x uses it as a tag"]);
    expect(part("items")).toEqual(["Memo"]);
    await press("Delete for good");
    await until(isClosed);
    expect(purges).toMatchObject([{ input: { ids: ["n.memo"] } }]);
  });

  it("offers no deletion where nothing can go", async () => {
    items = [item("n.plan", "Plan", { refused: "n.x uses it as a tag" })];
    await ask("n.plan");
    expect(button("Delete for good")).toBeUndefined();
    await press("Cancel");
    expect(isClosed()).toBe(true);
    expect(purges).toEqual([]);
  });

  it("goes to Trash from the page of a node it deletes", async () => {
    const layout = singlePane({ id: "main", path: nodePath("n.step") });
    act(() => useWorkspaceStore.setState({ layout, focused: "main" }));
    await ask("n.plan");
    await press("Delete for good");
    await until(isClosed);
    expect(getPath()).toBe(nodePath(SYSTEM_IDS.trash));
  });
});
