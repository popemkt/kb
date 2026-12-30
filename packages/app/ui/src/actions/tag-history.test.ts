import { describe, expect, it, afterAll, beforeAll } from "vitest";
import { bundledSeed } from "@kb/bundled";
import { extensionNodeId, present, SYSTEM_IDS, typeRefsOf, type KbNode } from "@kb/model";
import { setToastSink, syncUiPlugins } from "@kb/ui-sdk";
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

describe("template rows in history", () => {
  it.each([true, false])("undoes the tag and all its rows together (Trash %s)", async (trash) => {
    resetOutlineStore();
    const told: string[] = [];
    setToastSink((message) => told.push(message));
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
          { ...row(tag), props: { [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }] } },
          row(page, "a", "b"),
          row("a", "c"),
          row("b"),
          row("c"),
        ],
        1,
        "fixtures",
      );
    await mutations.addTag("note", tag);
    expect(typeRefsOf(note())).toEqual([tag]);
    const supplied = note().children;
    expect(supplied.map((id) => lookup(id)?.text)).toEqual(["existing", "a", "b"]);
    const first = present(supplied[1], "first copy");
    const child = present(lookup(first)?.children[0], "nested copy");
    expect(lookup(child)?.text).toBe("c");
    expect(await mutations.undo()).toBe(true);
    expect(typeRefsOf(note())).toEqual([]);
    expect(note().children).toEqual(["existing"]);
    expect(lookup(first)).toBeUndefined();
    expect(lookup(child)).toBeUndefined();
    expect(await mutations.redo()).toBe(true);
    expect(note().children).toEqual(supplied);
    expect(lookup(first)?.children).toEqual([child]);
    await mutations.removeTag("note", tag);
    expect(note().children).toEqual(["existing"]);
    expect(await mutations.undo()).toBe(true);
    expect(note().children).toEqual(supplied);
    expect(lookup(first)?.children).toEqual([child]);
    expect(await mutations.redo()).toBe(true);
    expect(note().children).toEqual(["existing"]);
    expect(told).toEqual([]);
  });
});
