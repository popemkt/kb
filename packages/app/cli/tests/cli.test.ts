import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { mkdtemp, rm, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  mapActionInvoke,
  mapAdd,
  mapBacklinks,
  mapChildren,
  mapFieldDefine,
  mapFieldList,
  mapGet,
  mapMv,
  mapQuery,
  mapRm,
  mapRun,
  mapSearch,
  mapSet,
  mapTagDefine,
  mapTagList,
  mapUnset,
  declaredTypes,
  parseFieldValue,
  parsePropArg,
  UsageError,
} from "../src/map.ts";
import { StoreState, SYSTEM_IDS, fieldTypeValue, type FieldType, type KbNode } from "@kb/model";
import { main } from "../src/cli.ts";
import { bundledSeed } from "@kb/bundled";
import { KB_SOURCE_BIN, writeTrustedExample } from "@kb/test-kit";

describe("arg → invocation mapping", () => {
  test("mapAdd builds node.add input", () => {
    const plan = mapAdd({
      text: "Ship it",
      parent: "01PARENT",
      position: 2,
      tags: ["todo"],
      props: [
        { field: "status", value: { t: "str", v: "doing" } },
        { field: "priority", value: { t: "num", v: 1 } },
      ],
    });
    expect(plan.id).toBe("node.add");
    expect(plan.input).toEqual({
      text: "Ship it",
      parent: "01PARENT",
      position: 2,
      tags: ["todo"],
      props: [
        { field: "status", value: { t: "str", v: "doing" } },
        { field: "priority", value: { t: "num", v: 1 } },
      ],
    });
  });

  test("mapAdd sends null for the top level and leaves an omitted parent out", () => {
    expect(mapAdd({ text: "top", parent: null }).input).toEqual({ text: "top", parent: null });
    expect(mapAdd({ text: "captured" }).input).toEqual({ text: "captured" });
  });

  test("mapAdd passes --matching through as node.add's matching query", () => {
    expect(mapAdd({ text: "x", matching: "q1" }).input).toEqual({ text: "x", matching: "q1" });
  });

  test("mapSet / mapUnset / mapRm / mapMv", () => {
    expect(mapSet({ id: "n1", field: "status", value: { t: "str", v: "done" } }).input).toEqual({
      id: "n1",
      setProps: [{ field: "status", value: { t: "str", v: "done" } }],
    });
    expect(mapUnset({ id: "n1", field: "status" }).input).toEqual({
      id: "n1",
      unsetProps: [{ field: "status" }],
    });
    expect(mapRm({ id: "n1" })).toEqual({ id: "node.delete", input: { id: "n1" } });
    expect(mapMv({ id: "n1", parent: "p1", position: 0 }).input).toEqual({
      id: "n1",
      parent: "p1",
      position: 0,
    });
    expect(mapMv({ id: "n1", parent: null }).input).toEqual({
      id: "n1",
      parent: null,
    });
    expect(mapMv({ id: "n1", parent: "sys.field", force: true }).input).toEqual({
      id: "n1",
      parent: "sys.field",
      force: true,
    });
  });

  test("mapGet depth defaults to 1", () => {
    expect(mapGet({ id: "n1" }).input).toEqual({ id: "n1", depth: 1 });
    expect(mapGet({ id: "n1", depth: 3 }).input).toEqual({
      id: "n1",
      depth: 3,
    });
  });

  test("field/tag define + list map to registry actions", () => {
    expect(mapFieldDefine({ name: "status" })).toEqual({
      id: "field.define",
      input: { name: "status" },
    });
    expect(mapTagDefine({ name: "todo", fields: ["status"] }).input).toEqual({
      name: "todo",
      fields: ["status"],
    });
    expect(mapFieldList().id).toBe("graph.query");
    expect(mapTagList().id).toBe("graph.query");
  });

  test("query / run / search / backlinks / children", () => {
    expect(mapQuery({ query: "[:find ?e :where [?e]]" }).input).toEqual({
      query: "[:find ?e :where [?e]]",
    });
    expect(mapRun("all-text")).toEqual({
      id: "graph.run",
      input: { name: "all-text" },
    });
    // Names that can never resolve stay a usage error at the CLI edge; the
    // action owns .kb/queries resolution + read + execution.
    expect(() => mapRun("../escape")).toThrow();
    expect(mapSearch("todo")).toEqual({
      id: "graph.search",
      input: { text: "todo" },
    });
    expect(mapSearch("todo", { trashed: true }).input).toEqual({ text: "todo", trashed: true });
    expect(mapBacklinks("sys.tag").id).toBe("graph.query");
    expect((mapBacklinks("sys.tag").input as { query: string }).query).toContain('"sys.tag"');
    expect(mapChildren("n1").input).toEqual({ id: "n1", depth: 1 });
  });

  test("mapActionInvoke requires id, and drops an actor the call states rather than refusing it", () => {
    expect(mapActionInvoke({ id: "node.get", input: { id: "x" } })).toEqual({
      id: "node.get",
      input: { id: "x" },
    });
    expect(mapActionInvoke({ id: "graph.query" }).input).toEqual({});
    expect(() => mapActionInvoke({})).toThrow();
    expect(mapActionInvoke({ id: "node.get", actor: "human" })).toEqual({
      id: "node.get",
      input: {},
    });
  });

  /** A writer whose today is Saturday 2026-11-21. */
  const writer = { today: { year: 2026, month: 11, day: 21 } };

  test("parseFieldValue reads an argument as the declared type, never by its shape", () => {
    expect(parseFieldValue("42", "text", "f", writer)).toEqual({ t: "str", v: "42" });
    expect(parseFieldValue("true", "text", "f", writer)).toEqual({ t: "str", v: "true" });
    expect(parseFieldValue("42", "number", "f", writer)).toEqual({ t: "num", v: 42 });
    expect(parseFieldValue("-3.5", "number", "f", writer)).toEqual({ t: "num", v: -3.5 });
    expect(parseFieldValue("true", "checkbox", "f", writer)).toEqual({ t: "bool", v: true });
    expect(parseFieldValue("false", "checkbox", "f", writer)).toEqual({ t: "bool", v: false });
    expect(parseFieldValue("42", "ref", "f", writer)).toEqual({ t: "ref", v: "42" });
    expect(parseFieldValue("https://x.dev", "url", "f", writer)).toEqual({
      t: "str",
      v: "https://x.dev",
    });
    // A bare host is written as the link it names; a non-link is refused.
    expect(parseFieldValue("x.dev/a", "url", "f", writer)).toEqual({
      t: "str",
      v: "https://x.dev/a",
    });
    expect(parseFieldValue("2026-09-24", "date", "f", writer)).toEqual({
      t: "str",
      v: "2026-09-24",
    });
    // A relative date reads against the writer's today, as the date editor's does.
    expect(parseFieldValue("tomorrow", "date", "f", writer)).toEqual({ t: "str", v: "2026-11-22" });
    expect(parseFieldValue("next fri", "date", "f", writer)).toEqual({
      t: "str",
      v: "2026-11-27",
    });
    for (const [raw, type] of [
      ["abc", "number"],
      ["", "number"],
      ["Infinity", "number"],
      ["yes", "checkbox"],
      ["1", "checkbox"],
      ["javascript:alert(1)", "url"],
      ["not a link", "url"],
    ] as const satisfies readonly (readonly [string, FieldType])[]) {
      expect(() => parseFieldValue(raw, type, "f", writer)).toThrow(UsageError);
    }
  });

  test("declaredTypes resolves a field by name or id; a missing one is text", () => {
    const estimate: KbNode = {
      id: "f.estimate",
      text: "estimate",
      props: {
        [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }],
        [SYSTEM_IDS.fieldTypeField]: [fieldTypeValue("number")],
      },
      children: [],
      createdAt: "",
      updatedAt: "",
    };
    const typeOf = declaredTypes(StoreState.of([...bundledSeed(), estimate]));
    expect(typeOf("estimate")).toBe("number");
    expect(typeOf("f.estimate")).toBe("number");
    expect(typeOf("type")).toBe("ref");
    expect(typeOf("sys.f.pinned")).toBe("checkbox");
    expect(typeOf("not-yet-minted")).toBe("text");
    expect(parsePropArg("estimate=3", typeOf, writer)).toEqual({
      field: "estimate",
      value: { t: "num", v: 3 },
    });
    expect(() => parsePropArg("estimate", typeOf, writer)).toThrow(UsageError);
  });
});

/** What asks for the ids of the nodes directly under `id`. */
const childrenQuery = (id: string) =>
  `[:find ?id :where [?p :node/id "${id}"] [?p :node/child ?n] [?n :node/id ?id]]`;

describe("cli e2e (tmpdir)", () => {
  let root: string;
  let prevExit: string | number | null | undefined;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "kb-cli-"));
    prevExit = process.exitCode;
    process.exitCode = 0;
  });

  afterEach(async () => {
    process.exitCode = prevExit;
    await rm(root, { recursive: true, force: true });
  });

  /** What a person sees of `kb <args>`: its words, not its JSON. */
  async function said(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const outWrite = process.stdout.write.bind(process.stdout);
    const errWrite = process.stderr.write.bind(process.stderr);
    process.stdout.write = (chunk: string | Uint8Array) => {
      stdout.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString());
      return true;
    };
    process.stderr.write = (chunk: string | Uint8Array) => {
      stderr.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString());
      return true;
    };
    try {
      process.exitCode = 0;
      const code = await main(["bun", "kb", "--root", root, ...args]);
      return {
        code,
        stdout: stdout.join(""),
        stderr: stderr.join(""),
      };
    } finally {
      process.stdout.write = outWrite;
      process.stderr.write = errWrite;
    }
  }

  const kb = (args: string[]) => said(["--json", ...args]);

  test("init seeds example content, and --bare does not", async () => {
    const withExamples = await kb(["init", "--json"]);
    expect(withExamples.code).toBe(0);
    const seeded = JSON.parse(withExamples.stdout);
    expect(seeded.output.exampleNodes).toBeGreaterThan(0);

    const nodes = await readFile(join(root, ".kb", "nodes.jsonl"), "utf8");
    expect(nodes).toContain("ex.tag.task");
    expect(nodes).toContain("ex.onto.work");

    // Re-running init must not duplicate them, and must not resurrect any the
    // owner deleted: the store is no longer pristine.
    const again = await kb(["init", "--json"]);
    expect(again.code).toBe(0);
    expect(JSON.parse(again.stdout).output.exampleNodes).toBe(0);
  });

  test("init --bare leaves a store with nothing but its system seed", async () => {
    const bare = await kb(["init", "--bare", "--json"]);
    expect(bare.code).toBe(0);
    expect(JSON.parse(bare.stdout).output.exampleNodes).toBe(0);
    const nodes = await readFile(join(root, ".kb", "nodes.jsonl"), "utf8");
    expect(nodes).toContain("sys.field");
    expect(nodes).not.toContain("ex.");
  });

  test("rm deletes a node with what is under it, and says so when there is none to delete", async () => {
    expect((await kb(["init", "--bare"])).code).toBe(0);
    for (const id of ["n.a", "n.b"]) {
      await kb(["add", id, "--id", id, "--top"]);
      await kb(["add", "under", "--id", `${id}.under`, "--parent", id]);
    }
    expect(await said(["rm", "n.a"])).toMatchObject({
      code: 0,
      stdout: "deleted for good: n.a (2 nodes) · Trash is off in this store\n",
    });
    expect(await said(["rm", "n.a"])).toMatchObject({
      code: 0,
      stdout: "nothing to delete: there is no node n.a\n",
    });
    expect((await kb(["get", "n.a.under"])).code).toBe(1);
    const outcome = async () => JSON.parse((await kb(["rm", "n.b"])).stdout).output;
    expect(await outcome()).toEqual({ id: "n.b", outcome: "deleted" });
    expect(await outcome()).toEqual({ id: "n.b", outcome: "absent" });
  });

  /** A store with a plan, a draft in it and what refers to the draft, each node named by its id. */
  async function withADraft(): Promise<void> {
    expect((await kb(["init", "--bare"])).code).toBe(0);
    for (const [text, ...args] of [
      ["Projects", "--id", "n.projects", "--top"],
      ["Plan for spring", "--id", "n.plan", "--parent", "n.projects"],
      ["Old draft", "--id", "n.draft", "--parent", "n.plan"],
      ["Costs", "--id", "n.costs", "--parent", "n.draft"],
      ["Reading list", "--id", "n.list", "--top"],
      ["See [[n.draft]]", "--id", "n.see", "--top"],
      ["And [[n.costs|the costs]]", "--id", "n.and", "--top"],
    ])
      expect((await kb(["add", text ?? "", ...args])).code).toBe(0);
  }
  /** What `kb <args>` prints, a line each. */
  const lines = async (...args: string[]) => (await said(args)).stdout.trimEnd().split("\n");

  test("trash lists what is there: its size, its day, where it was and who refers to it", async () => {
    await withADraft();
    const off = "Trash is off in this store: a delete is final.";
    const how = "Turn it on: kb set sys.extension.core sys.f.trash.enabled true";
    expect(await said(["trash"])).toEqual({ code: 0, stdout: `${off}\n${how}\n`, stderr: "" });
    for (const id of ["n.draft", "n.list", "n.plan"])
      expect((await said(["mv", id, "sys.trash"])).stdout).toBe(`updated ${id}\n`);
    const { items } = JSON.parse((await kb(["trash"])).stdout).output;
    const [{ at }] = items;
    expect(at).toMatch(/^\d{4}-\d\d-\d\d$/);
    expect(items).toEqual([
      {
        id: "n.draft",
        text: "Old draft",
        nodes: 2,
        at,
        from: { id: "n.plan", text: "Plan for spring" },
        referrers: {
          count: 2,
          first: [
            { id: "n.and", text: "And the costs" },
            { id: "n.see", text: "See Old draft" },
          ],
        },
        refused: null,
      },
      {
        id: "n.list",
        text: "Reading list",
        nodes: 1,
        at,
        from: null,
        referrers: { count: 0, first: [] },
        refused: null,
      },
      {
        id: "n.plan",
        text: "Plan for spring",
        nodes: 1,
        at,
        from: { id: "n.projects", text: "Projects" },
        referrers: { count: 0, first: [] },
        refused: null,
      },
    ]);
    expect(await lines("trash")).toEqual([
      `${off} 3 in Trash.`,
      how,
      `n.draft  Old draft        2 nodes  ${at}  from Plan for spring  referred to by 2 nodes: And the costs, See Old draft`,
      `n.list   Reading list     1 node   ${at}  from the top level`,
      `n.plan   Plan for spring  1 node   ${at}  from Projects`,
    ]);

    // A long text is quoted, as in any line, and only the first three who refer to an item are named.
    const long = "A note about the garden that goes on for many words";
    for (const id of ["n.1", "n.2"]) await kb(["add", `[[n.draft]] ${long}`, "--id", id, "--top"]);
    expect((await lines("trash"))[2]).toEndWith(
      "referred to by 4 nodes: Old draft A note about the garden that g…, " +
        "Old draft A note about the garden that g…, And the costs, …",
    );
    for (const id of ["n.1", "n.2"]) expect((await kb(["rm", id])).code).toBe(0);

    // What a hand edit left there says no day, and what it was under can be gone for good:
    // this store's Trash is off, and what is in it stays there.
    expect((await said(["rm", "n.plan"])).stdout).toBe(
      "already in Trash: Plan for spring · kb restore n.plan or kb rm --purge n.plan\n",
    );
    expect((await kb(["mv", "n.plan", "--root-parent"])).code).toBe(0);
    expect((await said(["rm", "n.plan"])).stdout).toBe(
      "deleted for good: Plan for spring (1 node) · Trash is off in this store\n",
    );
    expect((await kb(["unset", "n.list", "sys.f.trash.at"])).code).toBe(0);
    expect(await lines("trash")).toEqual([
      `${off} 2 in Trash.`,
      how,
      `n.draft  Old draft     2 nodes  ${at}  where it was is deleted  referred to by 2 nodes: And the costs, See Old draft`,
      "n.list   Reading list  1 node   no date",
    ]);
  });

  test("children names a node and what is directly under it", async () => {
    await withADraft();
    expect(await lines("children", "n.plan")).toEqual([
      "Plan for spring  [n.plan]",
      "  - Old draft  [n.draft]",
    ]);
    expect(await lines("children", "n.list")).toEqual([
      "Reading list  [n.list]",
      "  (no children)",
    ]);
  });

  test("get, children and add say of a node in Trash that it is there, since when and from where", async () => {
    await withADraft();
    for (const id of ["n.draft", "n.list"])
      expect((await kb(["mv", id, "sys.trash"])).code).toBe(0);
    const output = async (...args: string[]) => JSON.parse((await kb(args)).stdout).output;
    const [{ at }] = (await output("trash")).items;
    const draft = `in Trash since ${at}, from Plan for spring`;
    const under = `under Old draft, which is ${draft}`;
    const inTrash = { root: "n.draft", at, from: "n.plan" };
    expect(await lines("get", "n.draft")).toEqual([
      expect.stringMatching(/^- Old draft {2}\[n\.draft\] /),
      "  - Costs  [n.costs]",
      draft,
    ]);
    expect(await lines("get", "n.costs")).toEqual(["- Costs  [n.costs]", under]);
    expect(await lines("children", "n.draft")).toEqual([
      "Old draft  [n.draft]",
      "  - Costs  [n.costs]",
      draft,
    ]);
    expect((await output("get", "n.draft")).inTrash).toEqual(inTrash);
    expect((await output("get", "n.costs")).inTrash).toEqual(inTrash);

    expect(await lines("add", "Sums", "--id", "n.sums", "--parent", "n.costs")).toEqual([
      "added n.sums  Sums",
      under,
    ]);
    const outline = join(root, "outline.md");
    await writeFile(outline, "- Beds\n  - Seeds\n");
    const args = ["--outline", outline, "--parent", "n.draft"];
    expect(await lines("add", ...args)).toEqual([
      "added 2 nodes",
      expect.stringMatching(/^ {2}line 1 {2}/),
      expect.stringMatching(/^ {2}line 2 {2}/),
      under,
    ]);
    expect((await output("add", ...args)).inTrash).toEqual(inTrash);
    expect((await output("add", "More", "--parent", "n.draft")).inTrash).toEqual(inTrash);

    // What nothing says is not guessed at: a place that is gone for good, and a day nobody wrote.
    expect((await lines("get", "n.list")).at(-1)).toBe(`in Trash since ${at}, from the top level`);
    expect((await kb(["unset", "n.list", "sys.f.trash.at"])).code).toBe(0);
    expect((await lines("get", "n.list")).at(-1)).toBe("in Trash, no date");
    // A live node, and what is added under one, say nothing of Trash.
    expect(await lines("get", "n.plan")).toEqual(["- Plan for spring  [n.plan]"]);
    expect(await output("get", "n.plan")).not.toHaveProperty("inTrash");
    expect(await lines("add", "Next", "--id", "n.next", "--parent", "n.plan")).toEqual([
      "added n.next  Next",
    ]);
    expect((await kb(["rm", "n.plan"])).code).toBe(0);
    expect((await lines("get", "n.draft")).at(-1)).toBe(
      `in Trash since ${at}, where it was is deleted`,
    );
  });

  test("search finds what is in Trash where it is asked to, and says how each is there", async () => {
    await withADraft();
    await kb(["add", "Draft of a letter", "--id", "n.letter", "--top"]);
    await kb(["add", "Draft costs", "--id", "n.sums", "--parent", "n.draft"]);
    expect((await kb(["mv", "n.draft", "sys.trash"])).code).toBe(0);
    const [{ at }] = JSON.parse((await kb(["trash"])).stdout).output.items;
    const live = ["n.letter  Draft of a letter", "n.see     See [[n.draft]]"];
    expect(await lines("search", "draft")).toEqual(live);
    const there = `in Trash since ${at}, from Plan for spring`;
    const found = await said(["search", "draft", "--trashed"]);
    expect(found).toMatchObject({ code: 0, stderr: "" });
    expect(found.stdout.split("\n").map((line) => line.trimEnd())).toEqual([
      `n.draft   Old draft          ${there}`,
      ...live,
      `n.sums    Draft costs        under Old draft, which is ${there}`,
      "",
    ]);
    const output = async (...args: string[]) =>
      JSON.parse((await kb(["search", "draft", ...args])).stdout).output;
    const rows = [
      ["n.letter", "Draft of a letter"],
      ["n.see", "See [[n.draft]]"],
    ];
    expect(await output()).toEqual({ rows });
    expect(await output("--trashed")).toEqual({
      rows: [["n.draft", "Old draft"], ...rows, ["n.sums", "Draft costs"]],
      trashed: ["n.draft", "n.sums"],
    });
  });

  test("ontology list queries only live ontology nodes", async () => {
    expect((await kb(["init"])).code).toBe(0);
    expect((await kb(["mv", "ex.onto.work", "sys.trash"])).code).toBe(0);
    expect(JSON.parse((await kb(["ontology", "list"])).stdout)).toEqual({
      status: "succeeded",
      id: "graph.query",
      output: { rows: [["ex.onto.active", "Active work"]] },
    });
  });

  test("query says beside its rows, and not among them, which are in Trash", async () => {
    await withADraft();
    const answered = { code: 0, stdout: "n.costs\n", stderr: "" };
    const draft = childrenQuery("n.draft");
    expect(await said(["query", draft])).toEqual(answered);
    expect((await kb(["mv", "n.draft", "sys.trash"])).code).toBe(0);
    expect(await said(["query", draft])).toEqual({
      ...answered,
      stderr: "1 of these is in Trash\n",
    });
    const all =
      '[:find ?id :where [?n :node/id ?id] [(clojure.string/starts-with? ?id "n.")] (not [_ :node/child ?n])]';
    expect((await kb(["mv", "n.list", "sys.trash"])).code).toBe(0);
    const inTrash = childrenQuery("sys.trash");
    expect((await said(["query", inTrash])).stderr).toBe("2 of these are in Trash\n");
    // A script that reads JSON is told by the data, and by nothing beside it.
    const json = await kb(["query", inTrash]);
    expect(json.stderr).toBe("");
    const { rows, trashed } = JSON.parse(json.stdout).output;
    expect(trashed).toEqual(rows.flat());
    expect(trashed.toSorted()).toEqual(["n.draft", "n.list"]);
    const live = await kb(["query", all]);
    expect(JSON.parse(live.stdout).output).not.toHaveProperty("trashed");
    expect((await said(["query", all])).stderr).toBe("");
  });

  test("trash and restore say how a node gets there, and where to see it", async () => {
    const help = async (command: string) =>
      (await said([command, "--help"])).stdout.replaceAll(/\s+/g, " ");
    expect(await help("trash")).toContain(
      "kb rm puts a node there where Trash is on, and kb mv <id> sys.trash always",
    );
    expect(await help("restore")).toContain("kb trash lists it");
  });

  test("restore says where a node went, and why not where it was", async () => {
    await withADraft();
    // With days off, a node that has no place of its own goes to the top level.
    const off = { id: "extension.switch", input: { name: "days", on: false } };
    expect((await kb(["action-invoke", JSON.stringify(off)])).code).toBe(0);
    const gone = async (id: string) => expect((await kb(["mv", id, "sys.trash"])).code).toBe(0);
    await gone("n.draft");
    expect(await lines("restore", "n.draft")).toEqual([
      "restored Old draft, under Plan for spring",
    ]);
    await gone("n.list");
    expect(await lines("restore", "n.list")).toEqual(["restored Reading list, at the top level"]);

    await gone("n.draft");
    expect(await said(["restore", "n.costs"])).toMatchObject({
      code: 1,
      stdout:
        "error [invalid_move] Costs is in Trash under Old draft. Restore that one (kb restore n.draft) or say where: kb restore n.costs --to <id>\n" +
        '{\n  "id": "n.costs",\n  "root": "n.draft"\n}\n',
    });
    expect(await lines("restore", "n.costs", "--to", "n.list")).toEqual([
      "restored Costs, under Reading list",
    ]);
    await gone("n.plan");
    expect(await said(["restore", "n.draft"])).toMatchObject({
      code: 1,
      stdout:
        "error [invalid_move] Old draft was under Plan for spring, which is in Trash. Restore that one (kb restore n.plan) or say where: kb restore n.draft --to <id>\n" +
        '{\n  "id": "n.draft",\n  "root": "n.plan"\n}\n',
    });
    // A program reads the refusal as the action made it.
    expect(JSON.parse((await kb(["restore", "n.draft"])).stdout)).toMatchObject({
      code: "invalid_move",
      message: "Old draft was under Plan for spring, which is in Trash",
      details: { id: "n.draft", root: "n.plan" },
    });
    expect(await lines("restore", "n.draft", "--top")).toEqual([
      "restored Old draft, at the top level",
    ]);
    expect((await said(["restore", "n.draft"])).stdout).toStartWith(
      "error [invalid_move] Old draft is not in Trash\n",
    );
    expect(await said(["restore", "n.plan", "--top", "--to", "n.list"])).toEqual({
      code: 2,
      stdout: "",
      stderr: "kb restore: --to and --top name two places\n",
    });

    expect((await kb(["rm", "n.projects"])).code).toBe(0);
    expect(await lines("restore", "n.plan")).toEqual([
      "restored Plan for spring, at the top level: where it was is deleted",
    ]);
    await gone("n.plan");
    expect((await kb(["unset", "n.plan", "sys.f.trash.at"])).code).toBe(0);
    expect(await lines("restore", "n.plan")).toEqual([
      "restored Plan for spring, at the top level: nothing says where it was",
    ]);

    // What it was under is under it now, and comes out with it.
    expect((await kb(["mv", "n.list", "n.plan"])).code).toBe(0);
    await gone("n.list");
    expect((await kb(["mv", "n.plan", "n.list"])).code).toBe(0);
    expect(await lines("restore", "n.list")).toEqual([
      "restored Reading list, at the top level: where it was is under it now",
    ]);
  });

  test("a note with no place brings today out of Trash, and add and restore say so", async () => {
    await withADraft();
    const note = JSON.parse((await kb(["add", "A note"])).stdout).output.id;
    const [above = []] = JSON.parse(
      (
        await kb([
          "query",
          `[:find ?day ?name ?week ?above :where [?n :node/id "${note}"]
            [?d :node/child ?n] [?d :node/id ?day] [?d :node/text ?name]
            [?w :node/child ?d] [?w :node/id ?week] [?w :node/text ?above]]`,
        ])
      ).stdout,
    ).output.rows as string[][];
    const [day = "", dayName, week = "", weekName] = above;
    for (const id of [day, week]) expect((await kb(["mv", id, "sys.trash"])).code).toBe(0);
    expect(await lines("add", "Another", "--id", "n.another")).toEqual([
      "added n.another  Another",
      `restored ${weekName} from Trash`,
      `restored ${dayName} from Trash`,
    ]);

    // A node whose place is gone goes to today, which comes out for it.
    for (const id of ["n.draft", day]) expect((await kb(["mv", id, "sys.trash"])).code).toBe(0);
    expect((await kb(["rm", "n.plan"])).code).toBe(0);
    expect(await lines("restore", "n.draft")).toEqual([
      `restored Old draft, under ${dayName}: where it was is deleted`,
      `restored ${dayName} from Trash`,
    ]);
  });

  test("set parses its value as the field's declared type", async () => {
    expect((await kb(["init", "--bare"])).code).toBe(0);
    expect((await kb(["field", "define", "label"])).code).toBe(0);
    expect((await kb(["field", "define", "estimate"])).code).toBe(0);
    expect((await kb(["field", "type", "estimate", "number"])).code).toBe(0);
    expect((await kb(["field", "define", "owner"])).code).toBe(0);
    expect((await kb(["field", "type", "owner", "ref"])).code).toBe(0);
    const task = JSON.parse((await kb(["add", "Task", "--id", "n.task"])).stdout).output.id;
    await kb(["add", "Ada", "--id", "n.ada"]);

    const props = async (): Promise<Record<string, unknown>> =>
      JSON.parse((await kb(["get", task, "--depth", "0"])).stdout).output.node.props;
    const fieldId = async (name: string): Promise<string> => {
      const rows = JSON.parse((await kb(["field", "list"])).stdout).output.rows as string[][];
      return rows.find((r) => r[1] === name)?.[0] ?? "";
    };

    expect((await kb(["set", task, "label", "42"])).code).toBe(0);
    expect((await kb(["set", task, "estimate", "42"])).code).toBe(0);
    expect((await kb(["set", task, "owner", "n.ada"])).code).toBe(0);
    const after = await props();
    expect(after[await fieldId("label")]).toEqual([{ t: "str", v: "42" }]);
    expect(after[await fieldId("estimate")]).toEqual([{ t: "num", v: 42 }]);
    expect(after[await fieldId("owner")]).toEqual([{ t: "ref", v: "n.ada" }]);

    // Unreadable as the type: a usage error, before any write.
    const abc = await kb(["set", task, "estimate", "abc"]);
    expect(abc.code).toBe(2);
    expect(JSON.parse(abc.stdout)).toMatchObject({ status: "failed", code: "invalid_input" });
    // Readable, but naming no node: the write check refuses it.
    const dangling = await kb(["set", task, "owner", "no-such-node"]);
    expect(dangling.code).toBe(1);
    expect(JSON.parse(dangling.stdout)).toMatchObject({ status: "failed", code: "invalid_input" });
    expect(await props()).toEqual(after);

    // --prop on add goes through the same parse.
    const added = await kb(["add", "Other", "--prop", "estimate=7", "--prop", "label=7"]);
    const node = JSON.parse(added.stdout).output.node;
    expect(node.props[await fieldId("estimate")]).toEqual([{ t: "num", v: 7 }]);
    expect(node.props[await fieldId("label")]).toEqual([{ t: "str", v: "7" }]);
  });

  test("a family's field type: set reads it as the type it stores as, and its guard holds its form", async () => {
    // The example declares stars, which stores as a number, and seeds its field, rating.
    await writeTrustedExample(root);
    expect((await kb(["init", "--bare"])).code).toBe(0);
    const task = JSON.parse((await kb(["add", "Task", "--id", "n.task"])).stdout).output.id;
    const rating = async (): Promise<unknown> =>
      JSON.parse((await kb(["get", task, "--depth", "0"])).stdout).output.node.props[
        "example.f.rating"
      ];

    expect((await kb(["set", task, "rating", "4"])).code).toBe(0);
    expect(await rating()).toEqual([{ t: "num", v: 4 }]);

    // A number, but no rating: the family's commit guard refuses it, as it would the page's.
    const nine = await kb(["set", task, "rating", "9"]);
    expect(nine.code).toBe(1);
    expect(JSON.parse(nine.stdout)).toMatchObject({ status: "failed" });
    expect(JSON.parse(nine.stdout).message).toContain(
      "a rating is a whole number of stars, 1 to 5",
    );
    // Not a number: the parse refuses it before any write.
    expect((await kb(["set", task, "rating", "abc"])).code).toBe(2);
    expect(await rating()).toEqual([{ t: "num", v: 4 }]);
  });

  test("a family's field type outlives its declaration as the type it stores as", async () => {
    await writeTrustedExample(root);
    expect((await kb(["init", "--bare"])).code).toBe(0);
    const task = JSON.parse((await kb(["add", "Task", "--id", "n.task"])).stdout).output.id;
    expect((await kb(["set", task, "rating", "4"])).code).toBe(0);

    // The family goes, and the root is opened again, by a process that never
    // read it. Opening never deletes a node its fold no longer names, so the
    // type's option stays, and with it what its fields store as.
    await rm(join(root, ".kb", "extensions"), { recursive: true, force: true });
    const reopened = async (args: string[]) => {
      // The test's own home and data, as this process holds them now.
      const child = Bun.spawn([KB_SOURCE_BIN, "--root", root, "--json", ...args], {
        env: { ...process.env },
        stdout: "pipe",
        stderr: "pipe",
      });
      const stdout = await new Response(child.stdout).text();
      return { code: await child.exited, stdout };
    };
    const rating = async (): Promise<unknown> =>
      JSON.parse((await reopened(["get", task, "--depth", "0"])).stdout).output.node.props[
        "example.f.rating"
      ];
    expect((await reopened(["get", "sys.ft.example.stars", "--depth", "0"])).code).toBe(0);
    expect(await rating()).toEqual([{ t: "num", v: 4 }]);

    // Its guard went with it: a number out of its form is written. A word is
    // still not a number, so its values never stop being what they are.
    expect((await reopened(["set", task, "rating", "9"])).code).toBe(0);
    expect(await rating()).toEqual([{ t: "num", v: 9 }]);
    expect((await reopened(["set", task, "rating", "abc"])).code).toBe(2);
  });

  test("unset parses its value as the field's declared type, and removes only that value", async () => {
    expect((await kb(["init", "--bare"])).code).toBe(0);
    expect((await kb(["field", "define", "estimate"])).code).toBe(0);
    expect((await kb(["field", "type", "estimate", "number"])).code).toBe(0);
    const task = JSON.parse((await kb(["add", "Task", "--id", "n.task"])).stdout).output.id;
    const rows = JSON.parse((await kb(["field", "list"])).stdout).output.rows as string[][];
    const estimate = rows.find((r) => r[1] === "estimate")?.[0] ?? "";
    const values = async (): Promise<unknown> =>
      JSON.parse((await kb(["get", task, "--depth", "0"])).stdout).output.node.props[estimate];

    expect((await kb(["set", task, "estimate", "3"])).code).toBe(0);
    expect((await kb(["set", task, "estimate", "5"])).code).toBe(0);
    expect(await values()).toEqual([
      { t: "num", v: 3 },
      { t: "num", v: 5 },
    ]);
    // "3" is read as the number 3, so it matches the stored {t:num,v:3}; read
    // as a string it would match nothing and leave both values in place.
    expect((await kb(["unset", task, "estimate", "3"])).code).toBe(0);
    expect(await values()).toEqual([{ t: "num", v: 5 }]);
    // Unreadable as the type: a usage error, and nothing is removed.
    const abc = await kb(["unset", task, "estimate", "abc"]);
    expect(abc.code).toBe(2);
    expect(JSON.parse(abc.stdout)).toMatchObject({ status: "failed", code: "invalid_input" });
    expect(await values()).toEqual([{ t: "num", v: 5 }]);
  });

  test("kb add lands in today, --top at the top level, and --top refuses a --parent", async () => {
    expect((await kb(["init", "--bare"])).code).toBe(0);
    const added = async (args: string[]) => {
      const out = JSON.parse((await kb(["add", ...args])).stdout);
      expect(out.status).toBe("succeeded");
      return out.output.id as string;
    };
    const captured = await added(["Captured"]);
    const top = await added(["Top", "--top"]);
    const nodes = (await readFile(join(root, ".kb", "nodes.jsonl"), "utf8"))
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line) as { id: string; children: string[]; props: object });
    const parentOf = (id: string) => nodes.find((node) => node.children.includes(id));
    expect(parentOf(captured)?.props).toHaveProperty(["sys.f.days.key"]);
    expect(parentOf(top)).toBeUndefined();
    const both = await kb(["add", "Both", "--top", "--parent", top]);
    expect(both.code).not.toBe(0);
    expect(both.stderr + both.stdout).toContain("--parent and --top name two places");
  });

  test("init → add → query → get", async () => {
    // --bare: this exercises CLI mechanics on a clean store. Example content
    // deliberately occupies ordinary names like "status", so a non-bare init
    // would make `field define status` report the existing field instead.
    const init = await kb(["init", "--bare"]);
    expect(init.code).toBe(0);
    const nodesPath = join(root, ".kb", "nodes.jsonl");
    expect(await readFile(nodesPath, "utf8")).toContain("sys.field");

    await mkdir(join(root, ".kb", "queries"), { recursive: true });

    const field = await kb(["field", "define", "status"]);
    expect(field.code).toBe(0);

    const tag = await kb(["tag", "define", "todo", "--field", "status"]);
    expect(tag.code).toBe(0);

    const add = await kb(["add", "Ship M2 CLI", "--tag", "todo", "--prop", "status=doing"]);
    expect(add.code).toBe(0);
    const addOut = JSON.parse(add.stdout);
    expect(addOut.status).toBe("succeeded");
    const nodeId = addOut.output.id as string;

    const query = await kb([
      "query",
      `[:find ?id ?text :where [?n :node/id ?id] [?n :node/text ?text]]`,
    ]);
    expect(query.code).toBe(0);
    const qOut = JSON.parse(query.stdout);
    expect(qOut.status).toBe("succeeded");
    const rows = qOut.output.rows as unknown[][];
    expect(rows.some((r) => r[0] === nodeId && r[1] === "Ship M2 CLI")).toBe(true);

    const got = await kb(["get", nodeId, "--depth", "0"]);
    expect(got.code).toBe(0);
    const gOut = JSON.parse(got.stdout);
    expect(gOut.status).toBe("succeeded");
    expect(gOut.output.node.text).toBe("Ship M2 CLI");

    await writeFile(
      join(root, ".kb", "queries", "all-text.edn"),
      `[:find ?id ?text :where [?n :node/id ?id] [?n :node/text ?text]]\n`,
    );
    const run = await kb(["run", "all-text"]);
    expect(run.code).toBe(0);
    expect(JSON.parse(run.stdout).status).toBe("succeeded");

    const search = await kb(["search", "Ship M2"]);
    expect(search.code).toBe(0);
    const sRows = JSON.parse(search.stdout).output.rows as unknown[][];
    expect(sRows.some((r) => r[0] === nodeId)).toBe(true);

    const invoke = await kb([
      "action-invoke",
      JSON.stringify({ id: "node.get", input: { id: nodeId, depth: 0 } }),
    ]);
    expect(invoke.code).toBe(0);
    expect(JSON.parse(invoke.stdout).status).toBe("succeeded");
  });

  test("query and run trace a mention chain with reach", async () => {
    await kb(["init", "--bare"]);
    const added: string[] = [];
    for (let i = 0; i < 4; i++) {
      const prev = added.at(-1);
      const add = await kb(["add", prev === undefined ? "origin" : `step ${i} after [[${prev}]]`]);
      expect(add.code).toBe(0);
      added.push(JSON.parse(add.stdout).output.id as string);
    }
    const [origin, , , last] = added;
    const edn = `[:find ?id :where [?r :node/id "${last}"] (reach ?r :node/mentions ?n) [?n :node/id ?id]]`;

    const query = await kb(["query", edn]);
    expect(query.code).toBe(0);
    const rows = JSON.parse(query.stdout).output.rows as unknown[][];
    expect(rows).toHaveLength(3);
    expect(new Set(rows.map((r) => r[0]))).toEqual(new Set(added.slice(0, 3)));
    expect(rows.map((r) => r[0])).toContain(origin);

    await mkdir(join(root, ".kb", "queries"), { recursive: true });
    await writeFile(
      join(root, ".kb", "queries", "one-hop.edn"),
      edn.replace("?n)", "?n 1)") + "\n",
    );
    const run = await kb(["run", "one-hop"]);
    expect(run.code).toBe(0);
    expect(JSON.parse(run.stdout).output.rows).toEqual([[added[2]]]);

    const malformed = await kb(["query", edn.replace("?n)", "?n 0)")]);
    expect(malformed.code).toBe(1);
    const body = JSON.parse(malformed.stdout);
    expect(body.code).toBe("invalid_input");
    expect(body.message).toContain("reach: max must be a positive integer");
  });

  test("usage errors exit 2", async () => {
    await kb(["init"]);
    const bad = await kb(["mv", "missing-id"]);
    expect(bad.code).toBe(2);
    // A port is 0 (any free one) to 65535: anything else is refused before a server starts.
    for (const port of ["70000", "abc", "-1", "1.5"]) {
      expect((await kb(["ui", "--port", port, "--no-open"])).code).toBe(2);
    }
  });

  test("action-invoke malformed JSON preserves JSON.parse diagnostics", async () => {
    await kb(["init"]);
    const bad = await kb(["action-invoke", "{not-json"]);
    expect(bad.code).toBe(2);
    const msg = `${bad.stderr}${bad.stdout}`;
    expect(msg).toContain("invalid JSON:");
    // Native JSON.parse wording (Bun/JS), not Schema's "valid JSON string".
    expect(msg).toMatch(/JSON Parse error|Unexpected|Expected/i);
    expect(msg).not.toContain("Expected a valid JSON string");
  });

  test("add --outline <file> lands the outline under --parent as one node.addTree", async () => {
    await kb(["init", "--bare"]);
    await kb(["tag", "define", "todo"]);
    const host = JSON.parse((await kb(["add", "Host", "--id", "n.host"])).stdout).output.id;
    const file = join(root, "plan.md");
    await writeFile(file, "%%tana%%\n- Plan #todo\n  - estimate:: 3\n  - Step\n- See [[Plan]]\n");

    const added = await kb(["add", "--outline", file, "--parent", host, "--create"]);
    expect(added.code).toBe(0);
    const receipt = JSON.parse(added.stdout);
    expect(receipt).toMatchObject({ status: "succeeded", id: "node.addTree" });
    const [plan, step, see] = receipt.output.ids as [string, string, string];
    expect(receipt.output.lines).toEqual({ "2": plan, "4": step, "5": see });

    const got = JSON.parse((await kb(["get", host, "--depth", "2"])).stdout).output.node;
    expect(got.children.map((c: { id: string }) => c.id)).toEqual([plan, see]);
    expect(got.children[1].text).toBe(`See [[${plan}|Plan]]`);
    // --create minted the outline's one missing field, as `kb add --create` does.
    expect(Object.values(got.children[0].props)).toContainEqual([{ t: "str", v: "3" }]);
  });

  test("--create mints fields in the write's own transaction: a failed write leaves none", async () => {
    await kb(["init", "--bare"]);
    const fieldNames = async (): Promise<string[]> =>
      (JSON.parse((await kb(["field", "list"])).stdout).output.rows as string[][]).map(
        (row) => row[1] ?? "",
      );
    const before = await fieldNames();

    // An add whose parent is missing, an outline with a dangling ref, and a
    // set on a missing node: each fails, and none leaves a field behind.
    const add = await kb([
      "add",
      "x",
      "--parent",
      "no-such-parent",
      "--prop",
      "alpha=1",
      "--prop",
      "beta=2",
      "--create",
    ]);
    expect(add.code).toBe(1);
    const file = join(root, "bad.md");
    await writeFile(file, "- Plan\n  - gamma:: 3\n- See [[nowhere]]\n");
    expect((await kb(["add", "--outline", file, "--top", "--create"])).code).toBe(1);
    expect((await kb(["set", "no-such-node", "delta", "4", "--create"])).code).toBe(1);
    expect(await fieldNames()).toEqual(before);

    // The same writes that succeed define what they name, with the write.
    const ok = await kb(["add", "y", "--top", "--prop", "alpha=1", "--create"]);
    expect(ok.code).toBe(0);
    const id = JSON.parse(ok.stdout).output.id as string;
    expect((await kb(["set", id, "delta", "4", "--create"])).code).toBe(0);
    expect((await fieldNames()).toSorted()).toEqual([...before, "alpha", "delta"].toSorted());
  });

  test("export writes nodes in a format, and add --outline --format reads one back", async () => {
    await kb(["init", "--bare"]);
    await kb(["tag", "define", "todo"]);
    const file = join(root, "plan.md");
    await writeFile(file, "* Plan #todo\n  more of it\n  + Step\n");
    const added = JSON.parse(
      (await kb(["add", "--outline", file, "--format", "md", "--top"])).stdout,
    );
    const [plan] = added.output.ids as [string];

    const text = async (args: string[]) => {
      const run = await kb(["export", ...args]);
      expect(run.code).toBe(0);
      return JSON.parse(run.stdout).output as { format: string; mediaType: string; text: string };
    };
    expect((await text([plan])).text).toBe("- Plan #todo\n  more of it\n  - Step");
    expect((await text([plan, "--format", "plain", "--no-children"])).text).toBe("Plan more of it");
    expect(await text([plan, "--format", "json", "--refs", "id", "--no-fields"])).toMatchObject({
      format: "json",
      mediaType: "application/json",
    });
  });

  test("a markdown document's text round-trips byte for byte, and is named by its title", async () => {
    const lesson = [
      "---",
      "source: ts-features/casting",
      "---",
      "# TypeScript Casting & Type Assertions Deep Dive",
      "",
      "An exhaustive guide: why double casting (`as unknown as T`) is dangerous.  ",
      "",
      "---",
      "",
      "## 1. Casting vs. Type Assertion",
      "- `(int)3.14` in C# truncates the float.",
      "\t- `dynamic_cast<T*>` in C++ inspects RTTI tables.",
      "",
      "```ts",
      "// 🔒 COMPILE-TIME: 'as' tells the compiler to treat 'val' as 'User'",
      "const user = val as User;",
      "```",
      "",
      "| TypeScript Source Code | Emitted JavaScript Code |",
      "| :--- | :--- |",
      "| `const user = rawData as User;` | `const user = rawData;` |",
      "",
      "```",
      "┌──────────────────────────────┐",
      "│  rawData ──[ as User ]──►    │",
      "└──────────────────────────────┘",
      "[[ -f x ]] && echo <b>raw</b>",
      "```",
      "",
      "> Note: see [narrowing](../narrowing/README.md) and [the handbook](https://www.typescriptlang.org/docs/handbook/2/narrowing.html).",
      "",
      "",
    ].join("\n");
    await kb(["init", "--bare"]);
    const tag = JSON.parse((await kb(["tag", "define", "doc"])).stdout).output.id as string;
    expect((await kb(["set", tag, SYSTEM_IDS.tagDocumentField, "true"])).code).toBe(0);
    // After `--`: a document may start with `---`, which is no option.
    const added = await kb(["add", "--top", "--tag", "doc", "--", lesson]);
    expect(added.code).toBe(0);
    const id = JSON.parse(added.stdout).output.id as string;

    // Stored, read back and exported: the same bytes.
    const stored = (await readFile(join(root, ".kb", "nodes.jsonl"), "utf8"))
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => JSON.parse(line) as KbNode)
      .find((node) => node.id === id);
    expect(stored?.text).toBe(lesson);
    expect(JSON.parse((await kb(["get", id])).stdout).output.node.text).toBe(lesson);
    const exported = JSON.parse((await kb(["export", id, "--format", "json"])).stdout).output;
    expect((JSON.parse(exported.text) as { text: string }[])[0]?.text).toBe(lesson);

    // Named by its title wherever a name is shown; found by its body.
    const found = JSON.parse((await kb(["search", "RTTI"])).stdout).output.rows as string[][];
    expect(found).toContainEqual([id, "TypeScript Casting & Type Assertions Deep Dive"]);
  });

  test("add --outline - reads stdin; it refuses <text>, --tag, --prop and --id", async () => {
    await kb(["init", "--bare"]);
    const prevStdin = process.stdin;
    Object.defineProperty(process, "stdin", {
      value: (async function* () {
        yield Buffer.from("- one\n  - two\n");
      })(),
      configurable: true,
      writable: true,
    });
    try {
      const added = await kb(["add", "--outline", "-"]);
      expect(added.code).toBe(0);
      expect(JSON.parse(added.stdout).output.ids).toHaveLength(2);
    } finally {
      Object.defineProperty(process, "stdin", {
        value: prevStdin,
        configurable: true,
        writable: true,
      });
    }
    const file = join(root, "o.md");
    await writeFile(file, "- a\n");
    for (const extra of [["text"], ["--tag", "x"], ["--prop", "a=b"], ["--id", "n.x"]]) {
      const refused = await kb(["add", "--outline", file, ...extra]);
      expect(refused.code).toBe(2);
    }
    expect((await kb(["add"])).code).toBe(2);
    expect((await kb(["add", "--outline", join(root, "missing.md")])).code).toBe(2);
  });

  test("add --outline with a broken line exits 1 and writes nothing", async () => {
    await kb(["init", "--bare"]);
    const before = await readFile(join(root, ".kb", "nodes.jsonl"), "utf8");
    const file = join(root, "broken.md");
    await writeFile(file, "- fine\n  - [[Nobody]]\n");
    const refused = await kb(["add", "--outline", file]);
    expect(refused.code).toBe(1);
    expect(JSON.parse(refused.stdout)).toMatchObject({ status: "failed", code: "not_found" });
    expect(JSON.parse(refused.stdout).message).toContain("outline line 2:");
    expect(await readFile(join(root, ".kb", "nodes.jsonl"), "utf8")).toBe(before);
  });

  test("action-invoke stdin I/O failure exits 1, not UsageError 2", async () => {
    await kb(["init"]);
    const prevStdin = process.stdin;
    const broken = {
      [Symbol.asyncIterator]() {
        return {
          next() {
            return Promise.reject(new Error("EIO: simulated stdin failure"));
          },
        };
      },
    };
    Object.defineProperty(process, "stdin", {
      value: broken,
      configurable: true,
      writable: true,
    });
    try {
      const result = await kb(["action-invoke", "-"]);
      expect(result.code).toBe(1);
      const msg = `${result.stderr}${result.stdout}`;
      expect(msg).toContain("EIO: simulated stdin failure");
    } finally {
      Object.defineProperty(process, "stdin", {
        value: prevStdin,
        configurable: true,
        writable: true,
      });
    }
  });

  test("field type/target/target-query with unknown field/tag exit 1 not_found", async () => {
    await kb(["init"]);
    await kb(["field", "define", "status"]);
    await kb(["tag", "define", "todo"]);

    const typeBad = await kb(["field", "type", "no-such-field", "text"]);
    expect(typeBad.code).toBe(1);
    expect(JSON.parse(typeBad.stdout).code).toBe("not_found");

    const targetBadField = await kb(["field", "target", "no-such-field", "todo"]);
    expect(targetBadField.code).toBe(1);
    expect(JSON.parse(targetBadField.stdout).code).toBe("not_found");

    const targetBadTag = await kb(["field", "target", "status", "no-such-tag"]);
    expect(targetBadTag.code).toBe(1);
    expect(JSON.parse(targetBadTag.stdout).code).toBe("not_found");

    const tqBad = await kb(["field", "target-query", "no-such-field", "[:find ?x]"]);
    expect(tqBad.code).toBe(1);
    expect(JSON.parse(tqBad.stdout).code).toBe("not_found");
  });

  test("query with malformed EDN exits 1 invalid_input", async () => {
    await kb(["init"]);
    const q = await kb(["query", "not [valid"]);
    expect(q.code).toBe(1);
    const body = JSON.parse(q.stdout);
    expect(body.status).toBe("failed");
    expect(body.code).toBe("invalid_input");
  });

  test("run routes through graph.run: missing saved query is not_found, invalid name is usage error", async () => {
    await kb(["init"]);
    const missing = await kb(["run", "no-such-query"]);
    expect(missing.code).toBe(1);
    expect(JSON.parse(missing.stdout).code).toBe("not_found");

    const badName = await kb(["run", "../escape"]);
    expect(badName.code).toBe(2);
    expect(`${badName.stderr}${badName.stdout}`).toContain("invalid saved query name");

    // Malformed EDN inside a valid saved query is invalid_input, not internal.
    await writeFile(join(root, ".kb", "queries", "broken.edn"), "not [valid");
    const broken = await kb(["run", "broken"]);
    expect(broken.code).toBe(1);
    expect(JSON.parse(broken.stdout).code).toBe("invalid_input");
  });

  test("mv / add under a sys.* parent are a person's; minting a sys.* id requires --force", async () => {
    await kb(["init"]);
    const add = await kb(["add", "mine"]);
    expect(add.code).toBe(0);
    const mineId = JSON.parse(add.stdout).output.id as string;

    expect((await kb(["mv", mineId, "sys.tag"])).code).toBe(0);
    expect((await kb(["add", "also mine", "--parent", "sys.tag"])).code).toBe(0);

    const blockedMint = await kb(["add", "minted", "--id", "sys.evil"]);
    expect(blockedMint.code).toBe(1);
    expect(JSON.parse(blockedMint.stdout).code).toBe("forbidden");
    const forcedAdd = await kb(["add", "minted", "--id", "sys.evil", "--force"]);
    expect(forcedAdd.code).toBe(0);
  });
});
