import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { atTerminal } from "./terminal.ts";
import { KB_SOURCE_BIN } from "@kb/test-kit";

describe("kb lock and kb unlock", () => {
  let fixtures: string;
  let root: string;
  beforeAll(async () => {
    fixtures = await mkdtemp(join(tmpdir(), "kb-cli-locks-"));
    root = join(fixtures, "plain");
    await setupTask();
    await cp(root, join(fixtures, "locked"), { recursive: true });
    root = join(fixtures, "locked");
    await lockTask();
  }, 30000);
  afterAll(async () => {
    await rm(fixtures, { recursive: true, force: true });
  });
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "kb-cli-locks-"));
  });
  const copyTask = (name = "locked") => cp(join(fixtures, name), root, { recursive: true });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function kb(args: string[]) {
    const child = Bun.spawn([KB_SOURCE_BIN, "--root", root, ...args], {
      detached: true,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: process.env,
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { exitCode, stdout, stderr };
  }

  async function setupTask() {
    expect((await kb(["init", "--bare"])).exitCode).toBe(0);
    expect((await kb(["add", "Task", "--id", "n.task"])).exitCode).toBe(0);
    expect((await kb(["field", "define", "amount"])).exitCode).toBe(0);
    expect((await kb(["set", "n.task", "amount", "5"])).exitCode).toBe(0);
    expect((await kb(["add", "Child", "--id", "n.child", "--parent", "n.task"])).exitCode).toBe(0);
  }
  async function lockTask() {
    const locked = await kb([
      "lock",
      "n.task",
      "--part",
      "node",
      "--part",
      "values",
      "--field",
      "amount",
    ]);
    expect(locked.exitCode).toBe(0);
    expect(locked.stdout).toContain("locked n.task");
    expect(locked.stdout).toContain("by people");
  }

  test("get shows the held parts and fields", async () => {
    await copyTask();

    const shown = await kb(["get", "n.task", "--depth", "0"]);
    expect(shown.exitCode).toBe(0);
    expect(shown.stdout).toContain("[locked:");
    expect(shown.stdout).toContain("values");
    expect(shown.stdout).toContain("by people");

    const json = JSON.parse((await kb(["--json", "get", "n.task", "--depth", "0"])).stdout);
    expect(json.output.node.locks).toEqual([
      expect.objectContaining({
        holder: "people",
        by: "people",
        parts: ["node", "values"],
        fields: [expect.any(String)],
      }),
    ]);
  });

  test("the locked value, place and deletion are refused", async () => {
    await copyTask();
    const setRefused = await kb(["--json", "set", "n.task", "amount", "9"]);
    expect(setRefused.exitCode).toBe(1);
    expect(JSON.parse(setRefused.stdout)).toMatchObject({ status: "failed", code: "forbidden" });
    expect(JSON.parse(setRefused.stdout).message).toContain("kb unlock n.task");
    const mvRefused = await kb(["--json", "mv", "n.task", "--root-parent"]);
    expect(mvRefused.exitCode).toBe(1);
    expect(JSON.parse(mvRefused.stdout)).toMatchObject({
      status: "failed",
      code: "forbidden",
      details: expect.objectContaining({ rule: "kept", part: "place" }),
    });
    const rmRefused = await kb(["--json", "rm", "n.task"]);
    expect(rmRefused.exitCode).toBe(1);
    expect(JSON.parse(rmRefused.stdout)).toMatchObject({
      status: "failed",
      code: "forbidden",
      details: expect.objectContaining({ rule: "kept", part: "delete" }),
    });
  });
  test("unlocking a field leaves the node part locked", async () => {
    await copyTask();
    const unlockPart = await kb(["unlock", "n.task", "--part", "values", "--field", "amount"]);
    expect(unlockPart.exitCode).toBe(0);
    expect((await kb(["set", "n.task", "amount", "9"])).exitCode).toBe(0);
    expect((await kb(["--json", "mv", "n.task", "--root-parent"])).exitCode).toBe(1);
  });
  test("unlocking the whole node releases every part", async () => {
    await copyTask();
    const unlockAll = await kb(["unlock", "n.task"]);
    expect(unlockAll.exitCode).toBe(0);
    expect(unlockAll.stdout).toContain("unlocked n.task");
    expect((await kb(["mv", "n.task", "--root-parent"])).exitCode).toBe(0);
    const after = await kb(["get", "n.task", "--depth", "0"]);
    expect(after.stdout).not.toContain("[locked:");
  });

  test("system nodes refuse locks without suggesting force", async () => {
    await copyTask("plain");
    const result = await kb(["--json", "lock", "sys.trash"]);
    expect(JSON.parse(result.stdout)).toMatchObject({ status: "failed", code: "forbidden" });
    expect(JSON.parse(result.stdout).message).not.toContain("force");
  });

  test("a lock can be named by field alone (values part)", async () => {
    await copyTask("plain");
    const locked = await kb(["lock", "n.task", "--field", "amount"]);
    expect(locked.exitCode).toBe(0);
    const shown = JSON.parse((await kb(["--json", "get", "n.task", "--depth", "0"])).stdout);
    expect(shown.output.node.locks[0].parts).toEqual(["values"]);
  });
  test("contradictory fields and unknown parts are input errors", async () => {
    await copyTask("plain");
    const contradiction = await kb([
      "--json",
      "lock",
      "n.task",
      "--part",
      "node",
      "--field",
      "amount",
    ]);
    expect(JSON.parse(contradiction.stdout)).toMatchObject({
      status: "failed",
      code: "invalid_input",
    });
    const bad = await kb(["--json", "lock", "n.task", "--part", "everything"]);
    expect(bad.exitCode).toBe(2);
    expect(JSON.parse(bad.stdout)).toMatchObject({ status: "failed", code: "invalid_input" });
  });

  test("removing a linked extension names the folder to unlink and leaves its file alone", async () => {
    await copyTask("plain");
    const folder = join(root, "shared folder");
    await mkdir(folder);
    await writeFile(join(folder, "shared.ts"), "export default {};\n");
    expect((await kb(["ext", "link", folder, "--scope", "local"])).exitCode).toBe(0);
    const args = ["ext", "remove", "shared"];
    const result = await atTerminal(root, process.env, "y", [...args, "--delete"]);
    expect(result.code).toBe(0);
    const text = result.lines.join(" ");
    expect(text.match(/kb ext unlink "[^"]+shared folder" --scope local/g)).toHaveLength(2);
    expect(text).not.toContain("delete it");
    expect(text).not.toContain("Local file");
    expect((await kb(["ext", "unlink", folder, "--scope", "local"])).exitCode).toBe(0);
    expect(await readFile(join(folder, "shared.ts"), "utf8")).toBe("export default {};\n");
  });

  test("release and adopt ask at the terminal after showing the preview", async () => {
    await copyTask("plain");
    const extDir = join(root, ".kb", "extensions");
    await mkdir(extDir, { recursive: true });
    await writeFile(join(extDir, "kitty.ts"), "export default {};\n");
    await writeFile(
      join(extDir, "kitty.manifest.json"),
      JSON.stringify({
        description: "Kitty CLI fixture",
        locks: {
          tags: {
            "sys.tag.kitty.expense": { parts: ["node", "values"] },
            "sys.tag.kitty.legacy": { parts: ["node"] },
          },
        },
      }),
    );
    expect((await kb(["get", "n.task", "--depth", "0"])).exitCode).toBe(0);
    // Narrow the manifest (drop legacy tag and values part on expense).
    await writeFile(
      join(extDir, "kitty.manifest.json"),
      JSON.stringify({
        description: "Kitty CLI fixture narrower",
        locks: { tags: { "sys.tag.kitty.expense": { parts: ["node"] } } },
      }),
    );
    const opened = await kb(["get", "n.task", "--depth", "0"]);
    expect(opened.stderr).not.toContain("retains stored protection");
    const list = await kb(["ext", "list"]);
    expect(list.stdout).toContain("kb ext release kitty --dropped");
    const release = ["ext", "release", "kitty"];
    const adopt = ["ext", "adopt", "kitty"];
    const ask = (answer: string, args: string[], first?: () => Promise<unknown>) =>
      atTerminal(root, process.env, answer, args, first);
    const uninstall = ["ext", "remove", "kitty"];
    expect((await kb(uninstall)).stderr).toContain("stays protected");
    const deletion = [...uninstall, "--delete"];
    expect((await kb(deletion)).exitCode).toBe(1);
    expect((await kb([...deletion, "--release"])).exitCode).not.toBe(0);
    const refused = await ask("n", deletion);
    expect(refused.code).toBe(1);
    expect(refused.lines.join(" ")).toMatch(
      /Delete for good.*Local file .*kitty\.ts.*excludes saved query files.*newer backups.*own screens.*Delete 1 node for good for kitty\? \[y\/N\]/,
    );
    expect(refused.lines.at(-1)).toContain("Nothing was deleted");
    const conflict = await ask("y", deletion, () => kb(["add", "new note"]));
    expect(conflict.code).toBe(1);
    expect(conflict.lines.join(" ")).toContain("Review the new preview");
    const piped = await kb(["--json", ...release]);
    expect(piped.exitCode).toBe(1);
    expect(JSON.parse(piped.stdout)).toMatchObject({ code: "approval_required" });
    const dropped = await ask("y", [...release, "--dropped"]);
    expect(dropped.code).toBe(0);
    const shown = dropped.lines.join("\n");
    expect(shown).toMatch(/sys.tag.kitty.legacy[^]*may not understand[^]*Approve this call/);
    expect((await kb(["ext", "list"])).stdout).not.toContain("kb ext release kitty --dropped");
    const declined = await ask("n", release);
    expect(declined.code).toBe(1);
    expect(declined.lines.join(" ")).toContain("sys.tag.kitty.expense");
    expect(declined.lines.at(-1)).toContain("Nothing was released");
    expect((await ask("y", release)).code).toBe(0);
    expect((await kb(adopt)).exitCode).toBe(1);
    const changed = await ask("y", adopt, () => kb(["add", "Meanwhile"]));
    expect(changed.code).toBe(1);
    expect(changed.lines.join(" ")).toContain("conflict");
    const accepted = await ask("y", adopt);
    expect(accepted.code).toBe(0);
    expect(accepted.lines.join(" ")).toMatch(
      /changed, 0 new, about 0 no longer covered[^]*Approve this call/,
    );
    expect(accepted.lines.at(-1)).toContain("protection holds again");
    const free = await ask("y", [...uninstall, "--release"]);
    expect(free.code).toBe(0);
    expect(free.lines.join(" ")).toContain("may not understand");
    const removed = await ask("y", deletion);
    expect(removed.code).toBe(0);
    expect(removed.lines.join(" ")).toMatch(
      /Removed data for kitty.*Local file .*kitty\.ts.*Backup .*kb store restore/,
    );
    expect(removed.lines.join(" ")).not.toContain("Uninstalled kitty");
  }, 60_000);
});
