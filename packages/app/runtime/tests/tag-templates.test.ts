import { afterEach, describe, expect, test } from "bun:test";
import fc from "fast-check";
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
import type { TemplateChanges } from "@kb/tags";
import { LOCK_IDS } from "@kb/locks";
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
type Counts = ReturnType<typeof TemplateChanges.parse>;
const nothing: Counts = {
  fingerprint: expect.any(String),
  added: 0,
  changed: 0,
  removed: 0,
  filled: 0,
  affected: 0,
};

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
    test("a preview cannot confirm a different default or row with the same counts", async () => {
      const { ok, call, define, page, add, node, preview } = await store(backend);
      const tag = await define("Meeting");
      const field = "f.place";
      await ok("field.define", { id: field, name: "Place" });
      await ok("node.update", {
        id: tag,
        setProps: [{ field: SYSTEM_IDS.fieldsField, value: { t: "ref", v: field } }],
      });
      const note = await add("Review", null, [tag]);
      const id = await page(tag);
      const place = (v: string) => ({ field, value: { t: "str", v } });
      await ok("node.update", { id, setProps: [place("Office")] });
      const source = await add("Agenda", id);
      const before = await preview({ tag });
      await ok("node.update", { id, unsetProps: [place("Office")], setProps: [place("Home")] });
      const changed = await preview({ tag });
      await ok("node.update", { id: source, text: "Revised" });
      const latest = await preview({ tag });
      for (const expected of [before, changed, latest])
        expect(expected).toMatchObject({ filled: 1, added: 1, affected: 1 });
      expect(changed).not.toEqual(before);
      for (const expected of [before, changed])
        expect(await call("ext.tags.update", { tag, expected })).toMatchObject({
          status: "failed",
          code: "conflict",
        });
      expect(node(note).props[field]).toBeUndefined();
      expect(node(note).children).toEqual([]);
      await ok("ext.tags.update", { tag, expected: latest });
      expect(node(note).props[field]).toEqual([{ t: "str", v: "Home" }]);
    });

    test("Update fills missing fields once, checks the preview and leaves locked notes alone", async () => {
      const { ok, call, define, page, add, node, preview, update } = await store(backend);
      const tag = await define("Meeting");
      const field = "f.place";
      await ok("field.define", { id: field, name: "Place" });
      await ok("node.update", {
        id: tag,
        setProps: [{ field: SYSTEM_IDS.fieldsField, value: { t: "ref", v: field } }],
      });
      const first = await add("Retro", null, [tag]);
      const second = await add("Review", null, [tag]);
      const personal = await add("Planning", null, [tag]);
      const mine = { field, value: { t: "str" as const, v: "Home" } };
      await ok("node.update", { id: personal, setProps: [mine] });
      const locked = await add("Standup", null, [tag]);
      await ok("node.lock", { id: locked, parts: ["values"] });
      const template = await page(tag);
      const place = { field, value: { t: "str" as const, v: "Office" } };
      await ok("node.update", { id: template, setProps: [place] });
      expect(typeRefsOf(node(template))).toEqual([]);
      const one = { ...nothing, affected: 1, filled: 1 };
      const expected = { ...one, blocked: [{ id: locked, text: "Standup" }] };
      expect(await preview({ tag })).toEqual({ ...expected, affected: 2, filled: 2 });
      expect(node(first).props[field]).toBeUndefined();
      expect(await update({ node: first })).toEqual(one);
      expect(node(first).props[field]).toEqual([place.value]);
      await ok("node.update", { id: first, unsetProps: [place] });
      expect(await preview({ node: first })).toEqual(nothing);
      expect(
        (
          await call("ext.tags.update", {
            tag,
            expected: { ...(await preview({ tag })), filled: 0 },
          })
        ).status,
      ).toBe("failed");
      expect(await update({ tag })).toEqual(expected);
      expect(node(locked).props[field]).toBeUndefined();
      expect(node(personal).props[field]).toEqual([mine.value]);
      expect(node(first).props[field]).toBeUndefined();
      expect(node(second).props[field]).toEqual([place.value]);
      await ok("node.update", { id: second, unsetProps: [tagValue(tag)] });
      expect(node(second).props[field]).toEqual([place.value]);
      await ok("node.update", { id: first, unsetProps: [tagValue(tag)] });
      await ok("node.update", { id: first, setProps: [tagValue(tag)] });
      expect(node(first).props[field]).toEqual([place.value]);
      await ok("node.update", { id: first, unsetProps: [place] });
      expect(await preview({ node: first })).toEqual(nothing);
    });

    for (const path of ["new note", "existing note", "Update from template", "from"] as const)
      test(`a locked template row supplies editable content through ${path}`, async () => {
        const { ok, define, add, page, children, node, update, preview } = await store(backend);
        const tag = await define("Meeting");
        const source = await add("Agenda", await page(tag));
        const before = path === "Update from template";
        const note = await add("Standup", null, before ? [tag] : []);
        if (before) await ok("node.update", { id: source, text: "New agenda" });
        await ok("node.lock", { id: source, parts: ["node", "fields", "values", "children"] });
        let parent = note;
        if (path === "new note") parent = await add("Retro", null, [tag]);
        else if (path === "from") parent = await page(await define("Review"), source);
        else if (path === "existing note")
          await ok("node.update", { id: note, setProps: [tagValue(tag)] });
        else {
          expect(await update({ node: note })).toEqual({ ...nothing, changed: 1, affected: 1 });
          expect(await preview({ node: note })).toEqual(nothing);
        }
        const copied = children(parent);
        expect(copied.map((row) => row.text)).toEqual([node(source).text]);
        const row = present(copied[0], "one copy");
        expect(row.props[LOCK_IDS.lockField]).toBeUndefined();
        await ok("node.update", { id: row.id, text: "Personal" });
        expect(node(row.id).text).toBe("Personal");
        expect(node(source).props[LOCK_IDS.lockField]).toHaveLength(1);
      });

    test("a lock placed on a copy keeps that copy personal on refresh", async () => {
      const { ok, define, page, add, children, node, update } = await store(backend);
      const tag = await define("Meeting");
      const source = await add("Agenda", await page(tag));
      const note = await add("Retro", null, [tag]);
      const copy = present(children(note)[0], "a copy");
      await ok("node.lock", { id: copy.id, parts: ["node"] });
      await ok("node.update", { id: source, text: "New agenda" });
      expect(await update({ node: note })).toEqual(nothing);
      expect(node(copy.id).text).toBe("Agenda");
      expect(node(copy.id).props[LOCK_IDS.lockField]).toHaveLength(1);
    });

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

    test("a moved copy survives edits and both kinds of removal while its unmoved neighbour follows the template", async () => {
      const { ok, define, page, add, node, texts, update } = await store(backend);
      const tag = await define("order");
      const template = await page(tag);
      const first = await add("one", template);
      const second = await add("two", template);
      const note = await add("note", null, [tag]);
      const other = await add("other", null, [tag]);
      const moved = [note, other].map((id) => present(node(id).children[1], "second"));
      for (const [i, parent] of [note, other].entries())
        await ok("node.update", { id: moved[i], parent, position: 0 });
      await ok("node.update", { id: first, text: "changed" });
      await ok("node.update", { id: second, text: "ignored" });
      await update({ node: note });
      expect(texts(note)).toEqual(["two", "changed"]);
      await ok("node.update", { id: other, unsetProps: [tagValue(tag)] });
      expect(node(other).children).toEqual([present(moved[1], "moved")]);
      await ok("node.delete", { id: second });
      await update({ node: note });
      expect(node(note).children[0]).toBe(moved[0]);
    });

    test("Update moves a surviving child out before deleting its heading and follows insertion and reordering", async () => {
      const { ok, define, page, add, node, texts, update, preview } = await store(backend);
      const tag = await define("plan");
      const template = await page(tag);
      const header = await add("Heading", template);
      const one = await add("one", header);
      const three = await add("three", template);
      const note = await add("note", null, [tag]);
      const [group, tail] = node(note).children;
      const last = present(tail, "three");
      const first = present(node(present(group, "heading")).children[0], "one");
      await ok("node.update", { id: one, parent: template, position: 0 });
      await ok("node.delete", { id: header });
      expect(await update({ tag })).toEqual({ ...nothing, changed: 1, removed: 1, affected: 1 });
      expect(node(note).children).toEqual([first, last]);
      const two = await add("two", template);
      await ok("node.update", { id: two, parent: template, position: 1 });
      expect(await update({ node: note })).toEqual({ ...nothing, added: 1, affected: 1 });
      expect(texts(note)).toEqual(["one", "two", "three"]);
      const middle = present(node(note).children[1], "two");
      const own = await add("mine", note);
      await ok("node.update", { id: own, parent: note, position: 1 });
      await ok("node.update", { id: three, parent: template, position: 0 });
      await update({ node: note });
      expect(node(note).children).toEqual([last, own, first, middle]);
      await ok("node.update", { id: one, parent: two });
      await update({ tag });
      expect(node(note).children).toEqual([last, own, middle]);
      expect(node(middle).children).toEqual([first]);
      expect(await preview({ tag })).toEqual(nothing);
    });

    test("an edited leaf keeps its place while its heading gets new rows, groups and text", async () => {
      const { ok, define, page, add, node, texts, update, preview } = await store(backend);
      const tag = await define("trip");
      const template = await page(tag);
      const packing = await add("Packing", template);
      await add("Water", packing);
      const clothes = await add("Clothes", template);
      await add("Jacket", clothes);
      const note = await add("note", null, [tag]);
      const top = present(node(note).children[0], "Packing");
      const water = present(node(top).children[0], "Water");
      const group = present(node(note).children[1], "Clothes");
      const jacket = present(node(group).children[0], "Jacket");
      await ok("node.update", { id: water, text: "Water packed" });
      await ok("node.update", { id: clothes, parent: packing });
      const moved = { ...nothing, changed: 1, affected: 1 };
      expect(await preview({ node: note })).toEqual(moved);
      expect(await update({ tag })).toEqual(moved);
      expect(node(top).children).toEqual([water, group]);
      expect(node(group).children).toEqual([jacket]);
      await add("Lunch", packing);
      expect(await update({ node: note })).toEqual({ ...nothing, added: 1, affected: 1 });
      await ok("node.update", { id: packing, text: "Ready" });
      expect(await update({ tag })).toEqual(moved);
      expect(node(note).children).toEqual([top]);
      expect(node(top).text).toBe("Ready");
      expect(texts(top)).toEqual(["Water packed", "Clothes", "Lunch"]);
      expect(await preview({ node: note })).toEqual(nothing);
    });

    test("after Update untouched rows follow their template under each surviving heading", async () => {
      const moves = fc.array(fc.tuple(fc.nat(5), fc.nat(2), fc.boolean()), {
        minLength: 5,
        maxLength: 12,
      });
      await fc.assert(
        fc.asyncProperty(moves, async (changes) => {
          const { ok, define, page, add, node, children, update, preview } = await store(backend);
          const tag = await define("packing");
          const template = await page(tag);
          const left = await add("left", template);
          const right = await add("right", template);
          const water = await add("water", left);
          const group = async (index: number, parent: string) => {
            const id = await add("group" + index, parent);
            await add("item" + index, id);
            return id;
          };
          const rows = [await group(0, right), await group(1, template)];
          const note = await add("note", null, [tag]);
          const a = present(node(note).children[0], "left");
          const b = present(node(note).children[1], "right");
          const leaf = present(node(a).children[0], "water");
          await ok("node.update", { id: leaf, text: "mine" });
          const own = await add("handwritten", b);
          const held = new Set([left, right, a, b, water, leaf, own]);
          function outline(id: string): unknown[] {
            return children(id)
              .filter((child) => !held.has(child.id))
              .map((child) => [child.text, outline(child.id)]);
          }
          for (const [index, [item, where, first]] of changes.entries()) {
            const parent = present([template, left, right][where], "destination");
            const id = rows[item];
            if (id === undefined) rows[item] = await group(index + 2, parent);
            else await ok("node.update", { id, parent, ...(first ? { position: 0 } : {}) });
            await update({ node: note });
            expect(node(a).children).toContain(leaf);
            expect(node(leaf).text).toBe("mine");
            expect(node(b).children).toContain(own);
            expect(node(note).children.filter((child) => held.has(child))).toEqual([a, b]);
            for (const [from, to] of [
              [template, note],
              [left, a],
              [right, b],
            ] as const)
              expect(outline(to)).toEqual(outline(from));
            expect(await preview({ node: note })).toEqual(nothing);
          }
        }),
        { numRuns: 8 },
      );
    }, 45000);

    test("a personal leaf keeps every ancestor when the template moves the group", async () => {
      const { ok, define, page, add, node, update, preview, root } = await store(backend);
      const tag = await define("group");
      const source = await page(tag);
      const heading = await add("heading", source);
      const sub = await add("sub", heading);
      await add("leaf", sub);
      const other = await add("other", source);
      const mine = await add("mine", null, [tag]);
      const untouched = await add("untouched", null, [tag]);
      const first = (id: string) => present(node(id).children[0], "first child");
      const top = first(mine);
      const group = first(top);
      const leaf = first(group);
      const moved = first(first(untouched));
      await ok("node.update", { id: leaf, text: "personal" });
      await ok("node.update", { id: sub, parent: other });
      expect(await preview({ node: mine })).toEqual(nothing);
      await update({ tag });
      expect(first(top)).toBe(group);
      expect(first(present(node(untouched).children[1], "other"))).toBe(moved);
      await ok("node.update", { id: sub, parent: source, position: 0 });
      await ok("node.delete", { id: heading });
      await update({ tag });
      expect(first(untouched)).toBe(moved);
      await ok("node.update", { id: mine, unsetProps: [tagValue(tag)] });
      const reopened = await openKb(root);
      for (const [parent, child] of [
        [mine, top],
        [top, group],
        [group, leaf],
      ] as const)
        expect(reopened.index.getNode(parent)?.children).toEqual([child]);
      expect(reopened.index.getNode(leaf)?.text).toBe("personal");
    });

    test("a tag's new rows go before the next tag without refreshing or moving its copies", async () => {
      const { ok, define, add, page, node, texts, update, preview } = await store(backend);
      const a = await define("a");
      const b = await define("b");
      const left = await page(a);
      const right = await page(b);
      await add("A1", left);
      const b1 = await add("B1", right);
      const b2 = await add("B2", right);
      const note = await add("note", null, [a, b]);
      const anchors = node(note).children.slice(1).map(node);
      await add("A2", left);
      expect(await update({ tag: a })).toEqual({ ...nothing, added: 1, affected: 1 });
      expect(texts(note)).toEqual(["A1", "A2", "B1", "B2"]);
      expect(await preview({ node: note })).toEqual(nothing);
      await ok("node.update", { id: b1, text: "later" });
      await ok("node.update", { id: b2, parent: right, position: 0 });
      await add("A3", left);
      await update({ tag: a });
      expect(texts(note)).toEqual(["A1", "A2", "A3", "B1", "B2"]);
      expect(node(note).children.slice(3).map(node)).toEqual(anchors);
      expect(await preview({ tag: a })).toEqual(nothing);
      expect((await preview({ tag: b })).changed).toBeGreaterThan(0);
    });

    test("the second tag keeps a shared link in its own place without the first tag's empty heading", async () => {
      const { ok, define, page, add, node, update } = await store(backend);
      const a = await define("a");
      const b = await define("b");
      const heading = await add("heading", await page(a));
      const shared = await add("target");
      for (const parent of [heading, await page(b)])
        await ok("node.add", {
          parent,
          text: "",
          props: [{ field: SYSTEM_IDS.refTargetField, value: { t: "ref", v: shared } }],
        });
      await add("after", await page(b));
      const note = await add("note", null, [a, b]);
      const after = present(node(note).children[1], "after");
      const link = present(node(present(node(note).children[0], "heading")).children[0], "link");
      await ok("node.update", { id: note, unsetProps: [tagValue(a)] });
      expect(node(note).children).toEqual([link, after]);
      expect(await update({ node: note })).toEqual(nothing);
    });

    test("offering a supplied group to another template makes every original personal", async () => {
      const { ok, define, page, add, node, update } = await store(backend);
      const a = await define("a");
      const b = await define("b");
      const source = await add("one", await page(a));
      await add("child", source);
      const note = await add("note", null, [a, b]);
      const original = present(node(note).children[0], "one");
      const below = node(original).children;
      await page(b, original);
      await ok("node.update", { id: source, text: "edited" });
      expect(await update({ node: note })).toEqual(nothing);
      await ok("node.update", { id: note, unsetProps: [tagValue(a)] });
      await ok("node.update", { id: note, unsetProps: [tagValue(b)] });
      expect(node(note).children).toEqual([original]);
      expect(node(original).children).toEqual(below);
      await ok("node.update", { id: note, setProps: [tagValue(a), tagValue(b)] });
      expect(await update({ node: note })).toEqual(nothing);
      expect(node(note).children).toEqual([original]);
    });

    test("mixed template edits keep personal rows and Update reaches a fixed point", async () => {
      const steps = fc.array(
        fc.tuple(
          fc.constantFrom(
            "write",
            "edit",
            "move",
            "offer",
            "tag",
            "insert",
            "rename",
            "reorder",
            "remove",
            "update",
          ),
          fc.nat(),
          fc.boolean(),
        ),
        { minLength: 18, maxLength: 32 },
      );
      await fc.assert(
        fc.asyncProperty(steps, async (actions) => {
          const { ctx, ok, define, page, add, node, update, preview } = await store(backend);
          const a = await define("a");
          const b = await define("b");
          const left = await page(a);
          const right = await page(b);
          const shared = await add("shared");
          for (const parent of [left, right]) {
            await ok("node.add", {
              text: "",
              parent,
              props: [{ field: SYSTEM_IDS.refTargetField, value: { t: "ref", v: shared } }],
            });
            await add("one", parent);
            await add("two", parent);
          }
          const note = await add("note", null, [a, b]);
          const personal = new Map<string, string>();
          async function changeSource(template: string, step: string, n: number, text: string) {
            const rows = node(template).children;
            const source = rows[n % rows.length];
            if (step === "insert") await add(text, template);
            if (source !== undefined) {
              if (step === "rename") await ok("node.update", { id: source, text });
              if (step === "reorder")
                await ok("node.update", { id: source, parent: template, position: 0 });
              if (step === "remove") await ok("node.delete", { id: source });
            }
          }
          async function twice(tag: string) {
            const other = tag === a ? b : a;
            const scoped =
              typeRefsOf(node(note)).includes(tag) && !(await preview({ tag: other })).affected;
            await update(scoped ? { tag } : { node: note });
            const head = ctx.store.txTail.head();
            expect(await preview({ node: note })).toEqual(nothing);
            for (const id of [a, b]) expect(await preview({ tag: id })).toEqual(nothing);
            expect(await update({ node: note })).toEqual(nothing);
            expect(ctx.store.txTail.head()).toBe(head);
          }
          for (const [index, [step, n, second]] of actions.entries()) {
            const tag = second ? b : a;
            const template = second ? right : left;
            const text = step + index;
            const children = node(note).children;
            const id = children[n % children.length];
            if (step === "write") personal.set(await add(text, note), text);
            if (step === "tag") {
              const key = typeRefsOf(node(note)).includes(tag) ? "unsetProps" : "setProps";
              await ok("node.update", { id: note, [key]: [tagValue(tag)] });
            }
            await changeSource(template, step, n, text);
            if (id !== undefined) {
              if (step === "edit") {
                await ok("node.update", { id, text });
                personal.set(id, text);
              }
              if (step === "move" && children.length > 1 && !personal.has(id)) {
                await ok("node.update", { id, parent: note, position: children[0] === id ? 1 : 0 });
                personal.set(id, node(id).text);
              }
              if (step === "offer" && typeRefsOf(node(note)).includes(tag)) {
                await page(tag, id);
                personal.set(id, node(id).text);
              }
            }
            if (step === "update" || index === actions.length - 1) await twice(tag);
            for (const [key, content] of personal) {
              expect(node(note).children).toContain(key);
              expect(node(key).text).toBe(content);
            }
          }
        }),
        { numRuns: 12 },
      );
    }, 45000);

    test("a page and a store with different row orders agree which notes to leave alone", async () => {
      const { ok, define, add, page, preview, texts } = await store(backend);
      const tag = await define("Meeting");
      for (const id of ["zulu", "alpha", "open"])
        await ok("node.add", { id, text: id, tags: [tag] });
      await add("Agenda", await page(tag));
      for (const id of ["zulu", "alpha"]) await ok("node.lock", { id, parts: ["children"] });
      const blocked = ["alpha", "zulu"].map((id) => ({ id, text: id }));
      const expected = await preview({ tag });
      expect(expected).toEqual({ ...nothing, added: 1, affected: 1, blocked });
      await ok("ext.tags.update", { tag, expected });
      expect(texts("open")).toEqual(["Agenda"]);
      expect(texts("alpha")).toEqual([]);
      expect(texts("zulu")).toEqual([]);
    });

    test("the preview leaves locked notes alone and applies just the other changes", async () => {
      const { ok, call, define, add, page, preview, texts } = await store(backend);
      const tag = await define("Meeting");
      const first = await add("Standup", null, [tag]);
      const free = await add("Review", null, [tag]);
      const second = await add("Retro", null, [tag]);
      await add("Agenda", await page(tag));
      for (const id of [first, second]) await ok("node.lock", { id, parts: ["children"] });
      const blocked = [
        { id: first, text: "Standup" },
        { id: second, text: "Retro" },
      ];
      const expected = await preview({ tag });
      expect(expected).toEqual({ ...nothing, added: 1, affected: 1, blocked });
      expect(await preview({ node: first })).toEqual({ ...nothing, blocked: blocked.slice(0, 1) });
      for (const id of [first, second, free]) expect(texts(id)).toEqual([]);
      await ok("ext.tags.update", { tag, expected });
      expect(texts(free)).toEqual(["Agenda"]);
      expect(await preview({ tag })).toEqual({ ...nothing, blocked });
      for (const id of [first, second]) {
        expect(texts(id)).toEqual([]);
        await ok("node.unlock", { id });
      }
      const both = await preview({ tag });
      expect(both).toEqual({ ...nothing, added: 2, affected: 2 });
      await ok("node.lock", { id: first, parts: ["children"] });
      expect((await call("ext.tags.update", { tag, expected: both })).status).toBe("failed");
      const stale = await preview({ tag });
      await ok("node.unlock", { id: first });
      await ok("node.lock", { id: second, parts: ["children"] });
      expect((await call("ext.tags.update", { tag, expected: stale })).status).toBe("failed");
      for (const id of [first, second]) expect(texts(id)).toEqual([]);
      await ok("node.unlock", { id: second });
      await ok("ext.tags.update", { tag, expected: both });
      for (const id of [first, second, free]) expect(texts(id)).toEqual(["Agenda"]);
    });

    test("a skipped removal leaves no copy in the shared Trash list", async () => {
      const { ctx, ok, define, add, page, children, update } = await store(backend);
      expect(
        await invoke(ctx, {
          id: "node.update",
          actor: "human",
          approved: true,
          input: {
            id: extensionNodeId("core"),
            setProps: [{ field: SYSTEM_IDS.trashEnabledField, value: { t: "bool", v: true } }],
          },
        }),
      ).toMatchObject({ status: "succeeded" });
      const tag = await define("Meeting");
      const source = await add("Agenda", await page(tag));
      const first = await add("Retro", null, [tag]);
      const second = await add("Review", null, [tag]);
      const kept = present(children(first)[0], "first copy").id;
      const dropped = present(children(second)[0], "second copy").id;
      await ok("node.delete", { id: source });
      await ok("node.lock", { id: first, parts: ["children"] });
      expect(await update({ tag })).toEqual({
        ...nothing,
        affected: 1,
        removed: 1,
        blocked: [{ id: first, text: "Retro" }],
      });
      expect(children(first).map((child) => child.id)).toEqual([kept]);
      expect(ctx.index.trashed.has(kept)).toBe(false);
      expect(ctx.index.trashed.has(dropped)).toBe(true);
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
      const count = { ...nothing, added: 2, changed: 1, removed: 2, affected: 2 };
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
      await ok("node.update", { id: source, text: "renamed" });
      expect(await update({ node: note })).toEqual({ ...nothing, changed: 1, affected: 1 });
      expect(node(copy).text).toBe("renamed");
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
