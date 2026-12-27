/**
 * What a person reads when they delete from a command line, word for word
 * (docs/research/2026-12-27-trash-plan.md, section 7.1), and that nothing in
 * Trash is deleted for good but by a yes at the terminal. Each command is a
 * process of its own: one with a terminal is asked, one without is refused.
 */
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KB_SOURCE_BIN } from "@kb/test-kit";

/** A node as the store below starts with it: `under` another or at the top level. */
interface Start {
  readonly id: string;
  readonly text: string;
  readonly under?: string;
  readonly props?: readonly unknown[];
}

const PLAN: readonly Start[] = [
  { id: "n.plan", text: "Plan for spring" },
  { id: "n.draft", text: "Old draft", under: "n.plan" },
  { id: "n.costs", text: "Costs", under: "n.draft" },
  { id: "n.seeds", text: "Seeds", under: "n.costs" },
  { id: "n.beds", text: "Beds", under: "n.draft" },
  { id: "n.notes", text: "Meeting notes" },
];

type Call = { readonly action: string; readonly input: Readonly<Record<string, unknown>> };
const added = (nodes: readonly Start[]): Call[] =>
  nodes.map(({ id, text, under = null, props = [] }) => ({
    action: "node.add",
    input: { id, text, parent: under, props },
  }));

/** What a command left on the screen, or on stdout where it had no screen. */
interface Said {
  readonly code: number;
  readonly lines: readonly string[];
}

/** The lines of what was printed. A refusal's details, the JSON under its line, are the action's and not what is held here. */
const linesOf = (text: string): string[] =>
  text
    .replaceAll("\r\n", "\n")
    .replaceAll(/^\{\n[^]*?^\}\n/gm, "")
    .trimEnd()
    .split("\n");

/** A scratch store that starts with `nodes`, its Trash `on` or as nobody said, and `kb` in it. */
async function inStore(
  { on, nodes }: { readonly on: boolean; readonly nodes: readonly Start[] },
  body: (kb: {
    /** Without a terminal, as a pipe or a script runs it. */
    readonly piped: (...args: string[]) => Promise<Said>;
    /** At a terminal that answers what it is asked, after `first`. */
    readonly asked: (
      answer: string,
      args: readonly string[],
      first?: () => Promise<unknown>,
    ) => Promise<Said>;
    readonly write: (...calls: Call[]) => Promise<void>;
  }) => Promise<void>,
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "kb-cli-removal-"));
  const env = { ...process.env, KB_HOME: join(root, "home"), KB_DATA: join(root, "data") };
  const command = (args: readonly string[]) => [KB_SOURCE_BIN, "--root", root, ...args];
  const piped = async (...args: string[]): Promise<Said> => {
    const child = Bun.spawn(command(args), {
      env,
      detached: true,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
    });
    const lines = linesOf(await new Response(child.stdout).text());
    return { code: await child.exited, lines };
  };
  const asked = async (
    answer: string,
    args: readonly string[],
    first?: () => Promise<unknown>,
  ): Promise<Said> => {
    let screen = "";
    let answered = false;
    const child = Bun.spawn(command(args), {
      env,
      terminal: {
        cols: 400,
        rows: 30,
        data(terminal, bytes) {
          screen += new TextDecoder().decode(bytes);
          if (answered || !screen.includes("[y/N]")) return;
          answered = true;
          void Promise.resolve(first?.()).then(() => terminal.write(`${answer}\n`));
        },
      },
    });
    try {
      const code = await child.exited;
      expect(answered).toBe(true);
      return { code, lines: linesOf(screen) };
    } finally {
      child.kill();
      child.terminal?.close();
    }
  };
  const write = async (...calls: Call[]): Promise<void> => {
    const batch = JSON.stringify({ id: "node.batch", input: { calls } });
    expect((await piped("action-invoke", batch)).code).toBe(0);
  };
  try {
    expect((await piped("init", "--bare")).code).toBe(0);
    await write(...added(nodes));
    if (on)
      expect(
        await asked("y", ["set", "sys.extension.core", "sys.f.trash.enabled", "true"]),
      ).toMatchObject({ code: 0 });
    await body({ piped, asked, write });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** The question `kb` asks before it deletes `ids`, and what it says it lacks. */
const lacks = "action node.purge requires approval; this call has none";
const question = (ids: readonly string[], answer: string): string[] => [
  `cli: Delete for good (node.purge) ${JSON.stringify({ ids })}`,
  lacks,
  `Approve this call? [y/N] ${answer}`,
];

test("rm says what became of a node where Trash is on", async () => {
  await inStore({ on: true, nodes: [...PLAN, { id: "n.empty", text: "" }] }, async ({ piped }) => {
    const moved = "moved to Trash: Old draft (4 nodes) · kb restore n.draft";
    expect(await piped("rm", "n.draft")).toEqual({ code: 0, lines: [moved] });
    for (const [id, line] of [
      ["n.empty", "deleted n.empty: it was empty"],
      ["n.draft", "already in Trash: Old draft · kb restore n.draft or kb rm --purge n.draft"],
      ["n.none", "nothing to delete: there is no node n.none"],
    ] as const)
      expect(await piped("rm", id)).toEqual({ code: 0, lines: [line] });
  });
}, 60_000);

test("rm --purge puts a node in Trash and deletes it for good only on a yes", async () => {
  const notes = { id: "n.notes", text: "Meeting notes on [[n.seeds]]" };
  await inStore({ on: true, nodes: PLAN }, async ({ piped, asked, write }) => {
    const stays = [
      `error [approval_required] ${lacks}`,
      "Old draft stays in Trash · kb restore n.draft",
    ];
    // Nobody to ask, and nothing that was there is lost; not with force either.
    for (const force of [[], ["--force"]])
      expect(await piped("rm", "--purge", ...force, "n.draft")).toEqual({ code: 1, lines: stays });
    expect((await piped("trash")).lines[0]).toBe("1 in Trash");
    const purge = ["rm", "--purge", "n.draft"];
    expect(await asked("n", purge)).toEqual({
      code: 1,
      lines: ["Old draft (4 nodes)", ...question(["n.draft"], "n"), ...stays],
    });
    await write(
      { action: "node.update", input: notes },
      { action: "node.update", input: { id: "n.plan", text: "Plan for spring, not [[n.draft]]" } },
    );
    expect(await asked("y", purge)).toEqual({
      code: 0,
      lines: [
        "Old draft (4 nodes)",
        "Still referred to by 2 nodes: Meeting notes on Seeds, Plan for spring, not Old draft",
        'They will show "deleted" where this was.',
        ...question(["n.draft"], "y"),
        "deleted for good: Old draft (4 nodes)",
      ],
    });
    expect((await piped("trash")).lines).toEqual(["Trash is empty"]);
    // What keeps nothing is gone at once: there is nothing to ask about.
    await write(...added([{ id: "n.empty", text: "" }]));
    expect(await piped("rm", "--purge", "n.empty")).toEqual({
      code: 0,
      lines: ["deleted n.empty: it was empty"],
    });
  });
}, 120_000);

test("trash empty deletes for good what it names, and nothing when that changed", async () => {
  const flag = { t: "ref", v: "sys.field" };
  const nodes: readonly Start[] = [
    { id: "n.garden", text: "Garden" },
    { id: "n.bed", text: "Bed", under: "n.garden" },
    { id: "n.list", text: "Old list" },
    { id: "n.new", text: "New list" },
    { id: "f.priority", text: "Priority", props: [{ field: "sys.f.type", value: flag }] },
    ...["n.1", "n.2"].map((id) => ({
      id,
      text: `${id} on [[n.bed|the bed]]`,
      props: [{ field: "f.priority", value: { t: "str", v: "high" } }],
    })),
  ];
  await inStore({ on: false, nodes }, async ({ piped, asked, write }) => {
    expect(await piped("trash", "empty")).toEqual({ code: 0, lines: ["Trash is empty"] });
    const inTrash = ["n.garden", "n.list", "f.priority"];
    await write(
      ...[...inTrash, "n.new"].map((id) => ({
        action: "node.update",
        input: { id, parent: "sys.trash" },
      })),
    );
    const longAgo = [{ field: "sys.f.trash.at", value: { t: "str", v: "2001-02-03" } }];
    const unsetProps = [{ field: "sys.f.trash.at" }];
    await write(
      ...inTrash.map((id) => ({
        action: "node.update",
        input: { id, unsetProps, setProps: longAgo },
      })),
    );
    const used = "Priority is used on 2 nodes. Take it off them first, or leave it in Trash.";
    expect(await piped("rm", "--purge", "f.priority")).toEqual({
      code: 1,
      lines: [`error [conflict] ${used}`, "Priority stays in Trash · kb restore f.priority"],
    });
    expect(await piped("trash", "empty", "--older-than", "20000d")).toEqual({
      code: 0,
      lines: ["nothing in Trash for more than 20000 days"],
    });
    expect((await piped("trash", "empty", "--older-than", "soon")).code).toBe(2);

    const shown = [
      "2 in Trash for more than 30 days: Garden (2 nodes), Old list (1 node)",
      `Priority stays: ${used}`,
      "Still referred to by 2 nodes: n.1 on the bed, n.2 on the bed",
      'They will show "deleted" where these were.',
    ];
    const empty = ["trash", "empty", "--older-than", "30d"];
    const seed = added([{ id: "n.seed", text: "Seed list", under: "n.bed" }]);
    const changed = await asked("y", empty, () => write(...seed));
    expect(changed).toEqual({
      code: 1,
      lines: [
        ...shown,
        ...question(["n.garden", "n.list"], "y"),
        "error [conflict] “Seed list” was added after you last saw it, so it was not deleted.",
        "Nothing was deleted · kb trash shows what is there now",
      ],
    });
    expect(await asked("y", empty)).toEqual({
      code: 0,
      lines: [
        shown[0]?.replace("2 nodes", "3 nodes") ?? "",
        ...shown.slice(1),
        ...question(["n.garden", "n.list"], "y"),
        "deleted for good: 2 (4 nodes)",
      ],
    });
    expect((await piped("trash")).lines[0]).toBe(
      "Trash is off in this store: a delete is final. 2 in Trash.",
    );
    expect(await asked("y", ["trash", "empty"])).toMatchObject({
      code: 0,
      lines: expect.arrayContaining([
        "1 in Trash: New list (1 node)",
        "deleted for good: 1 (1 node)",
      ]),
    });
    expect(await piped("trash", "empty")).toEqual({
      code: 1,
      lines: [
        `error [conflict] Priority stays: ${used}`,
        "Nothing was deleted · kb trash shows what is there now",
      ],
    });
  });
}, 120_000);
