/**
 * A pasted tree is one write to the person (DESIGN-UI.md → Paste and drop):
 * it takes the place of the empty row it was pasted in once the server has
 * taken it, and one undo step, there from when it is drawn, takes all of it back.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { failed } from "@kb/contracts";
import { present } from "@kb/model";
import { setToastSink, WORKSPACE_ROOT_ID } from "@kb/ui-sdk";
import { outlineNodes } from "@kb/outline-ui";
import { mutations } from "@/actions/mutations";
import { setPostAction } from "@/api/action";
import { invokeLocal } from "@/session/runtime";
import { useGraphStore } from "@/stores/graph.store";
import { resetOutlineStore } from "@/test-support/outline-store";
import { rankedFixture } from "@/test-support/ranked-fixture";

const PARENT = "n.root-b";
const EMPTY = "n.empty";
const children = () => outlineNodes().get(PARENT)?.children ?? [];
/** The rows under the parent as an outline: each row's text, and those under it. */
const drawn = (ids: readonly string[] = children()): unknown[] =>
  ids.map((id) => {
    const node = outlineNodes().get(id);
    return node === undefined || node.children.length === 0
      ? node?.text
      : [node.text, drawn(node.children)];
  });
const steps = () => mutations.history().undo.length;
const place = { parent: PARENT, position: 0, over: { id: EMPTY, madeWith: [] } };
const paste = () => mutations.addTree("- one\n  - two\n- three", "md", place);
const write = async (id: string, input: Record<string, unknown>) =>
  expect((await invokeLocal({ id, input })).status).toBe("succeeded");

describe("a paste into an empty row", () => {
  beforeEach(async () => {
    setToastSink(() => undefined);
    resetOutlineStore();
    useGraphStore.getState().hydrateFromWire(rankedFixture(), 1, "fixtures");
    await write("node.add", { id: EMPTY, text: "", parent: PARENT });
    await write("node.add", { id: "n.after", text: "after", parent: PARENT });
  });
  afterEach(() => setPostAction(null));

  it("is one step: undo gives the empty row back, redo makes the same nodes again", async () => {
    const { ids } = present(await paste(), "the pasted rows");
    expect(drawn()).toEqual([["one", ["two"]], "three", "after"]);
    expect(steps()).toBe(1);

    expect(await mutations.undo()).toBe(true);
    expect(children()).toEqual([EMPTY, "n.after"]);
    expect(ids.some((id) => outlineNodes().has(id))).toBe(false);

    expect(await mutations.redo()).toBe(true);
    expect(drawn()).toEqual([["one", ["two"]], "three", "after"]);
    expect(ids.every((id) => outlineNodes().has(id))).toBe(true);
  });

  it("takes a row put under a pasted one since back with it, and gives it back", async () => {
    const { ids } = present(await paste(), "the pasted rows");
    await write("node.add", { id: "n.mine", text: "mine", parent: present(ids[1], "two") });
    await mutations.undo();
    expect(outlineNodes().has("n.mine")).toBe(false);
    expect(outlineNodes().get(WORKSPACE_ROOT_ID)?.children).not.toContain("n.mine");
    await mutations.redo();
    expect(drawn()).toEqual([["one", [["two", ["mine"]]]], "three", "after"]);
  });

  it("leaves the row when something was put in it before the server answered", async () => {
    useGraphStore.getState().hydrateFromWire(useGraphStore.getState().wireNodes, 1, "api");
    const answer = Promise.withResolvers<undefined>();
    setPostAction(async ({ id, input }) => {
      await answer.promise;
      const output = id === "node.addTree" ? { ids: (input as { ids: string[] }).ids } : {};
      return { status: "succeeded", id, output, rev: 2 };
    });
    const pasted = paste();
    await expect.poll(children).toHaveLength(4);
    // Still there: the server has not taken the tree.
    expect(children()).toContain(EMPTY);
    await write("node.update", { id: EMPTY, text: "typed meanwhile" });
    answer.resolve(undefined);
    await pasted;
    expect(drawn()).toEqual([["one", ["two"]], "three", "typed meanwhile", "after"]);
  });

  it("is taken back without the row when it is the server that keeps the row", async () => {
    useGraphStore.getState().hydrateFromWire(useGraphStore.getState().wireNodes, 1, "api");
    setPostAction(async ({ id, input }) => {
      if (id === "node.delete") return failed(id, "conflict", "it holds something");
      const output = id === "node.addTree" ? { ids: (input as { ids: string[] }).ids } : {};
      return { status: "succeeded", id, output, rev: 2 };
    });
    const { ids } = present(await paste(), "the pasted rows");
    await expect.poll(() => outlineNodes().has(EMPTY)).toBe(true);
    setPostAction(async ({ id }) => ({ status: "succeeded", id, output: {}, rev: 3 }));
    expect(await mutations.undo()).toBe(true);
    expect(ids.some((id) => outlineNodes().has(id))).toBe(false);
    expect(outlineNodes().has(EMPTY)).toBe(true);
  });

  it("is taken back in its turn while the server has not answered, and leaves the row", async () => {
    useGraphStore.getState().hydrateFromWire(useGraphStore.getState().wireNodes, 1, "api");
    const answer = Promise.withResolvers<undefined>();
    setPostAction(async ({ id, input }) => {
      await answer.promise;
      return { status: "succeeded", id, output: input, rev: 2 };
    });
    const pasted = paste();
    await expect.poll(children).toHaveLength(4);
    expect(await mutations.setNodeText("n.after", "written since")).toBe(true);
    expect(steps()).toBe(2);

    expect(await mutations.undo()).toBe(true);
    expect(drawn()).toEqual([["one", ["two"]], "three", "", "after"]);
    expect(await mutations.undo()).toBe(true);
    expect(children()).toEqual([EMPTY, "n.after"]);

    answer.resolve(undefined);
    await pasted;
    expect(children()).toEqual([EMPTY, "n.after"]);
    expect(await mutations.redo()).toBe(true);
    expect(drawn()).toEqual([["one", ["two"]], "three", "", "after"]);
  });

  it("the server refuses makes nothing, leaves the row and is no step", async () => {
    useGraphStore.getState().hydrateFromWire(useGraphStore.getState().wireNodes, 1, "api");
    setPostAction(async ({ id }) => failed(id, "invalid_input", "no"));
    expect(await paste()).toBeNull();
    await expect.poll(children).toEqual([EMPTY, "n.after"]);
    expect(steps()).toBe(0);
  });
});
