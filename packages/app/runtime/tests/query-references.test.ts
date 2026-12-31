import { ONTOLOGY_IDS } from "@kb/ontologies";
/**
 * An id written in a stored query, a lens or a view's filter is a reference
 * (DESIGN.md → Refs): what `kb backlinks` answers for a node names the
 * queries and views that name it, and keeps up as they, and it, are
 * renamed, edited and deleted. It is the reference relation's promise, not a
 * backend's, so it holds over every store backend, and a store opened again
 * answers as the session that wrote it.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { present, SYSTEM_IDS } from "@kb/model";
import { backlinksQuery } from "@kb/query";
import { bunFileSystemLayer } from "../src/platform.ts";
import { invoke } from "../src/invoke.ts";
import { openKb } from "../src/session.ts";
import { STORE_BACKENDS, createStore } from "../src/store-selection.ts";

const TOPIC = "01KZ00000000000000000T0P1C";
const ANOTHER = "01KZ00000000000000000N0DE2";

const under = (id: string) =>
  `[:find ?id :where [?p :node/id "${id}"] [?p :node/child ?n] [?n :node/id ?id]]`;

/** What makes a node a view node, which a lens and a filter are settings of. */
const VIEW = { field: SYSTEM_IDS.viewField, value: { t: "ref", v: "sys.view.outline.list" } };

/** The ways to name a node in a query or a filter and nowhere else: the field, and its value. */
const WAYS = [
  ["a stored query", SYSTEM_IDS.queryField, under],
  ["a lens", SYSTEM_IDS.lensQueryField, under],
  ["a view's filter", SYSTEM_IDS.viewFilterField, (id: string) => `{:field f.about :eq "${id}"}`],
  ["a field's target query", SYSTEM_IDS.targetQueryField, under],
  ["an ontology's query", ONTOLOGY_IDS.ontoQueryField, under],
  ["a person's own text field", "f.saved", under],
] as const;

describe.each([...STORE_BACKENDS])("ids inside queries over a %s store", (backend) => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "kb-query-refs-"));
    await Effect.runPromise(createStore(root, backend).pipe(Effect.provide(bunFileSystemLayer)));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function opened() {
    const ctx = await openKb(root);
    const call = async (id: string, input: Record<string, unknown>) => {
      const receipt = await invoke(ctx, { id, input });
      if (receipt.status !== "succeeded") throw new Error(`${id}: ${receipt.message}`);
      return receipt.output;
    };
    /** Who references `id`, as `kb backlinks` asks it. */
    const backlinks = async (id: string) => {
      const { rows } = (await call("graph.query", { query: backlinksQuery(id) })) as {
        rows: [string, string][];
      };
      return rows.map(([from]) => from);
    };
    return { ctx, call, backlinks };
  }

  test.each(WAYS)("%s that names a node is among its references", async (_way, field, naming) => {
    const { ctx, call, backlinks } = await opened();
    await call("field.define", { id: "f.about", name: "about", type: "ref" });
    await call("field.define", { id: "f.saved", name: "saved", type: "text" });
    await call("node.add", { id: TOPIC, text: "Topic", parent: null });
    await call("node.add", { id: ANOTHER, text: "Another", parent: null });
    // Asked before the query is there, so what follows is told to an index already built.
    expect(await backlinks(TOPIC)).toEqual([]);

    const value = (id: string) => ({ field, value: { t: "str", v: naming(id) } });
    await call("node.add", {
      id: "n.asks",
      text: "asks",
      parent: null,
      props: [VIEW, value(TOPIC)],
    });
    expect(await backlinks(TOPIC)).toEqual(["n.asks"]);
    const asks = present(ctx.index.getNode("n.asks"), "the query");
    expect([...ctx.index.referenceFields(asks, TOPIC)]).toEqual([field]);

    await call("node.update", { id: "n.asks", text: "asks under a new name" });
    await call("node.update", { id: TOPIC, text: "Topic, renamed" });
    expect(await backlinks(TOPIC)).toEqual(["n.asks"]);
    expect(await (await opened()).backlinks(TOPIC)).toEqual(["n.asks"]);

    await call("node.update", {
      id: "n.asks",
      unsetProps: [{ field }],
      setProps: [value(ANOTHER)],
    });
    expect(await backlinks(TOPIC)).toEqual([]);
    expect(await backlinks(ANOTHER)).toEqual(["n.asks"]);

    // The node goes and comes back: the query names it still.
    await call("node.delete", { id: ANOTHER });
    expect(await backlinks(ANOTHER)).toEqual([]);
    await call("node.add", { id: ANOTHER, text: "Another, back", parent: null });
    expect(await backlinks(ANOTHER)).toEqual(["n.asks"]);

    await call("node.delete", { id: "n.asks" });
    expect(await backlinks(ANOTHER)).toEqual([]);
    expect(await (await opened()).backlinks(ANOTHER)).toEqual([]);
  });

  test("a saved query file is among the references of what it names, and never in the store", async () => {
    const { call } = await opened();
    await call("node.add", { id: TOPIC, text: "Topic", parent: null });
    const files = join(root, ".kb", "queries");
    await mkdir(files, { recursive: true });
    await writeFile(join(files, "asks.edn"), under(TOPIC));

    const { ctx, call: after, backlinks } = await opened();
    expect(await backlinks(TOPIC)).toEqual(["sys.query.asks"]);
    // What the next write commits is the write alone, with the files as they were.
    await after("node.update", { id: TOPIC, text: "Topic, renamed" });
    expect(ctx.nodes.filter(({ id }) => id.startsWith("sys.quer"))).toEqual([]);
    expect(await (await opened()).backlinks(TOPIC)).toEqual(["sys.query.asks"]);

    await rm(join(files, "asks.edn"));
    expect(await (await opened()).backlinks(TOPIC)).toEqual([]);
  });

  test("a text nested past what is read as a query leaves everyone's references as they are", async () => {
    const { call, backlinks } = await opened();
    await call("node.add", { id: TOPIC, text: "Topic", parent: null });
    await call("node.add", { id: "n.asks", text: `asks [[${TOPIC}]]`, parent: null });
    const deep = `[:find ${"[".repeat(20_000)}${"]".repeat(20_000)}]`;
    const holding = [{ field: SYSTEM_IDS.queryField, value: { t: "str", v: deep } }];
    await call("node.add", { id: "n.deep", text: "deep", parent: null, props: holding });
    expect(await backlinks(TOPIC)).toEqual(["n.asks"]);
  });

  test("a query and a filter are among the references of each field they read", async () => {
    const { call, backlinks } = await opened();
    await call("field.define", { id: "f.about", name: "about", type: "ref" });
    const add = (id: string, field: string, v: string) =>
      call("node.add", {
        id,
        text: id,
        parent: null,
        props: [VIEW, { field, value: { t: "str", v } }],
      });
    await add(
      "n.asks",
      SYSTEM_IDS.queryField,
      "[:find ?id :where [?n :f/f.about _] [?n :node/id ?id]]",
    );
    await add("n.narrows", SYSTEM_IDS.viewFilterField, '{:field f.about :eq "words"}');
    expect((await backlinks("f.about")).toSorted()).toEqual(["n.asks", "n.narrows"]);
  });
});
