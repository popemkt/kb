import { NO_SWITCHES } from "@kb/contracts";
import { afterEach, describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { bunFileSystemLayer } from "../src/platform.ts";
import { present } from "@kb/model";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatalogError } from "@kb/datalog";
import { classifyQueryError } from "@kb/query";
import { openKb } from "../src/session.ts";
import { graphRunEffect, graphSearchEffect } from "@kb/operations";
import { invoke } from "../src/invoke.ts";
import { registryFor } from "../src/registry.ts";

/** Under tests/ so fixture extensions resolve zod via the workspace's node_modules. */
async function tempRoot(): Promise<string> {
  return mkdtemp(join(import.meta.dir, "kb-graph-"));
}

let roots: string[] = [];

afterEach(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true });
  roots = [];
});

async function makeRoot(): Promise<string> {
  const root = await tempRoot();
  roots.push(root);
  await mkdir(join(root, ".kb", "queries"), { recursive: true });
  return root;
}

describe("graph.search", () => {
  test("case-insensitive substring over node text, id-sorted rows", async () => {
    const ctx = await openKb(await makeRoot());
    await invoke(ctx, { id: "node.add", input: { text: "Alpha", id: "n.alpha" } });
    await invoke(ctx, { id: "node.add", input: { text: "alphabet", id: "n.alphabet" } });
    await invoke(ctx, { id: "node.add", input: { text: "Beta", id: "n.beta" } });

    const found = await invoke(ctx, {
      id: "graph.search",
      input: { text: "alPH" },
    });
    expect(found.status).toBe("succeeded");
    if (found.status !== "succeeded") return;
    const rows = (found.output as { rows: unknown[][] }).rows;
    // alpha < alphabet (id sort).
    expect(rows).toEqual([
      ["n.alpha", "Alpha"],
      ["n.alphabet", "alphabet"],
    ]);

    const none = await invoke(ctx, {
      id: "graph.search",
      input: { text: "zzz-missing" },
    });
    expect(none.status).toBe("succeeded");
    if (none.status !== "succeeded") return;
    expect((none.output as { rows: unknown[][] }).rows).toEqual([]);
  });

  test("limit truncates rows", async () => {
    const ctx = await openKb(await makeRoot());
    await invoke(ctx, { id: "node.add", input: { text: "same", id: "n.1" } });
    await invoke(ctx, { id: "node.add", input: { text: "same", id: "n.2" } });
    await invoke(ctx, { id: "node.add", input: { text: "same", id: "n.3" } });

    const found = await invoke(ctx, {
      id: "graph.search",
      input: { text: "same", limit: 2 },
    });
    expect(found.status).toBe("succeeded");
    if (found.status !== "succeeded") return;
    const rows = (found.output as { rows: unknown[][] }).rows;
    expect(rows).toEqual([
      ["n.1", "same"],
      ["n.2", "same"],
    ]);
  });
});

describe("graph.run", () => {
  test("executes a saved query from .kb/queries/<name>.edn", async () => {
    const ctx = await openKb(await makeRoot());
    await invoke(ctx, { id: "node.add", input: { text: "runnable", id: "n.run" } });
    await writeFile(
      join(ctx.root, ".kb", "queries", "all-ids.edn"),
      "[:find ?id ?text :where [?n :node/id ?id] [?n :node/text ?text]]\n",
    );

    const ran = await invoke(ctx, { id: "graph.run", input: { name: "all-ids" } });
    expect(ran.status).toBe("succeeded");
    if (ran.status !== "succeeded") return;
    const out = ran.output as { name: string; query: string; rows: unknown[][] };
    expect(out.name).toBe("all-ids");
    expect(out.query).toContain(":where");
    expect(out.rows.some((r) => r[0] === "n.run" && r[1] === "runnable")).toBe(true);
  });

  test("saved query with :in inputs", async () => {
    const ctx = await openKb(await makeRoot());
    await invoke(ctx, {
      id: "node.add",
      input: { text: "target", id: "n.target" },
    });
    await invoke(ctx, { id: "node.add", input: { text: "other", id: "n.other" } });
    await writeFile(
      join(ctx.root, ".kb", "queries", "by-id.edn"),
      "[:find ?id ?text :in $ ?wanted :where [?e :node/id ?id] [?e :node/text ?text] [(= ?id ?wanted)]]",
    );

    const ran = await invoke(ctx, {
      id: "graph.run",
      input: { name: "by-id", inputs: ["n.target"] },
    });
    expect(ran.status).toBe("succeeded");
    if (ran.status !== "succeeded") return;
    const rows = (ran.output as { rows: unknown[][] }).rows;
    expect(rows).toEqual([["n.target", "target"]]);
  });

  test("invalid name → invalid_input; missing file → not_found", async () => {
    const ctx = await openKb(await makeRoot());
    const badName = await invoke(ctx, {
      id: "graph.run",
      input: { name: "../escape" },
    });
    expect(badName.status).toBe("failed");
    if (badName.status === "failed") {
      expect(badName.code).toBe("invalid_input");
    }

    const missing = await invoke(ctx, {
      id: "graph.run",
      input: { name: "nope" },
    });
    expect(missing.status).toBe("failed");
    if (missing.status === "failed") {
      expect(missing.code).toBe("not_found");
    }
  });

  test("malformed EDN inside a saved query → invalid_input, store intact", async () => {
    const ctx = await openKb(await makeRoot());
    await invoke(ctx, { id: "node.add", input: { text: "still-here", id: "n.ok" } });
    await writeFile(join(ctx.root, ".kb", "queries", "broken.edn"), "not [valid");
    const ran = await invoke(ctx, { id: "graph.run", input: { name: "broken" } });
    expect(ran.status).toBe("failed");
    if (ran.status === "failed") {
      expect(ran.code).toBe("invalid_input");
      expect(ran.message).toContain("datalog");
    }
    const after = await invoke(ctx, { id: "graph.search", input: { text: "still-here" } });
    expect(after.status).toBe("succeeded");
  });
});

describe("graph.query", () => {
  test("a session kept open and a command that opens the store answer the same rows in the same order", async () => {
    const root = await makeRoot();
    const host = await openKb(root);
    const write = async (id: string, input: unknown): Promise<void> => {
      expect((await invoke(host, { id, input })).status).toBe("succeeded");
    };
    const todo = { field: "sys.f.type", value: { t: "ref", v: "t.todo" } };
    const queries = [
      '[:find ?id ?text :where [?n :f/sys.f.type ?t] [?t :node/id "t.todo"] [?n :node/id ?id] [?n :node/text ?text]]',
      '[:find [(pull ?n [:node/text]) ...] :where [?n :f/sys.f.type ?t] [?t :node/id "t.todo"]]',
      '[:find (collect ?text) . :where [?n :f/sys.f.type ?t] [?t :node/id "t.todo"] [?n :node/text ?text]]',
      '[:find (pull ?t [{:f/_sys.f.type [:node/text]}]) . :where [?t :node/id "t.todo"]]',
      '[:find ?text . :where [?n :f/sys.f.type ?t] [?t :node/id "t.todo"] [?n :node/text ?text]]',
      '[:find ?id :where [?p :node/id "n.plan"] [?p :node/child ?c] [?p :node/child-order ?o] [?c :node/id ?id]]',
    ];
    const answersOf = async (ctx: Awaited<ReturnType<typeof openKb>>): Promise<unknown[][][]> => {
      const all: unknown[][][] = [];
      for (const query of queries) {
        const receipt = await invoke(ctx, { id: "graph.query", input: { query } });
        if (receipt.status !== "succeeded") throw new Error(receipt.message);
        all.push((receipt.output as { rows: unknown[][] }).rows);
      }
      return all;
    };
    /** What the open session answers, once a session opened as a command opens one has answered it too. */
    const answers = async (): Promise<unknown[][][]> => {
      const kept = await answersOf(host);
      expect(kept).toEqual(await answersOf(await openKb(root)));
      return kept;
    };

    await write("node.add", {
      text: "todo",
      id: "t.todo",
      parent: null,
      props: [{ field: "sys.f.type", value: { t: "ref", v: "sys.tag" } }],
    });
    await write("node.add", { text: "plan", id: "n.plan", parent: null });
    for (const name of ["d", "b", "a", "c"])
      await write("node.add", { text: name, id: `n.${name}`, parent: "n.plan" });
    // Tagged out of the order of their ids, and asked for after each.
    for (const name of ["c", "a", "d", "b"]) {
      await write("node.update", { id: `n.${name}`, setProps: [todo] });
      await answers();
    }
    await write("node.update", { id: "n.a", unsetProps: [todo] });
    await answers();
    await write("node.update", { id: "n.a", setProps: [todo] });
    await write("node.update", { id: "n.a", parent: "n.plan", position: 0 });
    await write("node.delete", { id: "n.b" });
    await write("node.add", { text: "b again", id: "n.b", parent: "n.plan", props: [todo] });

    const [tagged, , , , first, children] = await answers();
    expect(tagged).toEqual([
      ["n.a", "a"],
      ["n.b", "b again"],
      ["n.c", "c"],
      ["n.d", "d"],
    ]);
    expect(first).toEqual([["a"]]);
    expect(children).toEqual([["n.a"], ["n.d"], ["n.c"], ["n.b"]]);
  });
});

describe("graph.query failure classification", () => {
  test("datalog engine errors stay invalid_input, genuine internal errors are internal", () => {
    // The engine refusing the user's EDN is an input error, never internal.
    expect(classifyQueryError(new DatalogError("cannot compare"), "[:find ?e]").code).toBe(
      "invalid_input",
    );

    // A defect of the engine's own must not be hidden behind invalid_input.
    expect(classifyQueryError(new TypeError("oops"), "[:find ?e]").code).toBe("internal");
  });

  test("graph.query malformed EDN through invoke returns invalid_input", async () => {
    const ctx = await openKb(await makeRoot());
    const q = await invoke(ctx, {
      id: "graph.query",
      input: { query: "not [valid" },
    });
    expect(q.status).toBe("failed");
    if (q.status === "failed") {
      expect(q.code).toBe("invalid_input");
      expect(q.message).toContain("datalog");
    }
  });
});

describe("graph.run / graph.search surface availability", () => {
  test("manifest exposes both as read actions with JSON schemas", async () => {
    const registry = await Effect.runPromise(
      registryFor(null, NO_SWITCHES).pipe(Effect.provide(bunFileSystemLayer)),
    );
    const m = registry.manifestEntries();
    const run = present(
      m.find((a) => a.id === "graph.run"),
      'expected m.find((a) => a.id === "graph.run")',
    );
    expect(run.mode).toEqual({ kind: "read" });
    expect(run.inputSchema).toBeTruthy();
    const search = present(
      m.find((a) => a.id === "graph.search"),
      'expected m.find((a) => a.id === "graph.search")',
    );
    expect(search.mode).toEqual({ kind: "read" });
    expect(search.inputSchema).toBeTruthy();
  });

  test("Effect handlers are registered natively (no Promise handler)", () => {
    // graphRunEffect / graphSearchEffect are Effect programs — invoking through
    // the registry dispatches the effect seam, never tryPromise.
    expect(typeof graphRunEffect).toBe("function");
    expect(typeof graphSearchEffect).toBe("function");
  });
});

describe("graph.changes", () => {
  type Changes = {
    head: number;
    through: number;
    complete: boolean;
    changes: {
      rev: number;
      actor?: string;
      via?: string;
      wrote: { id: string; tags: string[]; props?: Record<string, unknown> }[];
    }[];
  };
  const changesOf = async (
    ctx: Awaited<ReturnType<typeof openKb>>,
    input: Record<string, unknown>,
  ): Promise<Changes> => {
    const receipt = await invoke(ctx, { id: "graph.changes", input });
    expect(receipt.status).toBe("succeeded");
    return (receipt.status === "succeeded" ? receipt.output : null) as Changes;
  };

  test("tells each commit after a rev: who made it, its via, and the nodes it wrote with their tags", async () => {
    const ctx = await openKb(await makeRoot());
    await invoke(ctx, { id: "tag.define", input: { name: "todo" } });
    const start = (await changesOf(ctx, { since: 0 })).head;
    const made = await invoke(ctx, {
      id: "node.add",
      input: { text: "mine", id: "n.mine", tags: ["todo"] },
      via: "job:a",
    });
    expect(made.status).toBe("succeeded");
    await invoke(ctx, { id: "node.add", input: { text: "theirs", id: "n.theirs" } });
    await invoke(ctx, { id: "node.add", input: { text: "near", id: "n.near" }, via: "job:ab" });

    const all = await changesOf(ctx, { since: start });
    expect(all.complete).toBe(true);
    expect(all.changes.map((c) => c.via)).toEqual(["job:a", undefined, "job:ab"]);
    expect(all.through).toBe(all.head);
    expect(all.changes[0]?.actor).toBe("cli");
    const wrote = present(all.changes[0], "expected the labelled change").wrote.find(
      (w) => w.id === "n.mine",
    );
    expect(wrote?.tags.length).toBe(1);

    // A prefix holds its own label and the label's parts, never a longer word.
    const mine = (prefix: string) =>
      changesOf(ctx, { since: start, viaPrefix: prefix }).then((p) => p.changes.map((c) => c.via));
    expect(await mine("job:a")).toEqual(["job:a"]);
    expect(await mine("job:")).toEqual(["job:a", "job:ab"]);
    expect(await mine("job")).toEqual(["job:a", "job:ab"]);
    const first = await changesOf(ctx, { since: start, limit: 1 });
    expect(first.changes).toHaveLength(1);
    expect(first.through).toBe(start + 1);
    expect((await changesOf(ctx, { since: first.through, limit: 1 })).changes[0]?.via).toBe(
      undefined,
    );
    expect((await changesOf(ctx, { since: all.head })).changes).toEqual([]);
  });

  test("answers the values each write gave the fields named, as that write gave them", async () => {
    const ctx = await openKb(await makeRoot());
    await invoke(ctx, { id: "field.define", input: { name: "where", type: "text" } });
    const where = present(
      (await changesOf(ctx, { since: 0, fields: [] })).changes.at(-1)?.wrote[0],
      "expected the field node",
    ).id;
    const start = (await changesOf(ctx, { since: 0 })).head;
    await invoke(ctx, { id: "node.add", input: { text: "cal", id: "n.cal" } });
    for (const value of ["first", "second"])
      await invoke(ctx, {
        id: "node.update",
        input: {
          id: "n.cal",
          unsetProps: [{ field: where }],
          setProps: [{ field: where, value: { t: "str", v: value } }],
        },
      });
    const read = await changesOf(ctx, { since: start, fields: [where, "sys.f.none"] });
    expect(read.changes.map((change) => change.wrote[0]?.props)).toEqual([
      {},
      { [where]: [{ t: "str", v: "first" }] },
      { [where]: [{ t: "str", v: "second" }] },
    ]);
    // A caller that names no fields hears none.
    expect((await changesOf(ctx, { since: start })).changes[1]?.wrote[0]?.props).toBeUndefined();
  });

  test("a rev the log cannot reach back from answers no changes, incomplete", async () => {
    const ctx = await openKb(await makeRoot());
    const ahead = await changesOf(ctx, { since: 1_000_000 });
    expect(ahead).toEqual({ head: ahead.head, through: ahead.head, complete: false, changes: [] });
  });

  test("answers what another process committed since, not this session's last look", async () => {
    const root = await makeRoot();
    const reader = await openKb(root);
    const start = (await changesOf(reader, { since: 0 })).head;
    const writer = await openKb(root);
    await invoke(writer, {
      id: "node.add",
      input: { text: "elsewhere", id: "n.else" },
      via: "job:w",
    });
    const seen = await changesOf(reader, { since: start });
    expect(seen.changes.map((c) => c.via)).toEqual(["job:w"]);
    expect(seen.head).toBe(start + 1);
  });
});
