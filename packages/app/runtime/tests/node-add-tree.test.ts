/**
 * `node.addTree` through the registry every surface invokes: a whole outline
 * lands as one transaction — every node and prop, one log record — or, when
 * any line is wrong, nothing lands at all.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SYSTEM_IDS, fieldTypeValue, type FieldType, type KbNode } from "@kb/model";
import type { ActionReceipt } from "@kb/contracts";
import { invoke } from "../src/invoke.ts";
import { openKb } from "../src/session.ts";

type Kb = Awaited<ReturnType<typeof openKb>>;

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function session(): Promise<{ root: string; ctx: Kb }> {
  const root = await mkdtemp(join(tmpdir(), "kb-add-tree-"));
  roots.push(root);
  return { root, ctx: await openKb(root) };
}

async function succeed(receipt: Promise<ActionReceipt>): Promise<unknown> {
  const r = await receipt;
  if (r.status !== "succeeded") throw new Error(`${r.code}: ${r.message}`);
  return r.output;
}

async function typedField(ctx: Kb, id: string, type: FieldType): Promise<void> {
  await succeed(invoke(ctx, { id: "field.define", input: { name: id, id } }));
  await succeed(
    invoke(ctx, {
      id: "node.update",
      input: { id, setProps: [{ field: SYSTEM_IDS.fieldTypeField, value: fieldTypeValue(type) }] },
    }),
  );
}

/** A store with a tag, a typed field of each kind the outline uses, and a host node. */
async function seeded(): Promise<{ root: string; ctx: Kb }> {
  const kb = await session();
  await succeed(invoke(kb.ctx, { id: "tag.define", input: { name: "project", id: "t.project" } }));
  await succeed(invoke(kb.ctx, { id: "tag.define", input: { name: "needs review", id: "t.nr" } }));
  await typedField(kb.ctx, "estimate", "number");
  await typedField(kb.ctx, "owner", "ref");
  await typedField(kb.ctx, "note", "text");
  await succeed(invoke(kb.ctx, { id: "node.add", input: { id: "n.host", text: "Host" } }));
  await succeed(
    invoke(kb.ctx, { id: "node.add", input: { id: "n.first", text: "First", parent: "n.host" } }),
  );
  await succeed(
    invoke(kb.ctx, { id: "node.add", input: { id: "n.last", text: "Last", parent: "n.host" } }),
  );
  return kb;
}

function node(ctx: Kb, id: string): KbNode {
  const found = ctx.nodes.find((n) => n.id === id);
  if (found === undefined) throw new Error(`missing ${id}`);
  return found;
}

/** `groups` top-level items of `size` children each, every item's text unique. */
function outlineOf(groups: number, size: number): string {
  const lines: string[] = [];
  for (let g = 0; g < groups; g++) {
    lines.push(`- group ${g}`);
    for (let c = 0; c < size; c++) lines.push(`  - item ${g}.${c}`);
  }
  return lines.join("\n");
}

/** `rows` as text without the ids a run minted, which refs between them name. */
const bare = (rows: unknown) => JSON.stringify(rows).replaceAll(/01[0-9A-Z]{24}/gu, "id");

const OUTLINE = [
  "%%tana%%",
  "- Launch #project",
  "  - estimate:: 3",
  "  - owner:: [[Ada]]",
  "  - note::",
  "    - see [[Ada]]",
  "    - and [[n.first|the first]]",
  "  - Brief #[[needs review]]",
  "    - links back to [[Launch]]",
  "- Ada",
].join("\n");

describe("node.addTree", () => {
  test("keeps the supplied ids in tree order and refuses a wrong count before writing", async () => {
    const { ctx } = await session();
    const outline = "- Parent\n  - Child\n- Sibling";
    const ids = ["n.paste-parent", "n.paste-child", "n.paste-sibling"];
    const head = ctx.log.head;
    const paste = { id: "node.addTree", input: { outline, parent: null, ids } };

    const refused = await invoke(ctx, {
      ...paste,
      input: { ...paste.input, ids: ids.slice(0, 2) },
    });
    expect(refused).toMatchObject({ status: "failed", code: "invalid_input" });
    expect(ctx.log.head).toBe(head);

    expect(await succeed(invoke(ctx, paste))).toEqual({
      ids,
      lines: { 1: "n.paste-parent", 2: "n.paste-child", 3: "n.paste-sibling" },
    });
    expect(node(ctx, "n.paste-parent").children).toEqual(["n.paste-child"]);
    expect(ctx.log.head).toBe(head + 1);
  });

  test("lands the whole outline under parent at position, in tree order, with each line's id", async () => {
    const { root, ctx } = await seeded();
    const head = ctx.log.head;
    const output = (await succeed(
      invoke(ctx, {
        id: "node.addTree",
        input: { outline: OUTLINE, parent: "n.host", position: 1 },
      }),
    )) as { ids: string[]; lines: Record<string, string> };

    expect(ctx.log.head).toBe(head + 1);
    expect(output.ids).toHaveLength(4);
    const [launch, brief, back, ada] = output.ids as [string, string, string, string];
    expect(output.lines).toEqual({ "2": launch, "8": brief, "9": back, "10": ada });

    expect(node(ctx, "n.host").children).toEqual(["n.first", launch, ada, "n.last"]);
    expect(node(ctx, launch).children).toEqual([brief]);
    expect(node(ctx, brief).children).toEqual([back]);

    const l = node(ctx, launch);
    expect(l.text).toBe("Launch");
    expect(l.props[SYSTEM_IDS.typeField]).toEqual([{ t: "ref", v: "t.project" }]);
    expect(l.props["estimate"]).toEqual([{ t: "num", v: 3 }]);
    expect(l.props["owner"]).toEqual([{ t: "ref", v: ada }]);
    expect(l.props["note"]).toEqual([
      { t: "str", v: `see [[${ada}|Ada]]` },
      { t: "str", v: "and [[n.first|the first]]" },
    ]);
    expect(node(ctx, brief).props[SYSTEM_IDS.typeField]).toEqual([{ t: "ref", v: "t.nr" }]);
    expect(node(ctx, back).text).toBe(`links back to [[${launch}|Launch]]`);

    const reopened = await openKb(root);
    expect(reopened.nodes.find((n) => n.id === "n.host")?.children).toEqual(
      node(ctx, "n.host").children,
    );
  });

  test("with a null parent the top-level items are forest roots, appended in order", async () => {
    const { ctx } = await session();
    const output = (await succeed(
      invoke(ctx, {
        id: "node.addTree",
        input: { outline: "- one\n- two\n  - inner\n- three", parent: null },
      }),
    )) as { ids: string[] };
    const [one, two, , three] = output.ids as [string, string, string, string];
    const forest = ctx.nodes
      .filter((n) => !ctx.nodes.some((p) => p.children.includes(n.id)))
      .toSorted((a, b) => ((a.order ?? "") < (b.order ?? "") ? -1 : 1))
      .map((n) => n.id);
    expect(forest.slice(-3)).toEqual([one, two, three]);
  });

  describe("a failure anywhere in the tree writes nothing, and names its line", () => {
    const failures: ReadonlyArray<readonly [string, string, string, number]> = [
      ["a late unresolved ref", "- a\n  - b\n- c [[Nobody]]", "not_found", 3],
      ["an unknown tag", "- a\n  - b #nope", "not_found", 2],
      ["an unknown field", "- a\n- b\n  - colour:: red", "not_found", 3],
      ["a value its field cannot hold", "- a\n  - estimate:: lots", "invalid_input", 2],
      ["an ambiguous ref", "- x\n- x\n- see [[x]]", "ambiguous", 3],
      ["a syntax error", "- a\n    - b\n  - c", "invalid_input", 3],
      ["prose around a ref field's token", "- a\n  - owner:: see [[n.first]]", "invalid_input", 2],
      [
        "a second value for a one-valued field",
        "- a\n  - one:: [[n.first]]\n  - one:: [[n.last]]",
        "invalid_input",
        3,
      ],
      [
        "a nested second value for a one-valued field",
        "- a\n  - one:: [[n.first]]\n    - [[n.last]]",
        "invalid_input",
        3,
      ],
    ];
    for (const [name, outline, code, line] of failures) {
      test(name, async () => {
        const { root, ctx } = await seeded();
        await typedField(ctx, "one", "ref");
        await succeed(
          invoke(ctx, {
            id: "node.update",
            input: {
              id: "one",
              setProps: [
                { field: "sys.f.cardinality", value: { t: "ref", v: "sys.cardinality.one" } },
              ],
            },
          }),
        );
        const before = await readFile(join(root, ".kb", "nodes.jsonl"), "utf8");
        const head = ctx.log.head;
        const count = ctx.nodes.length;

        const receipt = await invoke(ctx, {
          id: "node.addTree",
          input: { outline, parent: "n.host" },
        });
        expect(receipt).toMatchObject({ status: "failed", code, details: { line } });
        if (receipt.status === "failed") {
          expect(receipt.message.startsWith(`outline line ${line}: `)).toBe(true);
        }

        expect(ctx.log.head).toBe(head);
        expect(ctx.nodes).toHaveLength(count);
        expect(node(ctx, "n.host").children).toEqual(["n.first", "n.last"]);
        expect(await readFile(join(root, ".kb", "nodes.jsonl"), "utf8")).toBe(before);
      });
    }
  });

  describe("unresolved: text keeps what is not here as the text it is written in", () => {
    /** The rows under `ids` as `text #tags {field: values}` with what is under each. */
    interface Landed {
      text: string;
      tags?: string[];
      fields?: Record<string, unknown[]>;
      children?: Landed[];
    }
    const landed = (ctx: Kb, id: string): Landed => {
      const { text, props, children } = node(ctx, id);
      const { [SYSTEM_IDS.typeField]: tags, ...fields } = props;
      const values = Object.entries(fields).map(([f, held]) => [f, held.map((v) => v.v)] as const);
      return {
        text,
        ...(tags === undefined ? {} : { tags: tags.map((tag) => String(tag.v)) }),
        ...(values.length === 0 ? {} : { fields: Object.fromEntries(values) }),
        ...(children.length === 0 ? {} : { children: children.map((c) => landed(ctx, c)) }),
      };
    };
    const paste = async (outline: string, extra: Record<string, unknown> = {}) => {
      const { ctx } = await seeded();
      const output = (await succeed(
        invoke(ctx, {
          id: "node.addTree",
          input: { outline, format: "md", parent: "n.host", unresolved: "text", ...extra },
        }),
      )) as { ids: string[]; text?: { kind: string; line: number; text: string }[] };
      const made = new Set(output.ids);
      const rows = node(ctx, "n.host").children.filter((id) => made.has(id));
      return { ctx, rows: rows.map((id) => landed(ctx, id)), text: output.text };
    };

    const kept: ReadonlyArray<readonly [string, string, Landed[], [string, number, string][]]> = [
      [
        "an unknown tag stays where it is, and a known one is a tag",
        "- Fix #123 in login #project\n- Buy #[[deep sea]] chairs",
        [{ text: "Fix #123 in login", tags: ["t.project"] }, { text: "Buy #deep sea chairs" }],
        [
          ["tag", 1, "#123"],
          ["tag", 2, "#deep sea"],
        ],
      ],
      [
        "an id that is no tag's is not one",
        "- see #pinned\n- b\n  - views:: 3",
        [{ text: "see #pinned" }, { text: "b", children: [{ text: "views:: 3" }] }],
        [
          ["tag", 1, "#pinned"],
          ["field", 3, "views:: 3"],
        ],
      ],
      [
        "an unknown field is a row, its values the rows under it; a known one is a field",
        "- Chairs\n  - colour:: red\n  - estimate:: 3\n  - seen by::\n    - Ada\n    - Bo",
        [
          {
            text: "Chairs",
            fields: { estimate: [3] },
            children: [
              { text: "colour:: red" },
              { text: "seen by::", children: [{ text: "Ada" }, { text: "Bo" }] },
            ],
          },
        ],
        [
          ["field", 2, "colour:: red"],
          ["field", 4, "seen by::"],
        ],
      ],
      [
        "a field line with no row above it is a row",
        "- estimate:: 3\n- owner:: Sam",
        [{ text: "estimate:: 3" }, { text: "owner:: Sam" }],
        [
          ["field", 1, "estimate:: 3"],
          ["field", 2, "owner:: Sam"],
        ],
      ],
      [
        "an unbulleted unknown field is a further line of its row",
        "- Chairs\n  colour:: red\n  estimate:: 3",
        [{ text: "Chairs\ncolour:: red", fields: { estimate: [3] } }],
        [["field", 2, "colour:: red"]],
      ],
      [
        "a value its field cannot hold leaves the line as a row",
        "- a\n  - estimate:: lots\n  - owner:: Sam\n  - owner:: First",
        [
          {
            text: "a",
            children: [
              { text: "estimate:: lots" },
              { text: "owner:: Sam" },
              { text: "owner:: First" },
            ],
          },
        ],
        [
          ["field", 2, "estimate:: lots"],
          ["field", 3, "owner:: Sam"],
          ["field", 4, "owner:: First"],
        ],
      ],
      [
        "a ref that names nothing, or two rows, is its words; one that names a row is a ref",
        "- Launch [[Project Apollo]]\n- x\n- x\n- see [[x]] and [[nowhere|there]] and [[n.first]]\n- a\n  - note:: ask [[Ada]]",
        [
          { text: "Launch Project Apollo" },
          { text: "x" },
          { text: "x" },
          { text: "see x and there and [[n.first]]" },
          { text: "a", fields: { note: ["ask Ada"] } },
        ],
        [
          ["ref", 1, "Project Apollo"],
          ["ref", 4, "x"],
          ["ref", 4, "there"],
          ["ref", 6, "Ada"],
        ],
      ],
      [
        "what the strict grammar refuses in a mark is text too",
        "- %%view:table%% list\n- due [[date:2026-01-02]]\n- a\n  - note::\n  - note:: x\n    - y:: z",
        [
          { text: "%%view:table%% list" },
          { text: "due date:2026-01-02" },
          {
            text: "a",
            children: [{ text: "note::" }, { text: "note:: x", children: [{ text: "y:: z" }] }],
          },
        ],
        [
          ["ref", 2, "date:2026-01-02"],
          ["field", 4, "note::"],
          ["field", 5, "note:: x"],
          ["field", 6, "y:: z"],
        ],
      ],
    ];
    for (const [name, outline, rows, text] of kept) {
      test(name, async () => {
        const got = await paste(outline);
        expect(got.rows).toEqual(rows);
        expect(got.text?.map((left) => [left.kind, left.line, left.text])).toEqual(text);
      });
    }

    test("an outline that all resolves lands as it does without it, and lists nothing", async () => {
      const got = await paste(OUTLINE, { format: "tana" });
      expect(got.text).toBeUndefined();
      const { ctx } = await seeded();
      const { ids } = (await succeed(
        invoke(ctx, { id: "node.addTree", input: { outline: OUTLINE, parent: "n.host" } }),
      )) as { ids: string[] };
      const strict = node(ctx, "n.host").children.filter((id) => ids.includes(id));
      expect(bare(got.rows)).toBe(bare(strict.map((id) => landed(ctx, id))));
    });

    test("a ref between the pasted rows is a ref to the row", async () => {
      const { ctx, rows } = await paste("- Ada #nope\n- Bo\n- ask [[Bo]]");
      const bo = ctx.nodes.find((n) => n.text === "Bo")?.id;
      expect(rows[2]).toEqual({ text: `ask [[${bo}|Bo]]` });
    });

    test("with createFields a missing field is made, not left as text", async () => {
      const got = await paste("- a #nope\n  - colour:: red", { createFields: true });
      expect(got.text).toEqual([{ kind: "tag", line: 1, text: "#nope" }]);
      const colour = got.ctx.nodes.find((n) => n.text === "colour")?.id ?? "";
      expect(got.rows).toEqual([{ text: "a #nope", fields: { [colour]: ["red"] } }]);
    });

    test("lines that do not nest are refused still, since no text says where they go", async () => {
      const { ctx } = await seeded();
      const receipt = await invoke(ctx, {
        id: "node.addTree",
        input: { outline: "- a\n    - b\n  - c", parent: "n.host", unresolved: "text" },
      });
      expect(receipt).toMatchObject({ status: "failed", details: { line: 3 } });
    });
  });

  test("planning reads the stored graph once, however many items the outline has", async () => {
    const { ctx } = await seeded();
    // A store of realistic size: 5000 nodes, 50 groups of 99.
    await succeed(invoke(ctx, { id: "node.addTree", input: { outline: outlineOf(50, 99) } }));
    expect(ctx.nodes.length).toBeGreaterThan(5000);

    /** The session as the action sees it, counting every read of the whole stored node set. */
    const counted = (): { ctx: Kb; reads: () => number } => {
      let reads = 0;
      const view: Kb = Object.create(ctx, {
        nodes: {
          get: () => {
            reads++;
            return ctx.nodes;
          },
        },
      });
      return { ctx: view, reads: () => reads };
    };
    const small = counted();
    await succeed(
      invoke(small.ctx, {
        id: "node.addTree",
        input: { outline: outlineOf(3, 9), parent: "n.host" },
      }),
    );
    const large = counted();
    await succeed(
      invoke(large.ctx, {
        id: "node.addTree",
        input: { outline: outlineOf(100, 29), parent: "n.host" },
      }),
    );
    expect(small.reads()).toBeGreaterThan(0);
    expect(large.reads()).toBe(small.reads());
  });

  test("a sys.* parent takes a person's outline, as node.add's does", async () => {
    const { ctx } = await session();
    const filed = await invoke(ctx, {
      id: "node.addTree",
      input: { outline: "- a", parent: "sys.tag" },
    });
    expect(filed).toMatchObject({ status: "succeeded" });
    const [a] = ctx.nodes.find((n) => n.id === "sys.tag")?.children ?? [];
    expect(ctx.nodes.find((n) => n.id === a)?.text).toBe("a");
  });

  test("an outline with no items is refused", async () => {
    const { ctx } = await session();
    const refused = await invoke(ctx, { id: "node.addTree", input: { outline: "%%tana%%\n\n" } });
    expect(refused).toMatchObject({ status: "failed", code: "invalid_input" });
  });
});
