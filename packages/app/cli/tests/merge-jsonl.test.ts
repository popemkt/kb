/**
 * The git merge driver, end to end through git itself.
 *
 * `mergeNodeSets` owns the resolution rules and is tested in @kb/model. What
 * is unproven until git runs it is the wiring: that `.gitattributes` selects
 * the driver, that git's `%O %A %B %P` reach it in that order, that the result
 * is read back from `%A`, and that the exit status is what marks the path
 * resolved or conflicted.
 *
 * Red case: swap `%A` and `%B` in the driver line below — the "their append"
 * case then loses their node.
 */
import {
  canonicalJsonl,
  currentLocalDate,
  formatDay,
  present,
  SYSTEM_IDS,
  trashProvenanceOf,
  type KbNode,
} from "@kb/model";
import { LOCK_IDS } from "@kb/locks";
import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { realpathSync } from "node:fs";
import { mkdtemp, rm, writeFile, readFile, mkdir, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Effect } from "effect";

/** What a clone registers: the wrapper, which runs the id-based driver when it can. */
const DRIVER = resolve(import.meta.dir, "../../../../bin/merge-jsonl");

function node(id: string, text: string, updatedAt = "2026-01-01T00:00:00.000Z"): KbNode {
  return {
    id,
    text,
    props: {},
    children: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt,
  };
}

let repo: string;

/**
 * The inherited environment without a single `GIT_*` variable.
 *
 * A test run launched from inside git — a pre-commit hook, `rebase --exec` —
 * inherits `GIT_DIR`, `GIT_INDEX_FILE` and friends, and a git that sees them
 * works on *that* repository instead of the scratch one: `git config` then
 * writes the driver line into the real clone's `.git/config`. So nothing of
 * git's own environment reaches the scratch git.
 */
function scrubbedEnv(): Record<string, string | undefined> {
  return Object.fromEntries(Object.entries(Bun.env).filter(([key]) => !key.startsWith("GIT_")));
}

/** The zone this run reads its day in: `bun test` sets its own, which a child process does not inherit. */
const TZ = new Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Run git in the scratch repo, in this run's zone, with `env` over the scrubbed environment. */
async function gitWith(
  env: Record<string, string>,
  ...args: string[]
): Promise<{ code: number; stderr: string; stdout: string }> {
  const proc = Bun.spawn(["git", ...args], {
    cwd: repo,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...scrubbedEnv(), GIT_CONFIG_NOSYSTEM: "1", HOME: repo, TZ, ...env },
  });
  const [stdout, stderr] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { code: await proc.exited, stderr, stdout };
}

const git = (...args: string[]) => gitWith({}, ...args);

const STORE = ".kb/nodes.jsonl";

async function writeStore(nodes: KbNode[]): Promise<void> {
  await writeFile(join(repo, STORE), canonicalJsonl(nodes));
}

async function readStore(): Promise<string> {
  return readFile(join(repo, STORE), "utf8");
}

/** A repo with the driver configured exactly as AGENTS.md documents. */
async function setUpRepo(): Promise<void> {
  await git("init", "-q", "-b", "main");
  await git("config", "user.email", "test@example.com");
  await git("config", "user.name", "Test");
  await git("config", "merge.kb-jsonl.name", "kb node store (three-way by node id)");
  await git("config", "merge.kb-jsonl.driver", `${DRIVER} %O %A %B %P`);
  await mkdir(join(repo, ".kb"), { recursive: true });
  await writeFile(join(repo, ".gitattributes"), `${STORE} merge=kb-jsonl\n`);
}

/** The day it is, as the driver reads it. */
const today = async (): Promise<string> => formatDay(await Effect.runPromise(currentLocalDate));

/** Commit `nodes` on a branch cut from `main`, then return to main. */
async function branchWith(name: string, nodes: KbNode[]): Promise<void> {
  await git("checkout", "-q", "-b", name, "main");
  await writeStore(nodes);
  await git("commit", "-qam", name);
  await git("checkout", "-q", "main");
}

describe("nodes.jsonl merge driver", () => {
  beforeEach(async () => {
    repo = await mkdtemp(join(tmpdir(), "kb-merge-"));
    await setUpRepo();
  });
  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  test("git's own environment never reaches the scratch repo", async () => {
    // What a hook or `rebase --exec` hands a test run: another repository.
    const decoy = await mkdtemp(join(tmpdir(), "kb-merge-decoy-"));
    const leaked = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"] as const;
    const saved = leaked.map((key) => [key, process.env[key]] as const);
    try {
      await gitWith({}, "init", "-q", "--bare", decoy);
      process.env.GIT_DIR = decoy;
      process.env.GIT_WORK_TREE = decoy;
      process.env.GIT_INDEX_FILE = join(decoy, "index");

      await git("config", "kb.guard", "scratch");
      const where = await git("rev-parse", "--absolute-git-dir");

      expect(realpathSync(where.stdout.trim())).toBe(realpathSync(join(repo, ".git")));
      expect(await readFile(join(decoy, "config"), "utf8")).not.toContain("guard");
    } finally {
      for (const [key, value] of saved) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await rm(decoy, { recursive: true, force: true });
    }
  });

  test("two branches each appending a node merge without a conflict", async () => {
    const base = node("01AAA", "a");
    await writeStore([base]);
    await git("add", "-A");
    await git("commit", "-qm", "base");

    await branchWith("theirs", [base, node("01THEIR", "from their branch")]);
    await writeStore([base, node("01OUR", "from our branch")]);
    await git("commit", "-qam", "ours");

    const merge = await git("merge", "--no-edit", "theirs");

    expect(merge.stderr).toBe("");
    expect(merge.code).toBe(0);
    const lines = (await readStore()).trimEnd().split("\n");
    expect(lines.map((l) => (JSON.parse(l) as KbNode).id)).toEqual(["01AAA", "01OUR", "01THEIR"]);
  });

  test("only their side changed: the merged file is their file, byte for byte", async () => {
    const base = [node("01AAA", "a"), node("01BBB", "b")];
    await writeStore(base);
    await git("add", "-A");
    await git("commit", "-qm", "base");

    const theirNodes = [node("01AAA", "a"), node("01BBB", "b, edited", "2026-02-01T00:00:00.000Z")];
    await branchWith("theirs", theirNodes);
    // Our side commits something else, so this is a real merge, not a fast-forward.
    await writeFile(join(repo, "unrelated.txt"), "ours\n");
    await git("add", "-A");
    await git("commit", "-qm", "ours");

    expect((await git("merge", "--no-edit", "theirs")).code).toBe(0);
    expect(await readStore()).toBe(canonicalJsonl(theirNodes));
  });

  test("their deletion of a node we did not touch is honoured", async () => {
    const base = [node("01AAA", "a"), node("01BBB", "b")];
    await writeStore(base);
    await git("add", "-A");
    await git("commit", "-qm", "base");

    await branchWith("theirs", [node("01AAA", "a")]);
    await writeStore([...base, node("01OUR", "ours")]);
    await git("commit", "-qam", "ours");

    expect((await git("merge", "--no-edit", "theirs")).code).toBe(0);
    const lines = (await readStore()).trimEnd().split("\n");
    expect(lines.map((l) => (JSON.parse(l) as KbNode).id)).toEqual(["01AAA", "01OUR"]);
  });

  test("both changed the same node: the newer updatedAt wins", async () => {
    await writeStore([node("01BBB", "b")]);
    await git("add", "-A");
    await git("commit", "-qm", "base");

    await branchWith("theirs", [node("01BBB", "theirs", "2026-02-01T00:00:00.000Z")]);
    await writeStore([node("01BBB", "ours", "2026-03-01T00:00:00.000Z")]);
    await git("commit", "-qam", "ours");

    expect((await git("merge", "--no-edit", "theirs")).code).toBe(0);
    expect((JSON.parse((await readStore()).trim()) as KbNode).text).toBe("ours");
  });

  test("rebasing a prop edit over a re-rank preserves every written rank", async () => {
    const long = "zzzzzzzzzyhhhhhhhhhhhhhhhhhhhh";
    const base = ["a", "b", "c"].map((id) => ({ ...node(id, id), order: long }));
    await writeStore(base);
    await git("add", "-A");
    await git("commit", "-qm", "base");

    await git("checkout", "-q", "-b", "edit");
    await writeStore(
      base.map((n) =>
        n.id === "a"
          ? {
              ...n,
              props: { status: [{ t: "str" as const, v: "edited" }] },
              updatedAt: "2026-02-01T00:00:00.000Z",
            }
          : n,
      ),
    );
    await git("commit", "-qam", "edit props");
    await git("checkout", "-q", "main");
    await writeStore(base.map((n, index) => ({ ...n, order: ["zkk", "zpp", "zuu"][index] })));
    await git("commit", "-qam", "re-rank");
    await git("checkout", "-q", "edit");

    const rebase = await git("rebase", "main");
    expect(rebase.code).toBe(0);
    const merged = (await readStore())
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line) as KbNode);
    expect(merged.map((n) => n.order)).toEqual(["zkk", "zpp", "zuu"]);
    expect(merged[0]?.props.status).toEqual([{ t: "str", v: "edited" }]);
  });

  test("without bun, the wrapper falls back to git's text merge and says why", async () => {
    const base = node("01AAA", "a");
    await writeStore([base]);
    await git("add", "-A");
    await git("commit", "-qm", "base");
    await branchWith("theirs", [base, node("01THEIR", "from their branch")]);
    await writeStore([base, node("01OUR", "from our branch")]);
    await git("commit", "-qam", "ours");

    // A PATH that has git and the POSIX tools but no bun.
    const bin = join(repo, ".no-bun-bin");
    await mkdir(bin);
    await symlink(realpathSync(present(Bun.which("git"), "git on PATH")), join(bin, "git"));
    const merge = await gitWith({ PATH: `${bin}:/usr/bin:/bin` }, "merge", "--no-edit", "theirs");

    expect(merge.code).not.toBe(0);
    expect(merge.stderr).toContain("bun is not on PATH; fell back to a text merge");
    // Git's text merge ran over the same three files: both appends are there.
    const body = await readStore();
    expect(body).toContain("01OUR");
    expect(body).toContain("01THEIR");
  });

  test("a store the driver cannot read is text-merged by the driver itself", async () => {
    // A base that is not a node store: the id-based merge refuses it, and the
    // driver runs git's text merge rather than leave %A as our side alone —
    // which is what a repository that registers `kb merge-jsonl` directly,
    // with no wrapper, relies on.
    await writeFile(join(repo, STORE), "not json\n");
    await git("add", "-A");
    await git("commit", "-qm", "base");
    await git("checkout", "-q", "-b", "theirs", "main");
    await writeFile(join(repo, STORE), "not json\ntheirs\n");
    await git("commit", "-qam", "theirs");
    await git("checkout", "-q", "main");
    await writeFile(join(repo, STORE), "ours\nnot json\n");
    await git("commit", "-qam", "ours");

    const merge = await git("merge", "--no-edit", "theirs");

    expect(merge.code).not.toBe(0);
    expect(merge.stderr).toContain("is not a valid node store");
    expect(merge.stderr).toContain("fell back to a text merge");
    expect(merge.stderr).not.toContain("the kb driver did not finish");
    expect(await readStore()).toBe("ours\nnot json\ntheirs\n");
  });

  test("a driver that crashes is never read as a conflict it wrote", async () => {
    const base = node("01AAA", "a");
    await writeStore([base]);
    await git("add", "-A");
    await git("commit", "-qm", "base");
    await branchWith("theirs", [base, node("01THEIR", "from their branch")]);
    await writeStore([base, node("01OUR", "from our branch")]);
    await git("commit", "-qam", "ours");

    // A bun that dies the way an uncaught error or a failed import does:
    // exit 1, nothing written to %A.
    const bin = join(repo, ".crashing-bun-bin");
    await mkdir(bin);
    // The PATH holds only what the merge runs, linked from wherever this
    // machine keeps it (on NixOS, /usr/bin and /bin hold almost nothing),
    // so the real bun is not on it.
    for (const tool of ["git", "dirname", "bash", "readlink"]) {
      await symlink(realpathSync(present(Bun.which(tool), `${tool} on PATH`)), join(bin, tool));
    }
    await writeFile(join(bin, "bun"), "#!/bin/sh\necho 'error: boom' >&2\nexit 1\n", {
      mode: 0o755,
    });
    const merge = await gitWith({ PATH: bin }, "merge", "--no-edit", "theirs");

    expect(merge.code).not.toBe(0);
    expect(merge.stderr).toContain("the kb driver did not finish the merge (exit 1)");
    // Their side survived: git's text merge ran over the same three files.
    const body = await readStore();
    expect(body).toContain("01OUR");
    expect(body).toContain("01THEIR");
  });

  test("a deletion racing an edit stops the merge and names the node", async () => {
    await writeStore([node("01BBB", "b")]);
    await git("add", "-A");
    await git("commit", "-qm", "base");

    await branchWith("theirs", [node("01BBB", "theirs", "2026-02-01T00:00:00.000Z")]);
    await writeStore([]);
    await git("commit", "-qam", "ours");

    const merge = await git("merge", "--no-edit", "theirs");

    expect(merge.code).not.toBe(0);
    expect(merge.stderr).toContain("01BBB: deleted-and-modified");
    // Whatever git leaves in the worktree still loads as a node store.
    const body = await readStore();
    for (const line of body.trimEnd().split("\n").filter(Boolean)) {
      expect(() => JSON.parse(line)).not.toThrow();
    }
  });

  test("what a branch put in Trash is there since the day git merges it", async () => {
    const trash: KbNode = { ...node(SYSTEM_IDS.trash, "Trash"), order: "t" };
    const plan: KbNode = { ...node("01PLAN", "Plan"), order: "c", children: ["01STEP"] };
    const step: KbNode = { ...node("01STEP", "Step"), order: "i" };
    const note: KbNode = { ...node("01NOTE", "Note"), order: "m" };
    await writeStore([trash, plan, step, note]);
    await git("add", "-A");
    await git("commit", "-qm", "base");

    // Put in Trash long ago, on a branch that is merged only now.
    await branchWith("theirs", [
      { ...trash, children: [plan.id] },
      {
        ...plan,
        props: {
          [SYSTEM_IDS.trashAtField]: [{ t: "str", v: "2020-01-01" }],
          [SYSTEM_IDS.trashRankField]: [{ t: "str", v: "c" }],
        },
      },
      step,
      note,
    ]);
    await writeStore([trash, plan, step, { ...note, text: "Note, edited" }]);
    await git("commit", "-qam", "ours");

    const before = await today();
    const merge = await git("merge", "--no-edit", "theirs");
    const after = await today();

    expect(merge.stderr).toBe("");
    expect(merge.code).toBe(0);
    const merged = (await readStore())
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line) as KbNode);
    const byId = new Map(merged.map((n) => [n.id, n]));
    expect(byId.get(SYSTEM_IDS.trash)?.children).toEqual([plan.id]);
    expect(byId.get(plan.id)?.children).toEqual([step.id]);
    expect(byId.get(note.id)?.text).toBe("Note, edited");
    // The day it was when git ran the driver: one of the two read around it.
    expect([before, after]).toContain(trashProvenanceOf(byId.get(plan.id))?.at ?? "");
  });

  test("two conflict kinds on one id count as one node needing a decision", async () => {
    const base = { ...node("01BBB", "b"), order: "m" };
    await writeStore([base]);
    await git("add", "-A");
    await git("commit", "-qm", "base");

    await branchWith("theirs", [{ ...base, order: "p", text: "theirs" }]);
    await writeStore([{ ...base, order: "n", text: "ours" }]);
    await git("commit", "-qam", "ours");

    const merge = await git("merge", "--no-edit", "theirs");
    expect(merge.code).toBe(1);
    expect(merge.stderr).toContain("1 node(s) need a decision");
    expect(merge.stderr).toContain("01BBB: modified-both-same-stamp");
    expect(merge.stderr).toContain("01BBB: modified-both-position");
  });

  test("locked nodes merge cleanly for one-sided history edits and conflict when both sides edit", async () => {
    const ext: KbNode = {
      ...node("sys.extension.kitty", "Kitty"),
      props: {},
    };
    const exp: KbNode = {
      ...node("01EXP", "Lunch"),
      props: {
        [LOCK_IDS.lockField]: [
          {
            t: "str",
            v: JSON.stringify({ holder: "sys.extension.kitty", parts: ["node"] }),
          },
        ],
      },
    };
    await writeStore([ext, exp]);
    await git("add", "-A");
    await git("commit", "-qm", "base");

    // One-sided edit (e.g., holder ran on another device) merges cleanly because git merge
    // is file-level with no runtime call-chain provenance (DESIGN.md → Locks).
    await branchWith("theirs-clean", [
      ext,
      { ...exp, text: "Team lunch", updatedAt: "2026-02-01T00:00:00.000Z" },
    ]);
    const clean = await git("merge", "--no-edit", "theirs-clean");
    expect(clean.code).toBe(0);
    expect(await readStore()).toContain("Team lunch");

    // Two-sided conflicting edit to a locked node stops with a conflict for a human decision.
    await branchWith("theirs-conflict", [
      ext,
      { ...exp, text: "Theirs edit", updatedAt: "2026-03-01T00:00:00.000Z" },
    ]);
    await writeStore([ext, { ...exp, text: "Ours edit", updatedAt: "2026-03-01T00:00:00.000Z" }]);
    await git("commit", "-qam", "ours-conflict");
    const conflicted = await git("merge", "--no-edit", "theirs-conflict");
    expect(conflicted.code).toBe(1);
    expect(conflicted.stderr).toContain("01EXP: modified-both-same-stamp");
  });

  test("falls back to a text merge and preserves an unreadable lock record", async () => {
    const unknown = '{"holder":"people","parts":["future"]}';
    const base: KbNode = {
      ...node("01FUT", "Original"),
      props: { [LOCK_IDS.lockField]: [{ t: "str", v: unknown }] },
    };
    await writeStore([base]);
    await git("add", "-A");
    await git("commit", "-qm", "base");

    await branchWith("theirs-future", [
      { ...base, text: "Edited on theirs", updatedAt: "2026-02-01T00:00:00.000Z" },
    ]);
    await writeStore([base, node("01OURS", "Ours")]);
    await git("commit", "-qam", "ours");

    const merge = await git("merge", "--no-edit", "theirs-future");
    expect(merge.code).toBe(1);
    expect(merge.stderr).toContain("01FUT");
    const contents = await readStore();
    expect(contents).toContain('\\"future\\"');
  });

  test("a release racing a newly added declaration stays protected and reports a conflict", async () => {
    const root: KbNode = {
      ...node(SYSTEM_IDS.extensionsRoot, "Extensions"),
      children: ["sys.extension.kitty"],
    };
    const plainExt = node("sys.extension.kitty", "Kitty");
    const declared: KbNode = {
      ...plainExt,
      props: {
        [LOCK_IDS.extensionLocksField]: [
          {
            t: "str",
            v: JSON.stringify({ tags: { "sys.tag.kitty.expense": { parts: ["node"] } } }),
          },
        ],
      },
      updatedAt: "2026-02-01T00:00:00.000Z",
    };
    const released: KbNode = {
      ...declared,
      props: {
        ...declared.props,
        [LOCK_IDS.extensionLockReleaseField]: [
          { t: "str", v: JSON.stringify({ at: "2026-02-02T00:00:00.000Z", count: 1 }) },
        ],
      },
      updatedAt: "2026-02-02T00:00:00.000Z",
    };
    await writeStore([root, plainExt]);
    await git("add", "-A");
    await git("commit", "-qm", "base");

    await branchWith("theirs-release", [root, released]);
    await writeStore([root, declared]);
    await git("commit", "-qam", "ours-declare");

    const merge = await git("merge", "--no-edit", "theirs-release");
    expect(merge.code).toBe(1);
    expect(merge.stderr).toContain("sys.extension.kitty: modified-both-lock");
    const merged = (await readStore())
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line) as KbNode);
    const ext = merged.find((n) => n.id === "sys.extension.kitty");
    expect(ext?.props[LOCK_IDS.extensionLocksField]).toBeDefined();
    expect(ext?.props[LOCK_IDS.extensionLockReleaseField]).toBeUndefined();
  });
});
