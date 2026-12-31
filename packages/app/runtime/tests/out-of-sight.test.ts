import { ONTOLOGY_IDS } from "@kb/ontologies";
/**
 * What is in Trash turns up in no result, on any surface the actions serve
 * (DESIGN.md → Removal → Out of sight), and is read where a node names it or
 * a person opens it. One graph, with a node in Trash, its child and a tag
 * there, asked by every action that shows rows. It is a promise about the
 * graph and not a store's, so it holds over every store backend. Red case:
 * have an action ask its query as it is written, and its test finds `n.gone`.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { docsViewProps, fieldTypeValue, SYSTEM_IDS, viewOptionId } from "@kb/model";
import { backlinksQuery } from "@kb/query";
import { bunFileSystemLayer } from "../src/platform.ts";
import { invoke } from "../src/invoke.ts";
import { resetRegistryCache } from "../src/registry.ts";
import { openKb } from "../src/session.ts";
import { STORE_BACKENDS, createStore } from "../src/store-selection.ts";

const { trash, typeField, tag, field, fieldTypeField, lensQueryField } = SYSTEM_IDS;
const ref = (v: string) => ({ t: "ref", v }) as const;
const str = (v: string) => ({ t: "str", v }) as const;
const is = (type: string) => ({ field: typeField, value: ref(type) });

const TASKS = '[:find ?id :where [?n :f/sys.f.type ?t] [?t :node/id "t.task"] [?n :node/id ?id]]';
const COUNT = '[:find (count ?n) :where [?n :f/sys.f.type ?t] [?t :node/id "t.task"]]';

interface NodeInput {
  readonly id: string;
  readonly text: string;
  readonly parent?: string;
  readonly props?: readonly { readonly field: string; readonly value: unknown }[];
}

/** Two live tasks and one with a task under it; a tag, a view, a gap and a field besides. */
const NODES: readonly NodeInput[] = [
  { id: "t.task", text: "task", props: [is(tag)] },
  { id: "t.old", text: "old", props: [is(tag)] },
  { id: "t.gap", text: "gap", props: [is(tag)] },
  {
    id: "f.about",
    text: "about",
    props: [is(field), { field: fieldTypeField, value: fieldTypeValue("ref") }],
  },
  { id: "f.old", text: "status", props: [is(field)] },
  { id: "f.new", text: "status", props: [is(field)] },
  { id: "n.live", text: "apple, live", props: [is("t.task")] },
  { id: "n.typed", text: "apple, typed by a tag in Trash", props: [is("t.old")] },
  { id: "n.refs", text: "about [[n.live]] and [[n.gone]]" },
  { id: "n.gone", text: "apple, gone, on [[n.live]]", props: [is("t.task")] },
  { id: "n.gone.child", text: "apple, under it", parent: "n.gone", props: [is("t.task")] },
  { id: "g.live", text: "GAP: live", props: [is("t.gap")] },
  { id: "g.gone", text: "GAP: gone", props: [is("t.gap")] },
];
const TRASHED = ["n.gone", "t.old", "f.old", "g.gone"] as const;

describe.each([...STORE_BACKENDS])("what is in Trash, over a %s store", (backend) => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "kb-out-of-sight-"));
    await Effect.runPromise(createStore(root, backend).pipe(Effect.provide(bunFileSystemLayer)));
    await mkdir(join(root, ".kb/queries"), { recursive: true });
    await writeFile(join(root, ".kb/queries/tasks.edn"), TASKS);
    await writeFile(join(root, ".kb/queries/count.edn"), COUNT);
    resetRegistryCache();
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  /** A session over the graph, with `more` in it, once `TRASHED` is in Trash. */
  async function opened(...more: readonly NodeInput[]) {
    const ctx = await openKb(root);
    const ask = async (id: string, input: Record<string, unknown>) => {
      const receipt = await invoke(ctx, { id, input });
      if (receipt.status !== "succeeded") throw new Error(`${id}: ${receipt.message}`);
      return receipt.output as Record<string, unknown>;
    };
    for (const node of [...NODES, ...more]) await ask("node.add", { parent: null, ...node });
    for (const id of TRASHED) await ask("node.update", { id, parent: trash });
    const ids = async (id: string, input: Record<string, unknown>) =>
      ((await ask(id, input)).rows as [string | number][]).map(([first]) => first);
    const md = async (input: Record<string, unknown>) =>
      String((await ask("render.view", { ...input, format: "md" })).content);
    return { ctx, ask, ids, md };
  }

  test("is in no row and no count of a saved query, and in every one a program asks", async () => {
    const { ids } = await opened();
    expect(await ids("graph.run", { name: "tasks" })).toEqual(["n.live"]);
    expect(await ids("graph.run", { name: "count" })).toEqual([1]);
    expect(await ids("graph.query", { query: TASKS })).toEqual([
      "n.gone",
      "n.gone.child",
      "n.live",
    ]);
  });

  test("is named among the rows a program is given, and among those of a search that asks for it", async () => {
    const { ask, ids } = await opened();
    expect(await ask("graph.query", { query: TASKS })).toEqual({
      rows: [["n.gone"], ["n.gone.child"], ["n.live"]],
      trashed: ["n.gone", "n.gone.child"],
    });
    for (const input of [{ query: COUNT }, { query: TASKS, shown: true }])
      expect(await ask("graph.query", input)).not.toHaveProperty("trashed");

    const text = "apple, ";
    expect(await ask("graph.search", { text })).not.toHaveProperty("trashed");
    expect(await ids("graph.search", { text, trashed: true })).toEqual([
      "n.gone",
      "n.gone.child",
      "n.live",
      "n.refs",
      "n.typed",
    ]);
    expect((await ask("graph.search", { text, trashed: true })).trashed).toEqual([
      "n.gone",
      "n.gone.child",
    ]);
  });

  test("answers a query about it", async () => {
    await writeFile(
      join(root, ".kb/queries/trash.edn"),
      '[:find ?id :where [?t :node/id "sys.trash"] [?t :node/child ?n] [?n :node/id ?id]]',
    );
    const { ids } = await opened();
    expect(new Set(await ids("graph.run", { name: "trash" }))).toEqual(new Set(TRASHED));
  });

  test("takes no place of a search's limit", async () => {
    const { ids } = await opened();
    expect(await ids("graph.search", { text: "apple, " })).toEqual(["n.live", "n.refs", "n.typed"]);
    expect(await ids("graph.search", { text: "apple, ", limit: 1 })).toEqual(["n.live"]);
  });

  test("is no backlink, and its own backlinks are answered", async () => {
    const { ids } = await opened();
    const backlinks = (id: string) =>
      ids("graph.query", { query: backlinksQuery(id), shown: true });
    expect(await backlinks("n.live")).toEqual(["n.refs"]);
    expect(await backlinks("n.gone")).toEqual(["n.refs"]);
  });

  test("is no member of an ontology by a tag, a pin or a query", async () => {
    const { ask } = await opened({
      id: "o",
      text: "Tasks",
      props: [
        is(ONTOLOGY_IDS.ontologyTag),
        { field: ONTOLOGY_IDS.ontoIncludeField, value: ref("t.task") },
        { field: ONTOLOGY_IDS.ontoIncludeField, value: ref("t.old") },
        { field: ONTOLOGY_IDS.ontoMemberField, value: ref("n.gone") },
        { field: ONTOLOGY_IDS.ontoQueryField, value: str(TASKS) },
      ],
    });
    const { members, warnings } = await ask("ontology.members", { id: "o" });
    expect(members).toEqual(["n.live", "n.typed"]);
    expect(warnings).toEqual([]);
  });

  test("is in no view's text: one with a query, one of every node, a chart and a diagram", async () => {
    const view = (id: string, option: string, query: string): NodeInput => ({
      id,
      text: id,
      props: [
        { field: SYSTEM_IDS.viewField, value: ref(viewOptionId(option)) },
        ...(option === "chart.vega-lite" ? [] : [{ field: lensQueryField, value: str(query) }]),
      ],
    });
    const { ask, md } = await opened(
      view("v.query", "graph.tree", TASKS),
      view("v.all", "graph.tree", ""),
      view("v.gone", "graph.tree", TASKS),
      view("v.chart", "chart.vega-lite", ""),
      { id: "q", text: "Tasks", props: [{ field: SYSTEM_IDS.queryField, value: str(TASKS) }] },
    );
    for (const input of [{ id: "v.query" }, { id: "v.chart", host: "q" }]) {
      const text = await md(input);
      expect(text).toContain("n.live");
      expect(text).not.toContain("n.gone");
    }
    // Every node is more than its text lists, which says how many more there are.
    const more = async () => Number(/and (\d+) more/.exec(await md({ id: "v.all" }))?.[1]);
    const before = await more();
    await ask("node.update", { id: "v.gone", parent: trash });
    expect(await more()).toBe(before - 1);
    // A view opened by its id is drawn wherever it is.
    expect(await md({ id: "v.gone" })).toContain("n.live");
    const drawn = await ask("ext.canvas.diagram", { query: TASKS, name: "Map" });
    expect(drawn).toMatchObject({ items: 1, reported: [] });
  });

  test("is not the one of two nodes naming a view that its text is shown for", async () => {
    const naming = (id: string): NodeInput => ({
      id,
      text: id,
      props: [{ field: SYSTEM_IDS.viewsField, value: ref("v.table") }],
    });
    const { ask, md } = await opened(
      {
        id: "v.table",
        text: "Table",
        props: [{ field: SYSTEM_IDS.viewField, value: ref(viewOptionId("graph.tree")) }],
      },
      naming("h.live"),
      naming("h.gone"),
    );
    expect(await md({ id: "v.table" })).not.toContain("h.live");
    await ask("node.update", { id: "h.gone", parent: trash });
    expect(await md({ id: "v.table" })).toContain("h.live");
  });

  test("counts in no extension's impact as a node that names what it seeds", async () => {
    const { ask } = await opened({ id: "n.names", text: `like [[${viewOptionId("graph.tree")}]]` });
    const views = async () => {
      const { degrades } = await ask("extension.impact", { name: "graph", on: false });
      return (degrades as { kind: string; count: number }[]).find(({ kind }) => kind === "view")
        ?.count;
    };
    const before = await views();
    if (before === undefined) throw new Error("no view of the graph family is named");
    await ask("node.update", { id: "n.names", parent: trash });
    expect((await views()) ?? 0).toBe(before - 1);
  });

  test("is in no generated doc, and a docs view there writes none", async () => {
    const docs = (id: string, text: string): NodeInput => ({
      id,
      text,
      props: Object.entries(
        docsViewProps({
          query: TASKS,
          template: text === "todos" ? "todos" : "rules",
          output: `docs/${text}.md`,
        }),
      ).flatMap(([key, values]) => values.map((value) => ({ field: key, value }))),
    });
    const { ask } = await opened(
      docs("v.rules", "rules"),
      docs("v.gone", "gone"),
      docs("v.todos", "todos"),
      {
        id: "n.doing",
        text: "a task",
        props: [is("t.task"), { field: "f.new", value: str("doing") }],
      },
    );
    await ask("node.update", { id: "v.gone", parent: trash });
    const { written } = await ask("ext.docs.materialize", {});
    expect((written as { view: string }[]).map(({ view }) => view)).toContain("rules");
    expect((written as { view: string }[]).map(({ view }) => view)).not.toContain("gone");
    const rules = await readFile(join(root, "docs/rules.md"), "utf8");
    expect(rules).toContain("apple, live");
    expect(rules).toContain("GAP: live");
    expect(rules).not.toContain("gone");
    // Its status is a field's whose name one in Trash has too.
    expect(await readFile(join(root, "docs/todos.md"), "utf8")).toContain("doing");
  });

  test("is on no path between two nodes, but one of its ends", async () => {
    const { ask } = await opened();
    const reached = async (from: string, to: string) =>
      ((await ask("graph.trace", { from, to })).paths as { nodes: string[] }[]).map(
        ({ nodes }) => nodes,
      );
    expect(await reached("n.refs", "n.live")).toEqual([["n.refs", "n.live"]]);
    expect(await reached("n.gone", "n.live")).toContainEqual(["n.gone", "n.live"]);
    const held = ["n.refs", "n.live", "n.gone"];
    const { edges } = await ask("graph.edges", { ids: held });
    expect(edges).toMatchObject([{ source: "n.refs", target: "n.live" }]);
    const { suggestions } = await ask("graph.suggest", { id: "n.live" });
    expect((suggestions as { id: string }[]).filter(({ id }) => id.startsWith("n.gone"))).toEqual(
      [],
    );
  });

  test("gives up its name: to a write, to a new field and to a doc", async () => {
    const { ctx, ask } = await opened();
    await ask("node.update", {
      id: "n.live",
      setProps: [{ field: "status", value: str("doing") }],
    });
    expect(ctx.index.getNode("n.live")?.props["f.new"]).toEqual([str("doing")]);
    const again = await invoke(ctx, { id: "field.define", input: { name: "status" } });
    expect(again).toMatchObject({ status: "failed", details: { ids: ["f.new"] } });
    await ask("node.update", { id: "f.new", parent: trash });
    const set = { id: "n.refs", setProps: [{ field: "status", value: str("a") }] };
    // Two there have the name, and nothing else does.
    await expect(ask("node.update", set)).rejects.toThrow("ambiguous");
    await ask("field.define", { id: "f.third", name: "status" });
    await ask("node.update", set);
    expect(ctx.index.getNode("n.refs")?.props["f.third"]).toEqual([str("a")]);
  });

  test("is said to be there by what answers about one node: by its root, and where that was", async () => {
    const { ask } = await opened({ id: "n.home", text: "home" });
    await ask("node.add", { id: "n.kept", text: "kept", parent: "n.home" });
    await ask("node.add", { id: "n.kept.child", text: "under it", parent: "n.kept" });
    await ask("node.update", { id: "n.kept", parent: trash });
    const at = expect.stringMatching(/^\d{4}-\d\d-\d\d$/);
    const inTrash = { root: "n.kept", at, from: "n.home" };
    for (const id of ["n.kept", "n.kept.child"])
      expect((await ask("node.get", { id, depth: 0 })).inTrash).toEqual(inTrash);
    const under = { parent: "n.kept.child" };
    expect((await ask("node.add", { ...under, text: "a" })).inTrash).toEqual(inTrash);
    expect((await ask("node.addTree", { ...under, outline: "- b" })).inTrash).toEqual(inTrash);
    expect((await ask("node.get", { id: "n.gone" })).inTrash).toEqual({
      root: "n.gone",
      at,
      from: null,
    });
    for (const id of ["n.home", trash])
      expect(await ask("node.get", { id })).not.toHaveProperty("inTrash");
    for (const parent of ["n.home", null]) {
      expect(await ask("node.add", { text: "c", parent })).not.toHaveProperty("inTrash");
      expect(await ask("node.addTree", { outline: "- d", parent })).not.toHaveProperty("inTrash");
    }
  });

  test("is opened by its id, with what is under it, and is back in sight when it is moved out", async () => {
    const { ask, ids } = await opened();
    const { node } = await ask("node.get", { id: "n.gone", depth: 1 });
    expect(node).toMatchObject({ id: "n.gone", children: [{ id: "n.gone.child" }] });
    await ask("node.update", { id: "n.gone", parent: null });
    expect(await ids("graph.run", { name: "tasks" })).toEqual(["n.gone", "n.gone.child", "n.live"]);
    expect(await ids("graph.search", { text: "apple, ", limit: 1 })).toEqual(["n.gone"]);
  });
});
