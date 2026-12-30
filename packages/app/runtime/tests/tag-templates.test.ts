import { afterEach, describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  contextualTargetOf,
  extensionNodeId,
  nodeName,
  present,
  SYSTEM_IDS,
  typeRefsOf,
} from "@kb/model";
import { DAYS_IDS } from "@kb/days";
import {
  bunFileSystemLayer,
  createStore,
  STORE_BACKENDS,
  type StoreBackend,
} from "../src/index.ts";
import { invoke } from "../src/invoke.ts";
import { openKb } from "../src/session.ts";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
const tagValue = (v: string) => ({ field: SYSTEM_IDS.typeField, value: { t: "ref", v } });
type Counts = { added: number; changed: number; removed: number; affected: number };
const nothing: Counts = { added: 0, changed: 0, removed: 0, affected: 0 };

async function store(backend: StoreBackend) {
  const root = await mkdtemp(join(tmpdir(), "tags-template-"));
  roots.push(root);
  await Effect.runPromise(createStore(root, backend).pipe(Effect.provide(bunFileSystemLayer)));
  const ctx = await openKb(root);
  const call = (id: string, input: Record<string, unknown>) =>
    invoke(ctx, { id, input, actor: "cli" });
  async function ok<T = unknown>(id: string, input: Record<string, unknown>) {
    const result = await call(id, input);
    if (result.status !== "succeeded") throw new Error(JSON.stringify(result));
    return result.output as T;
  }
  const add = async (text: string, parent: string | null = null, tags: string[] = []) =>
    (await ok<{ id: string }>("node.add", { text, parent, tags })).id;
  const define = async (name: string, parents: string[] = []) =>
    (await ok<{ id: string }>("tag.define", { name, extends: parents })).id;
  const page = async (tag: string, from?: string) =>
    (await ok<{ page: string }>("ext.tags.template", { tag, from })).page;
  const node = (id: string) => present(ctx.index.getNode(id), id);
  const children = (id: string) => node(id).children.map(node);
  const texts = (id: string) => children(id).map((n) => n.text);
  const preview = (input: Record<string, string>) => ok<Counts>("ext.tags.preview", input);
  const update = async (input: Record<string, string>) =>
    ok<Counts>("ext.tags.update", { ...input, expected: await preview(input) });
  return { ctx, root, call, ok, add, define, page, node, children, texts, preview, update };
}

for (const backend of STORE_BACKENDS)
  describe("tag templates on " + backend, () => {
    test("ordinary source rows keep tags but stay out of shown queries and search, copies appear once and links share a target", async () => {
      const { ctx, ok, define, page, add, node, children, texts } = await store(backend);
      const base = await define("base");
      const task = await define("task", [base]);
      const also = await define("also");
      const ordinary = await add("ordinary", task);
      const shared = await add("Shared checklist");
      const first = await page(base);
      const second = await page(task);
      const last = await page(also);
      const title = () => nodeName(first, (id) => ctx.index.getNode(id));
      expect(title()).toBe("#base template");
      await ok("node.update", { id: base, text: "renamed" });
      expect(title()).toBe("#renamed template");
      expect(ctx.index.search("renamed template")).toHaveLength(0);
      const opened = ctx.store.txTail.head();
      expect(await page(base)).toBe(first);
      expect(ctx.store.txTail.head()).toBe(opened);
      await add("base row", first);
      const item = await add("private example", second, [task]);
      await add("nested", item);
      await add("also row", last);
      for (const parent of [second, last]) {
        await ok("node.add", {
          text: "",
          parent,
          props: [{ field: SYSTEM_IDS.refTargetField, value: { t: "ref", v: shared } }],
        });
      }
      expect(typeRefsOf(node(item))).toEqual([task]);
      expect(texts(item)).toEqual(["nested"]);
      expect(node(task).children).toEqual([ordinary]);
      const query =
        '[:find ?id :where [?n :f/sys.f.type ?t] [?t :node/id "' + task + '"] [?n :node/id ?id]]';
      expect(ctx.index.runDatalog(query)).toEqual([[item]]);
      expect(ctx.index.showDatalog(query)).toEqual([]);
      expect(ctx.index.search("private example")).toHaveLength(0);
      const real = await add("instance", null, [task, also]);
      const [inherited, copy, link, lastCopy] = children(real);
      expect([inherited?.text, copy?.text, lastCopy?.text]).toEqual([
        "base row",
        "private example",
        "also row",
      ]);
      expect(children(real)).toHaveLength(4);
      expect(contextualTargetOf(link)).toBe(shared);
      expect(typeRefsOf(copy)).toEqual([task]);
      const copied = present(copy, "a copy").id;
      expect(texts(copied)).toEqual(["nested"]);
      expect(ctx.index.showDatalog(query)).toEqual([[real], [copied]]);
      expect(ctx.index.search("private example").map((n) => n.id)).toEqual([copied]);
      const another = await add("another", null, [task]);
      expect(children(another)[1]?.id).not.toBe(copy?.id);
      expect(contextualTargetOf(children(another)[2])).toBe(shared);
    });

    test("the preview waits for Update, skips edited or deleted copies and reconciles missing source rows", async () => {
      const { ctx, ok, call, define, page, add, node, children, texts, preview, update, root } =
        await store(backend);
      const tag = await define("draft");
      const first = await add("earlier", null, [tag]);
      await add("own row", first);
      const template = await page(tag);
      const source = await add("one", template);
      const removed = await add("two", template);
      await add("three", template);
      const second = await add("later", null, [tag]);
      expect(texts(first)).toEqual(["own row"]);
      const pending = await preview({ tag });
      expect(pending).toEqual({ ...nothing, added: 3, affected: 1 });
      expect(texts(first)).toEqual(["own row"]);
      await update({ node: first });
      expect(texts(first)).toEqual(["own row", "one", "two", "three"]);
      expect(await preview({ tag })).toEqual(nothing);
      await ok("node.update", { id: children(first)[1]?.id, text: "mine" });
      await ok("node.delete", { id: children(first)[3]?.id });
      await ok("node.update", { id: source, text: "changed" });
      await ok("node.delete", { id: removed });
      await add("four", template);
      const count = { added: 2, changed: 1, removed: 2, affected: 2 };
      expect(await preview({ tag })).toEqual(count);
      expect((await call("ext.tags.update", { tag, expected: pending })).status).toBe("failed");
      expect(await update({ tag })).toEqual(count);
      expect(texts(first)).toEqual(["own row", "mine", "four"]);
      expect(texts(second)).toEqual(["changed", "three", "four"]);
      expect(await preview({ tag })).toEqual(nothing);
      const before = ctx.store.txTail.head();
      expect(await update({ tag })).toEqual(nothing);
      const reopened = await openKb(root);
      expect(reopened.store.txTail.head()).toBe(before);
      expect(node(second).children).toHaveLength(3);
    });

    test("Update on a tag leaves other templates alone and stops where a template already supplied the row", async () => {
      const { ok, define, add, page, children, texts, preview, update } = await store(backend);
      const a = await define("a");
      const b = await define("b");
      const note = await add("note", null, [a, b]);
      const pa = await page(a);
      const pb = await page(b);
      const source = await add("recursive", pa, [a]);
      await add("other", pb);
      expect(await update({ tag: a })).toEqual({ ...nothing, added: 1, affected: 1 });
      expect(texts(note)).toEqual(["recursive"]);
      expect(await preview({ tag: a })).toEqual(nothing);
      expect(await update({ node: note })).toEqual({ ...nothing, added: 1, affected: 1 });
      expect(texts(note)).toEqual(["recursive", "other"]);
      expect(children(note)[0]?.children).toHaveLength(0);
      await ok("node.update", { id: source, text: "changed" });
      expect(await update({ tag: a })).toEqual({ ...nothing, changed: 1, affected: 1 });
      expect(texts(note)).toEqual(["changed", "other"]);
      expect(await preview({ tag: a })).toEqual(nothing);
      await add("via B", pa, [b]);
      await add("via A", pb, [a]);
      await update({ tag: a });
      await update({ tag: b });
      await update({ tag: a });
      expect(await preview({ tag: b })).toEqual(nothing);
      expect(await preview({ tag: a })).toEqual(nothing);
    });

    test("folding leaves a copy eligible for Update and a row written below it keeps the group", async () => {
      const { ok, define, page, add, node, children, texts, update } = await store(backend);
      const tag = await define("section");
      const template = await page(tag);
      const source = await add("old", template);
      const note = await add("note", null, [tag]);
      const copy = present(children(note)[0], "first").id;
      await ok("node.update", {
        id: copy,
        setProps: [{ field: SYSTEM_IDS.viewCollapsedField, value: { t: "str", v: "row" } }],
      });
      await ok("node.update", { id: source, text: "new" });
      expect(await update({ node: note })).toEqual({ ...nothing, changed: 1, affected: 1 });
      expect(node(copy).text).toBe("new");
      expect(node(copy).props[SYSTEM_IDS.viewCollapsedField]).toEqual([{ t: "str", v: "row" }]);
      await add("my row", copy);
      await ok("node.delete", { id: source });
      expect(await update({ node: note })).toEqual(nothing);
      expect(texts(copy)).toEqual(["my row"]);
    });

    test("a row offered to a template already belongs to its note, including descendants, and stays personal", async () => {
      const { ok, define, add, page, children, texts, node, update, preview } =
        await store(backend);
      const tag = await define("trip");
      const first = await add("today", null, [tag]);
      const second = await add("tomorrow", null, [tag]);
      const original = await add("Call the boat yard", first);
      const below = await add("Ask about fuel", original);
      const template = await page(tag, original);
      expect(await preview({ node: first })).toEqual(nothing);
      const changes = { ...nothing, added: 2, affected: 1 };
      expect(await preview({ tag })).toEqual(changes);
      expect(await update({ tag })).toEqual(changes);
      expect(node(first).children).toEqual([original]);
      expect(node(original).children).toEqual([below]);
      expect(texts(second)).toEqual(["Call the boat yard"]);
      expect(texts(present(children(second)[0], "copy").id)).toEqual(["Ask about fuel"]);
      const source = present(children(template)[0], "source");
      await ok("node.update", { id: source.id, text: "Call back" });
      await ok("node.update", { id: source.children[0], text: "Ask about ice" });
      await update({ tag });
      expect(texts(first)).toEqual(["Call the boat yard"]);
      expect(texts(original)).toEqual(["Ask about fuel"]);
      await ok("node.update", { id: first, unsetProps: [tagValue(tag)] });
      expect(node(first).children).toEqual([original]);
      expect(node(original).children).toEqual([below]);
      await ok("node.update", { id: first, setProps: [tagValue(tag)] });
      expect(node(first).children).toEqual([original]);
      expect(await preview({ node: first })).toEqual(nothing);
    });

    test.each([false, true])(
      "taking a tag off removes only untouched rows (Trash %p), never shared targets",
      async (trash) => {
        const { ctx, ok, define, page, add, node, children, texts } = await store(backend);
        expect(
          await invoke(ctx, {
            id: "node.update",
            actor: "human",
            approved: true,
            input: {
              id: extensionNodeId("core"),
              setProps: [{ field: SYSTEM_IDS.trashEnabledField, value: { t: "bool", v: trash } }],
            },
          }),
        ).toMatchObject({ status: "succeeded" });
        const tag = await define("project");
        const template = await page(tag);
        const header = await add("Heading", template);
        await add("edit this", header);
        await add("let go", header);
        const shared = await add("shared");
        await ok("node.add", {
          text: "",
          parent: template,
          props: [{ field: SYSTEM_IDS.refTargetField, value: { t: "ref", v: shared } }],
        });
        const id = await add("project", null, [tag]);
        const [group, link] = children(id);
        const top = present(group, "first").id;
        const dropped = present(link, "link").id;
        await ok("node.update", { id: children(top)[0]?.id, text: "my edit" });
        await add("personal", id);
        await ok("node.update", { id, unsetProps: [tagValue(tag)] });
        expect(texts(id)).toEqual(["Heading", "personal"]);
        expect(texts(top)).toEqual(["my edit"]);
        expect(node(shared).text).toBe("shared");
        expect(ctx.index.trashed.has(dropped)).toBe(trash);
        expect(ctx.index.getNode(dropped) !== undefined).toBe(trash);
        await ok("node.update", { id, setProps: [tagValue(tag)] });
        expect(texts(id).filter((text) => text === "Heading")).toHaveLength(1);
        expect(texts(top)[0]).toBe("my edit");
        expect(children(id).filter((n) => contextualTargetOf(n) === shared)).toHaveLength(1);
      },
    );

    test("agent outlines, paste, calendar, a row added to the template and a children lock", async () => {
      const { ctx, ok, call, define, page, add, node, texts } = await store(backend);
      const task = await define("project");
      const original = await add("before");
      await add("inside", original);
      const template = await page(task, original);
      await ok("node.update", { id: original, text: "after" });
      expect(texts(template)).toEqual(["before"]);
      const tree = { parent: null, outline: "- project #project\n  - brought" };
      const made = await ok<{ ids: string[] }>("node.addTree", tree);
      const pasted = await ok<{ ids: string[] }>("node.addTree", { ...tree, source: "import" });
      expect(texts(present(made.ids[0], "new"))).toEqual(["brought", "before"]);
      expect(texts(present(pasted.ids[0], "pasted"))).toEqual(["brought"]);
      await add("journal", await page(DAYS_IDS.dayTag));
      const day = await ok<{ id: string }>("ext.days.today", { day: "2027-01-02" });
      expect(texts(day.id)).toEqual(["journal"]);
      const locked = await add("locked");
      await ok("node.lock", { id: locked, parts: ["children"] });
      const before = ctx.store.txTail.head();
      const refused = await call("node.update", { id: locked, setProps: [tagValue(task)] });
      const adding = await call("node.add", { parent: locked, text: "row" });
      expect(adding.status).toBe("failed");
      expect(refused.status).toBe("failed");
      if (refused.status === "failed" && adding.status === "failed")
        expect(refused.message).toBe(adding.message);
      expect(ctx.store.txTail.head()).toBe(before);
      expect(typeRefsOf(node(locked))).toEqual([]);
    });
  });
