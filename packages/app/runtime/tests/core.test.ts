import { NO_SWITCHES } from "@kb/contracts";
import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { Effect } from "effect";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  canonicalJson,
  present,
  SYSTEM_IDS,
  StoreState,
  txIntegrityError,
  viewOptionId,
  type KbNode,
} from "@kb/model";
import { kbManifestDef } from "@kb/operations";
import { ensureSystemSeed } from "@kb/seed";
import { JsonlStore } from "@kb/store-jsonl";
import { bunFileSystemLayer } from "../src/platform.ts";
import { openKb } from "../src/session.ts";
import { invoke } from "../src/invoke.ts";
import { registryFor } from "../src/registry.ts";
import { bundledFold, bundledSeed } from "@kb/bundled";

/** The `at` a test commit records; the tail wants one and none of these assert on it. */
const TX_AT = "2026-01-01T00:00:00.000Z";

async function tempRoot(): Promise<string> {
  return mkdtemp(join(tmpdir(), "kb-test-"));
}

describe("JsonlStore", () => {
  let root: string;
  beforeEach(async () => {
    root = await tempRoot();
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test("round-trip is byte-stable", async () => {
    const store = new JsonlStore(root);
    const at = "2026-01-01T00:00:00.000Z";
    const nodes: KbNode[] = [
      {
        id: "01HZZZZZZZZZZZZZZZZZZZZZZ1",
        text: "b",
        props: { [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }] },
        children: ["01HZZZZZZZZZZZZZZZZZZZZZZ2"],
        createdAt: at,
        updatedAt: at,
      },
      {
        id: "01HZZZZZZZZZZZZZZZZZZZZZZ2",
        text: "a",
        props: {},
        children: [],
        createdAt: at,
        updatedAt: at,
      },
    ];
    await Effect.runPromise(store.commitEffect({ upserts: nodes, deletes: [] }, { at: TX_AT }));
    const first = await readFile(join(root, ".kb", "nodes.jsonl"), "utf8");
    const loaded = await Effect.runPromise(store.loadEffect);
    await Effect.runPromise(store.commitEffect({ upserts: loaded, deletes: [] }, { at: TX_AT }));
    const second = await readFile(join(root, ".kb", "nodes.jsonl"), "utf8");
    expect(second).toBe(first);
    // sorted by id, canonical keys
    const lines = first.trim().split("\n");
    expect(present(lines[0], "expected lines[0]").startsWith('{"children"')).toBe(true);
    expect(
      JSON.parse(present(lines[0], "expected lines[0]")).id <
        JSON.parse(present(lines[1], "expected lines[1]")).id,
    ).toBe(true);
    expect(lines[0]).toBe(canonicalJson(JSON.parse(present(lines[0], "expected lines[0]"))));
  });
});

describe("opening migrates the legacy date carrier", () => {
  let root: string;
  beforeEach(async () => {
    root = await tempRoot();
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test("a {t:date} value is rewritten to the one carrier, once", async () => {
    const at = "2026-01-01T00:00:00.000Z";
    const legacy: KbNode = {
      id: "01HZZZZZZZZZZZZZZZZZZZZZZ9",
      text: "due soon",
      props: { f_due: [{ t: "date", v: "2026-09-28" }] },
      children: [],
      createdAt: at,
      updatedAt: at,
    };
    await Effect.runPromise(
      new JsonlStore(root).commitEffect(
        { upserts: [...bundledSeed(), legacy], deletes: [] },
        { at: TX_AT },
      ),
    );
    const ctx = await openKb(root);
    expect(ctx.nodes.find((n) => n.id === legacy.id)?.props).toEqual({
      f_due: [{ t: "str", v: "2026-09-28" }],
    });
    // The rewrite is committed, so reopening is a read again.
    const bytes = await readFile(join(root, ".kb", "nodes.jsonl"), "utf8");
    await openKb(root);
    expect(await readFile(join(root, ".kb", "nodes.jsonl"), "utf8")).toBe(bytes);
  });
});

describe("system seed", () => {
  let root: string;
  beforeEach(async () => {
    root = await tempRoot();
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test("created on first init and idempotent", async () => {
    const ctx1 = await openKb(root);
    const ids = new Set(ctx1.nodes.map((n) => n.id));
    for (const s of bundledSeed()) {
      expect(ids.has(s.id)).toBe(true);
    }
    const bytes1 = await readFile(join(root, ".kb", "nodes.jsonl"), "utf8");

    const ctx2 = await openKb(root);
    expect(ctx2.nodes.length).toBe(ctx1.nodes.length);
    const bytes2 = await readFile(join(root, ".kb", "nodes.jsonl"), "utf8");
    expect(bytes2).toBe(bytes1);

    const again = ensureSystemSeed(ctx2.nodes, bundledFold());
    expect(again.seeded).toBe(false);
  });

  test("sys.tag stays untyped so tagness is a kind, not a chip", () => {
    // A ref to sys.tag in the kind slot means "this node is a supertag", and
    // a node's chips skip it, so it never renders as one. Self-typing it
    // would put it in every tag picker, where applying it would look like
    // tagging while actually changing the node's kind.
    const tag = bundledSeed().find((n) => n.id === SYSTEM_IDS.tag);
    expect(tag).toBeDefined();
    expect(present(tag, "expected tag").props[SYSTEM_IDS.typeField]).toBeUndefined();
  });

  test("seed fills prop keys a stored sys node lacks, and never rewrites one it has", () => {
    const seeded = bundledSeed();
    const tagSeed = present(
      seeded.find((n) => n.id === SYSTEM_IDS.tag),
      "expected seeded.find((n) => n.id === SYSTEM_IDS.tag)",
    );

    // An older store: sys.tag predates its field template, and the
    // owner customized the store's default view type.
    const owned = [{ t: "ref" as const, v: viewOptionId("layout.read") }];
    const stored = seeded.map((n) => {
      if (n.id === SYSTEM_IDS.tag) return { ...n, props: {} };
      if (n.id === SYSTEM_IDS.viewsRoot)
        return { ...n, props: { ...n.props, [SYSTEM_IDS.viewDefaultField]: owned } };
      return n;
    });

    const result = ensureSystemSeed(stored, bundledFold());
    expect(result.seeded).toBe(true);
    const byId = new Map(result.nodes.map((n) => [n.id, n]));

    // Absent keys arrive.
    expect(
      present(byId.get(SYSTEM_IDS.tag), "expected byId.get(SYSTEM_IDS.tag)").props[
        SYSTEM_IDS.fieldsField
      ],
    ).toEqual(tagSeed.props[SYSTEM_IDS.fieldsField]);

    // A key the store already carries is the owner's, seed default or not.
    expect(
      present(byId.get(SYSTEM_IDS.viewsRoot), "the store's view options").props[
        SYSTEM_IDS.viewDefaultField
      ],
    ).toEqual(owned);
  });
});

describe("registry + operations", () => {
  let root: string;
  beforeEach(async () => {
    root = await tempRoot();
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test("manifest exposes JSON schemas", async () => {
    const registry = await Effect.runPromise(
      registryFor(null, NO_SWITCHES).pipe(Effect.provide(bunFileSystemLayer)),
    );
    const m = registry.manifestEntries();
    expect(m.some((a) => a.id === "node.add")).toBe(true);
    const add = present(
      m.find((a) => a.id === "graph.query"),
      'expected m.find((a) => a.id === "graph.query")',
    );
    expect(add.inputSchema).toBeTruthy();
    expect(add.mode).toEqual({ kind: "read" });
  });

  test("the listing says each action's schemas, unless a caller asks for none", async () => {
    const ctx = await openKb(root);
    const listed = async (input: object) => {
      const receipt = await invoke(ctx, { id: "kb.manifest", input });
      if (receipt.status !== "succeeded") throw new Error(receipt.message);
      // As it goes over the wire, where a key with no value is no key.
      return JSON.parse(JSON.stringify(receipt.output)) as Record<string, unknown> & {
        actions: Record<string, unknown>[];
      };
    };
    const whole = await listed({});
    expect(whole.actions.every((a) => "inputSchema" in a && "outputSchema" in a)).toBe(true);
    const named = await listed({ schemas: false });
    expect(named).toEqual({
      ...whole,
      actions: whole.actions.map(({ inputSchema: _in, outputSchema: _out, ...rest }) => rest),
    });
    // The page reads it as the same listing.
    expect(kbManifestDef.outputSchema.safeParse(named).success).toBe(true);
  });

  test("invoke happy path: field, tag, node, query refs", async () => {
    const ctx = await openKb(root);

    const field = await invoke(ctx, {
      id: "field.define",
      input: { name: "status" },
    });
    expect(field.status).toBe("succeeded");
    if (field.status !== "succeeded") return;
    const statusId = (field.output as { id: string }).id;

    const tag = await invoke(ctx, {
      id: "tag.define",
      input: { name: "todo", fields: ["status"] },
    });
    expect(tag.status).toBe("succeeded");
    if (tag.status !== "succeeded") return;
    const todoId = (tag.output as { id: string }).id;

    const added = await invoke(ctx, {
      id: "node.add",
      input: {
        text: "Ship M1 [[sys.tag|tag]]",
        tags: ["todo"],
        props: [{ field: "status", value: { t: "str", v: "doing" } }],
      },
    });
    expect(added.status).toBe("succeeded");
    if (added.status !== "succeeded") return;
    const nodeId = (added.output as { id: string }).id;

    const got = await invoke(ctx, {
      id: "node.get",
      input: { id: nodeId, depth: 0 },
    });
    expect(got.status).toBe("succeeded");

    // datalog join over type ref
    const q = await invoke(ctx, {
      id: "graph.query",
      input: {
        query: `[:find ?id ?tag
                 :where [?n :node/id ?id]
                        [?n :f/${SYSTEM_IDS.typeField} ?t]
                        [?t :node/id ?tag]]`,
      },
    });
    expect(q.status).toBe("succeeded");
    if (q.status !== "succeeded") return;
    const rows = (q.output as { rows: unknown[][] }).rows;
    expect(rows.some((r) => r[0] === nodeId && r[1] === todoId)).toBe(true);

    // mentions extracted
    const mq = await invoke(ctx, {
      id: "graph.query",
      input: {
        query: `[:find ?from ?to
                 :where [?e :node/mentions ?m]
                        [?e :node/id ?from]
                        [?m :node/id ?to]]`,
      },
    });
    expect(mq.status).toBe("succeeded");
    if (mq.status !== "succeeded") return;
    const mrows = (mq.output as { rows: unknown[][] }).rows;
    expect(mrows.some((r) => r[0] === nodeId && r[1] === SYSTEM_IDS.tag)).toBe(true);

    // status field prop
    const sq = await invoke(ctx, {
      id: "graph.query",
      input: {
        query: `[:find ?id ?v
                 :where [?n :node/id ?id]
                        [?n :f/${statusId} ?v]]`,
      },
    });
    expect(sq.status).toBe("succeeded");
    if (sq.status !== "succeeded") return;
    expect(
      (sq.output as { rows: unknown[][] }).rows.some((r) => r[0] === nodeId && r[1] === "doing"),
    ).toBe(true);
  });

  test("invoke failure: unknown action and ambiguous field", async () => {
    const ctx = await openKb(root);
    const unknown = await invoke(ctx, { id: "nope", input: {} });
    expect(unknown.status).toBe("failed");
    if (unknown.status === "failed") {
      expect(unknown.code).toBe("unknown_action");
    }

    await invoke(ctx, { id: "field.define", input: { name: "dup" } });
    await invoke(ctx, {
      id: "field.define",
      input: { name: "dup", id: "01CUSTOMFIELD0000000000001" },
    });
    // two fields named dup → resolve by name is ambiguous
    const bad = await invoke(ctx, {
      id: "node.add",
      input: {
        text: "x",
        props: [{ field: "dup", value: { t: "str", v: "y" } }],
      },
    });
    expect(bad.status).toBe("failed");
    if (bad.status === "failed") {
      expect(bad.code).toBe("ambiguous");
    }

    // never throws
    expect(async () => {
      await invoke(ctx, { id: "node.get", input: { id: "missing" } });
    }).not.toThrow();
  });

  test("node.update rejects moves into own subtree", async () => {
    const ctx = await openKb(root);
    const a = await invoke(ctx, { id: "node.add", input: { text: "a" } });
    const aId = (a as { output: { id: string } }).output.id;
    const b = await invoke(ctx, {
      id: "node.add",
      input: { text: "b", parent: aId },
    });
    const bId = (b as { output: { id: string } }).output.id;
    const c = await invoke(ctx, {
      id: "node.add",
      input: { text: "c", parent: bId },
    });
    const cId = (c as { output: { id: string } }).output.id;

    const selfMove = await invoke(ctx, {
      id: "node.update",
      input: { id: aId, parent: aId },
    });
    expect(selfMove.status).toBe("failed");

    const cycleMove = await invoke(ctx, {
      id: "node.update",
      input: { id: aId, parent: cId },
    });
    expect(cycleMove.status).toBe("failed");
    if (cycleMove.status === "failed") {
      expect(cycleMove.code).toBe("invalid_move");
    }

    // legal reparent still works
    const ok = await invoke(ctx, {
      id: "node.update",
      input: { id: cId, parent: aId },
    });
    expect(ok.status).toBe("succeeded");
  });

  test("node.delete cascades descendants and core rejects shallow orphan tx", async () => {
    const ctx = await openKb(root);
    const parent = await invoke(ctx, { id: "node.add", input: { id: "n.parent", text: "parent" } });
    expect(parent.status).toBe("succeeded");
    await invoke(ctx, {
      id: "node.add",
      input: { id: "n.child", text: "child", parent: "n.parent" },
    });
    await invoke(ctx, {
      id: "node.add",
      input: { id: "n.grandchild", text: "grandchild", parent: "n.child" },
    });

    const deleted = await invoke(ctx, {
      id: "node.delete",
      input: { id: "n.parent" },
    });
    expect(deleted.status).toBe("succeeded");
    expect(ctx.nodes.some((node) => node.id === "n.child" || node.id === "n.grandchild")).toBe(
      false,
    );

    const p: KbNode = {
      id: "p",
      text: "p",
      props: {},
      children: ["c"],
      createdAt: "",
      updatedAt: "",
    };
    const c: KbNode = { id: "c", text: "c", props: {}, children: [], createdAt: "", updatedAt: "" };
    expect(txIntegrityError(StoreState.of([p, c]), { upserts: [], deletes: ["p"] })).toContain(
      "orphan descendant c",
    );
    // One the transaction writes is one it says stands.
    expect(txIntegrityError(StoreState.of([p, c]), { upserts: [c], deletes: ["p"] })).toBeNull();
  });

  test("graph.query keeps colons inside string literals intact", async () => {
    const ctx = await openKb(root);
    await invoke(ctx, { id: "node.add", input: { text: "Type:Draft" } });
    const q = await invoke(ctx, {
      id: "graph.query",
      input: {
        query: '[:find ?e :where [?e :node/text "Type:Draft"]]',
      },
    });
    expect(q.status).toBe("succeeded");
    if (q.status === "succeeded") {
      expect((q.output as { rows: unknown[][] }).rows.length).toBe(1);
    }
  });

  test("sys.* write-guard takes a new label and blocks other edits unless force", async () => {
    const ctx = await openKb(root);
    const renamed = await invoke(ctx, {
      id: "node.update",
      input: { id: SYSTEM_IDS.tag, text: "kind" },
    });
    expect(renamed.status).toBe("succeeded");
    expect(ctx.nodes.find((n) => n.id === SYSTEM_IDS.tag)?.text).toBe("kind");

    const retype = {
      id: SYSTEM_IDS.tag,
      setProps: [{ field: SYSTEM_IDS.typeField, value: { t: "ref", v: SYSTEM_IDS.field } }],
    };
    const blocked = await invoke(ctx, { id: "node.update", input: retype });
    expect(blocked.status).toBe("failed");
    if (blocked.status === "failed") {
      expect(blocked.code).toBe("forbidden");
      // The refusal travels as data, for a surface to word itself.
      expect(blocked.details).toMatchObject({
        rule: "setting",
        id: SYSTEM_IDS.tag,
        field: SYSTEM_IDS.typeField,
      });
    }
    const forced = await invoke(ctx, { id: "node.update", input: { ...retype, force: true } });
    expect(forced.status).toBe("succeeded");

    // Browse (node.get) still works
    const got = await invoke(ctx, {
      id: "node.get",
      input: { id: SYSTEM_IDS.command, depth: 0 },
    });
    expect(got.status).toBe("succeeded");

    // Seeded command nodes exist
    expect(ctx.nodes.some((n) => n.id === SYSTEM_IDS.cmdAddNode)).toBe(true);
  });

  test("sys.* write-guard takes a person's child, and blocks node.add mint-id and moving a seeded child", async () => {
    const ctx = await openKb(root);

    // A person's node under a sys.* parent is theirs: additive, so no force.
    const underSys = await invoke(ctx, {
      id: "node.add",
      input: { text: "mine", parent: SYSTEM_IDS.tag },
    });
    expect(underSys.status).toBe("succeeded");
    const mineId = (underSys as { output: { id: string } }).output.id;
    expect(ctx.nodes.find((n) => n.id === SYSTEM_IDS.tag)?.children).toEqual([mineId]);

    // node.add minting a sys.* id must be forbidden (guard bypass).
    const mint = await invoke(ctx, {
      id: "node.add",
      input: { text: "evil", id: "sys.evil" },
    });
    expect(mint.status).toBe("failed");
    if (mint.status === "failed") {
      expect(mint.code).toBe("forbidden");
      expect(mint.details).toMatchObject({ rule: "mint", id: "sys.evil" });
    }
    expect(ctx.nodes.some((n) => n.id === "sys.evil")).toBe(false);

    // Moving a seeded child out of the list that ships it must be forbidden, in its own name.
    const [seeded] = ctx.nodes.find((n) => n.id === SYSTEM_IDS.viewsRoot)?.children ?? [];
    if (seeded === undefined) throw new Error("sys.views ships its view types");
    const moveOut = await invoke(ctx, { id: "node.update", input: { id: seeded, parent: null } });
    expect(moveOut.status).toBe("failed");
    if (moveOut.status === "failed") {
      expect(moveOut.code).toBe("forbidden");
      expect(moveOut.details).toMatchObject({ rule: "place", id: seeded });
    }
    expect(ctx.nodes.find((n) => n.id === SYSTEM_IDS.viewsRoot)?.children[0]).toBe(seeded);

    // The documented admin escape (force) still works for mint + move.
    const forcedMint = await invoke(ctx, {
      id: "node.add",
      input: { text: "minted", id: "sys.evil", force: true },
    });
    expect(forcedMint.status).toBe("succeeded");
    expect(ctx.nodes.some((n) => n.id === "sys.evil")).toBe(true);

    const forcedMove = await invoke(ctx, {
      id: "node.update",
      input: { id: seeded, parent: SYSTEM_IDS.viewsRoot, position: 1, force: true },
    });
    expect(forcedMove.status).toBe("succeeded");
    expect(ctx.nodes.find((n) => n.id === SYSTEM_IDS.viewsRoot)?.children[1]).toBe(seeded);
  });

  test("sys.* write-guard covers field.define / tag.define id-mint aliases", async () => {
    const ctx = await openKb(root);
    const field = await invoke(ctx, {
      id: "field.define",
      input: { name: "x", id: "sys.evil" },
    });
    expect(field.status).toBe("failed");
    if (field.status === "failed") {
      expect(field.code).toBe("forbidden");
    }

    const tag = await invoke(ctx, {
      id: "tag.define",
      input: { name: "y", id: "sys.evil" },
    });
    expect(tag.status).toBe("failed");
    if (tag.status === "failed") {
      expect(tag.code).toBe("forbidden");
    }
    expect(ctx.nodes.some((n) => n.id === "sys.evil")).toBe(false);
  });

  test("tag.define mints a tag that extends others, by name or id, in order", async () => {
    const ctx = await openKb(root);
    const base = await invoke(ctx, { id: "tag.define", input: { name: "gathering", id: "t.g" } });
    const other = await invoke(ctx, { id: "tag.define", input: { name: "outing", id: "t.o" } });
    expect([base.status, other.status]).toEqual(["succeeded", "succeeded"]);
    const mine = await invoke(ctx, {
      id: "tag.define",
      input: { name: "my gathering", id: "t.mine", extends: ["gathering", "t.o"] },
    });
    expect(mine.status).toBe("succeeded");
    const made = ctx.nodes.find((n) => n.id === "t.mine");
    expect(made?.props[SYSTEM_IDS.extendsField]).toEqual([
      { t: "ref", v: "t.g" },
      { t: "ref", v: "t.o" },
    ]);
    expect(made?.props[SYSTEM_IDS.typeField]).toEqual([{ t: "ref", v: SYSTEM_IDS.tag }]);
  });

  test("graph.query with malformed EDN returns invalid_input, not internal", async () => {
    const ctx = await openKb(root);
    const q = await invoke(ctx, {
      id: "graph.query",
      input: { query: "not [valid" },
    });
    expect(q.status).toBe("failed");
    if (q.status === "failed") {
      expect(q.code).toBe("invalid_input");
      expect(q.message).toContain("datalog");
    }
    // Store stays intact and browsable after a rejected query.
    const after = await invoke(ctx, {
      id: "graph.query",
      input: { query: "[:find ?e :where [?e :node/id ?id]]" },
    });
    expect(after.status).toBe("succeeded");
  });
});
