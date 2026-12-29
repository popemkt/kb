/**
 * `node.putBack` takes a delete back (DESIGN.md → Putting a node back): the
 * nodes come back as the store held them, whatever they hold, and only their
 * place is judged. Its promises are the action's, not a backend's, so they
 * hold over every store backend.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { type KbNode, present, SYSTEM_IDS } from "@kb/model";
import { invoke } from "../src/invoke.ts";
import { bunFileSystemLayer } from "../src/platform.ts";
import { resetRegistryCache } from "../src/registry.ts";
import { openKb } from "../src/session.ts";
import { createStore, STORE_BACKENDS } from "../src/store-selection.ts";

const AT = "2020-01-01T00:00:00.000Z";
const node = (id: string, part: Partial<KbNode> = {}): KbNode => ({
  id,
  text: id,
  props: {},
  children: [],
  createdAt: AT,
  updatedAt: AT,
  ...part,
});
const ref = (v: string) => ({ t: "ref" as const, v });
/** A batch's call that sets `value` on the field `n.f` of `n.b`. */
const set = (value: KbNode["props"][string][number]) => ({
  action: "node.update",
  input: { id: "n.b", setProps: [{ field: "n.f", value }] },
});

describe.each([...STORE_BACKENDS])("node.putBack over a %s store", (backend) => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "kb-node-put-back-"));
    await Effect.runPromise(createStore(root, backend).pipe(Effect.provide(bunFileSystemLayer)));
    resetRegistryCache();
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
    await call("node.add", { id: "n.top", text: "top", parent: null });
    for (const id of ["n.a", "n.z"]) await call("node.add", { id, text: id, parent: "n.top" });
    const nodeOf = (id: string) => ctx.nodes.find((one) => one.id === id);
    /** Put `input` back: what it answered, after checking a refused one left the store as it was. */
    const refused = async (input: Record<string, unknown>) => {
      const head = ctx.log.head;
      const receipt = await invoke(ctx, { id: "node.putBack", input });
      expect(ctx.log.head).toBe(head);
      return receipt.status === "failed" ? receipt.code : receipt.status;
    };
    return { ctx, call, nodeOf, refused };
  }

  test("puts back what no write of today could make, every key of it, and says so to the next to open the store", async () => {
    const { ctx, call, nodeOf } = await opened();
    // A field and, before it, a node that uses it; a value of a node and of a
    // field that are gone; and what a later kb wrote.
    const later = { later: { by: "a newer kb" } };
    const nodes: KbNode[] = [
      node("n.b", { children: ["n.b1", "n.f"], props: { "n.gone": [{ t: "str", v: "kept" }] } }),
      node("n.b1", {
        props: { "n.f": [{ t: "num", v: 3 }], [SYSTEM_IDS.typeField]: [ref("n.gone-tag")] },
        ...later,
      }),
      node("n.f", {
        props: {
          [SYSTEM_IDS.typeField]: [ref(SYSTEM_IDS.field)],
          [SYSTEM_IDS.cardinalityField]: [ref(SYSTEM_IDS.cardinalityOne)],
        },
      }),
    ];
    const head = ctx.log.head;
    expect(await call("node.putBack", { nodes, parent: "n.top", position: 1 })).toEqual({
      ids: ["n.b", "n.b1", "n.f"],
    });
    expect(ctx.log.head).toBe(head + 1);
    expect(nodeOf("n.top")?.children).toEqual(["n.a", "n.b", "n.z"]);
    const again = await openKb(root);
    for (const { order: _order, ...was } of nodes) {
      const { order: _rank, ...is } = present(
        again.nodes.find((one) => one.id === was.id),
        was.id,
      );
      expect(is).toEqual(was);
    }
  });

  test("leaves out a child that is not put back with it, whether it is gone or stands elsewhere", async () => {
    const { call, nodeOf } = await opened();
    const top = node("n.b", { children: ["n.a", "n.gone", "n.b1"] });
    await call("node.putBack", { nodes: [top, node("n.b1")], parent: null });
    expect(nodeOf("n.b")?.children).toEqual(["n.b1"]);
    expect(nodeOf("n.top")?.children).toEqual(["n.a", "n.z"]);
  });

  test("moves each out of Trash to its own place, however they were filed there since", async () => {
    const { call, nodeOf } = await opened();
    // Under each other the other way round, with a node of someone else's between them.
    await call("node.add", { id: "n.b2", text: "n.b2", parent: SYSTEM_IDS.trash });
    await call("node.add", { id: "n.theirs", text: "theirs", parent: "n.b2" });
    await call("node.add", { id: "n.b1", text: "n.b1", parent: "n.theirs" });
    const nodes = [node("n.b", { children: ["n.b1"] }), node("n.b1", { children: ["n.b2"] })];
    await call("node.putBack", { nodes: [...nodes, node("n.b2")], parent: "n.top", position: 1 });
    expect(["n.top", "n.b", "n.b1", "n.b2", "n.theirs"].map((id) => nodeOf(id)?.children)).toEqual([
      ["n.a", "n.b", "n.z"],
      ["n.b1"],
      ["n.b2"],
      ["n.theirs"],
      [],
    ]);
    expect(nodeOf(SYSTEM_IDS.trash)?.children).toEqual([]);
  });

  test("is refused, and writes nothing, where it has no place", async () => {
    const { refused } = await opened();
    const b = node("n.b", { children: ["n.b1"] });
    expect(await refused({ nodes: [node("n.a")], parent: null })).toBe("ambiguous");
    expect(await refused({ nodes: [b, node("n.b1")], parent: "n.gone" })).toBe("not_found");
    expect(await refused({ nodes: [b, node("n.loose")], parent: null })).toBe("invalid_input");
    expect(await refused({ nodes: [b, node("n.b1"), b], parent: null })).toBe("invalid_input");
    expect(await refused({ nodes: [], parent: null })).toBe("invalid_input");
  });

  test("keeps the rules a write is held to by who makes it", async () => {
    const { refused } = await opened();
    // A person writes no system node of their own, put back or not.
    expect(await refused({ nodes: [node("sys.evil")], parent: null })).toBe("forbidden");
  });

  test("judges what the same batch writes beside it as the new write it is", async () => {
    const { ctx, call } = await opened();
    const typed = {
      [SYSTEM_IDS.typeField]: [ref(SYSTEM_IDS.field)],
      [SYSTEM_IDS.fieldTypeField]: [ref(SYSTEM_IDS.ftNumber)],
    };
    await call("node.putBack", { nodes: [node("n.f", { props: typed })], parent: null });
    const putBack = {
      action: "node.putBack",
      input: { nodes: [node("n.b", { props: { "n.f": [{ t: "str", v: "old" }] } })], parent: null },
    };
    const head = ctx.log.head;
    const bad = await invoke(ctx, {
      id: "node.batch",
      input: { calls: [putBack, set({ t: "str", v: "new" })] },
    });
    expect(bad).toMatchObject({ status: "failed", code: "invalid_input" });
    expect(ctx.log.head).toBe(head);
    expect(await call("node.batch", { calls: [putBack, set({ t: "num", v: 4 })] })).toEqual({
      ids: ["n.b", "n.b"],
      removed: [],
    });
    expect(ctx.log.head).toBe(head + 1);
  });
});
