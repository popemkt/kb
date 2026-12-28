import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KB_SOURCE_BIN } from "@kb/test-kit";

describe("kb lock and kb unlock", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "kb-cli-locks-"));
  });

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

  test("locks a node in part, shows its state where kb shows a node, refuses edits, and unlocks", async () => {
    expect((await kb(["init", "--bare"])).exitCode).toBe(0);
    expect((await kb(["add", "Task", "--id", "n.task"])).exitCode).toBe(0);
    expect((await kb(["field", "define", "amount"])).exitCode).toBe(0);
    expect((await kb(["set", "n.task", "amount", "5"])).exitCode).toBe(0);
    expect((await kb(["add", "Child", "--id", "n.child", "--parent", "n.task"])).exitCode).toBe(0);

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

    // The locked values of amount and the node's place and deletion are refused.
    const setRefused = await kb(["--json", "set", "n.task", "amount", "9"]);
    expect(setRefused.exitCode).toBe(1);
    expect(JSON.parse(setRefused.stdout)).toMatchObject({ status: "failed", code: "forbidden" });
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

    // Unlocking only the values part leaves the node part locked.
    const unlockPart = await kb(["unlock", "n.task", "--part", "values", "--field", "amount"]);
    expect(unlockPart.exitCode).toBe(0);
    expect((await kb(["set", "n.task", "amount", "9"])).exitCode).toBe(0);
    expect((await kb(["--json", "mv", "n.task", "--root-parent"])).exitCode).toBe(1);
    const unlockAll = await kb(["unlock", "n.task"]);
    expect(unlockAll.exitCode).toBe(0);
    expect(unlockAll.stdout).toContain("unlocked n.task");
    expect((await kb(["mv", "n.task", "--root-parent"])).exitCode).toBe(0);
    const after = await kb(["get", "n.task", "--depth", "0"]);
    expect(after.stdout).not.toContain("[locked:");
  });

  test("a lock can be named by field alone (values part) and unknown parts are a usage error", async () => {
    expect((await kb(["init", "--bare"])).exitCode).toBe(0);
    expect((await kb(["add", "Task", "--id", "n.task"])).exitCode).toBe(0);
    expect((await kb(["field", "define", "amount"])).exitCode).toBe(0);
    const locked = await kb(["lock", "n.task", "--field", "amount"]);
    expect(locked.exitCode).toBe(0);
    const shown = JSON.parse((await kb(["--json", "get", "n.task", "--depth", "0"])).stdout);
    expect(shown.output.node.locks[0].parts).toEqual(["values"]);
    const bad = await kb(["--json", "lock", "n.task", "--part", "everything"]);
    expect(bad.exitCode).toBe(2);
    expect(JSON.parse(bad.stdout)).toMatchObject({ status: "failed", code: "invalid_input" });
  });
});
