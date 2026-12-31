import { describe, expect, it, afterAll, afterEach, beforeAll } from "vitest";
import { failed } from "@kb/contracts";
import { bundledSeed } from "@kb/bundled";
import {
  extensionNodeId,
  present,
  seededTag,
  seededField,
  SYSTEM_IDS,
  typeRefsOf,
  type KbNode,
} from "@kb/model";
import { setToastSink, syncUiPlugins } from "@kb/ui-sdk";
import { setPostAction } from "@/api/action";
import { waitForBrowserPushes } from "@/session/runtime";
import { mutations } from "@/actions/mutations";
import { useGraphStore } from "@/stores/graph.store";
import { resetOutlineStore } from "@/test-support/outline-store";
import { syncPagePlugins } from "@/test-support/page-plugins";

const at = "2026-12-31T12:00:00.000Z";
const tag = "tag.task";
const page = "tags.template." + tag;
const row = (id: string, ...children: string[]): KbNode => ({
  id,
  text: id,
  children,
  props: {},
  createdAt: at,
  updatedAt: at,
});
const lookup = (id: string) => useGraphStore.getState().wireNodes.find((node) => node.id === id);
const note = () => present(lookup("note"), "the tagged note");

beforeAll(() => syncPagePlugins([]));
afterAll(() => syncUiPlugins([]));
afterEach(() => setPostAction(null));

function seed(trash = true) {
  resetOutlineStore();
  const nodes = bundledSeed(at);
  const templates = present(
    nodes.find((node) => node.id === "sys.tags.templates"),
    "the template root",
  );
  templates.children = [page];
  const core = present(
    nodes.find((node) => node.id === extensionNodeId("core")),
    "the core family",
  );
  core.props[SYSTEM_IDS.trashEnabledField] = [{ t: "bool", v: trash }];
  useGraphStore
    .getState()
    .hydrateFromWire(
      [
        ...nodes,
        row("note", "existing"),
        row("existing"),
        seededField("place", "Place", "text", at),
        seededTag(tag, tag, ["place"], at),
        { ...row(page, "a", "b"), props: { place: [{ t: "str", v: "Office" }] } },
        row("a", "c"),
        row("b"),
        row("c"),
      ],
      1,
      "api",
    );
}

describe("template rows in history", () => {
  it("keeps a visible contribution in history only until the server refuses it", async () => {
    seed();
    const release = Promise.withResolvers<void>();
    setPostAction(async ({ id }) => {
      await release.promise;
      return failed(id, "forbidden", "The template is locked.");
    });
    const writing = mutations.writeAction("ext.tags.template", { tag, from: "existing" });
    try {
      await expect.poll(() => lookup(page)?.children.length).toBe(3);
      expect(useGraphStore.getState().undoStack).toHaveLength(1);
    } finally {
      release.resolve();
      expect(await writing).toBe(false);
    }
    expect(useGraphStore.getState().undoStack).toEqual([]);
    expect(useGraphStore.getState().redoStack).toEqual([]);
  });

  it("refuses server-only actions and reads before sending a page write", async () => {
    seed();
    const sent: string[] = [];
    setPostAction(async ({ id }) => {
      sent.push(id);
      return { status: "succeeded", id, output: {}, rev: 2 };
    });
    const day = await mutations.writeAction("ext.days.today", { day: "2026-12-31" });
    const preview = await mutations.writeAction("ext.tags.preview", { tag });
    expect(sent).toEqual([]);
    expect([day, preview]).toEqual([false, false]);
    expect(useGraphStore.getState().undoStack).toEqual([]);
  });

  it.each([true, false])("undoes the tag and all its rows together (Trash %s)", async (trash) => {
    seed(trash);
    const history: (string | undefined)[] = [];
    setPostAction(async ({ id, history: direction }) => {
      history.push(direction);
      return { status: "succeeded", id, output: {}, rev: 1 + history.length };
    });
    const told: string[] = [];
    setToastSink((message) => told.push(message));
    await mutations.addTag("note", tag);
    expect(typeRefsOf(note())).toEqual([tag]);
    expect(note().props.place).toEqual(lookup(page)?.props.place);
    const supplied = note().children;
    expect(supplied.map((id) => lookup(id)?.text)).toEqual(["existing", "a", "b"]);
    const first = present(supplied[1], "first copy");
    const child = present(lookup(first)?.children[0], "nested copy");
    expect(lookup(child)?.text).toBe("c");
    expect(await mutations.undo()).toBe(true);
    expect(typeRefsOf(note())).toEqual([]);
    expect(note().props.place).toBeUndefined();
    expect(note().children).toEqual(["existing"]);
    expect(lookup(first)).toBeUndefined();
    expect(lookup(child)).toBeUndefined();
    expect(await mutations.redo()).toBe(true);
    expect(note().children).toEqual(supplied);
    expect(lookup(first)?.children).toEqual([child]);
    await mutations.removeTag("note", tag);
    expect(note().props.place).toEqual(lookup(page)?.props.place);
    expect(note().children).toEqual(["existing"]);
    expect(await mutations.undo()).toBe(true);
    expect(note().children).toEqual(supplied);
    expect(lookup(first)?.children).toEqual([child]);
    expect(await mutations.redo()).toBe(true);
    expect(note().children).toEqual(["existing"]);
    await waitForBrowserPushes();
    expect(history).toEqual([undefined, "undo", "redo", undefined, "undo", "redo"]);
    expect(told).toEqual([]);
  });
});
