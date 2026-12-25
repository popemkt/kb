/**
 * What a command prints is written whole, however slowly it is read, and a
 * command whose output can no longer be written says so and ends (DESIGN.md
 * → Surfaces → CLI): quietly, as SIGPIPE ends a program, when its reader
 * closed, and with one line and exit 1 for anything else.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KB_SOURCE_BIN, extensionModule, writeTrustedExtension } from "@kb/test-kit";

let root: string;
const originalHome = process.env.KB_HOME;
const originalData = process.env.KB_DATA;
const payload = "graph-λ\n".repeat(400_000);
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "kb-output-drain-"));
  process.env.KB_HOME = join(root, "home");
  process.env.KB_DATA = join(root, "data");
  await writeTrustedExtension(
    root,
    "output.ts",
    extensionModule("output", {
      actions: `[{id:"receipt",title:"Large receipt",description:"Pipe regression",mode:{kind:"read"},inputSchema:{parse:x=>x},outputSchema:{parse:x=>x},handler:async()=>${JSON.stringify(payload)}}]`,
    }),
  );
});
afterAll(async () => {
  if (originalHome === undefined) delete process.env.KB_HOME;
  else process.env.KB_HOME = originalHome;
  if (originalData === undefined) delete process.env.KB_DATA;
  else process.env.KB_DATA = originalData;
  await rm(root, { recursive: true, force: true });
});

async function capture(args: string[], slow: boolean) {
  const child = Bun.spawn([KB_SOURCE_BIN, "--root", root, "--governance", "off", ...args], {
    env: { ...process.env, KB_HOME: join(root, "home"), KB_DATA: join(root, "data") },
    stdin: args.at(-1) === "-" ? new Blob([JSON.stringify({ id: payload, input: {} })]) : "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  // Deliberately leave both OS pipes unread until the producer has filled them.
  if (slow) await Bun.sleep(1000);
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { out, err, code };
}

for (const [name, args, code] of [
  ["multi-MB receipt", ["--json", "action-invoke", '{"id":"ext.output.receipt","input":{}}'], 0],
  ["multi-MB JSON error", ["--json", "action-invoke", "-"], 1],
  ["multi-MB stderr error", ["action-invoke", "-"], 1],
] as const) {
  test(`slow reader receives byte-exact ${name}`, async () => {
    const fast = await capture([...args], false);
    const slow = await capture([...args], true);
    expect(fast.code).toBe(code);
    expect(slow.code).toBe(code);
    expect(Math.max(Buffer.byteLength(fast.out), Buffer.byteLength(fast.err))).toBeGreaterThan(
      3_000_000,
    );
    if (name === "multi-MB receipt") expect(JSON.parse(fast.out).output).toBe(payload);
    expect(slow.out).toBe(fast.out);
    expect(slow.err).toBe(fast.err);
  }, 30_000);
}

/** Run `line` in bash with `$KB` a kb over the root, and `$1…` the arguments. */
async function shell(line: string, ...args: string[]) {
  const child = Bun.spawn(
    ["bash", "-c", `KB="${KB_SOURCE_BIN} --root ${root} --governance off"; ${line}`, "-", ...args],
    {
      env: { ...process.env, KB_HOME: join(root, "home"), KB_DATA: join(root, "data") },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { out, err, code };
}

const RECEIPT = '{"id":"ext.output.receipt","input":{}}';

test("a reader that has enough ends the command quietly, as SIGPIPE does", async () => {
  const some = await shell(
    '$KB --json action-invoke "$1" | head -n 1; exit "${PIPESTATUS[0]}"',
    RECEIPT,
  );
  expect(some).toEqual({ out: "{\n", err: "", code: 141 });
  // Asked before the command table loads, and by commander itself.
  for (const flag of ["--version", "--help"]) {
    const none = await shell('$KB "$1" | true; exit "${PIPESTATUS[0]}"', flag);
    expect({ flag, ...none }).toEqual({ flag, out: "", err: "", code: 141 });
  }
});

test("output that cannot be written is one line, and exit 1", async () => {
  // A descriptor open for reading alone refuses every write, as a full disk does.
  for (const args of [["--json", "action-invoke", RECEIPT], ["--version"], ["--help"]]) {
    const { err, code } = await shell('$KB "$@" 1</dev/null', ...args);
    expect({ args, code }).toEqual({ args, code: 1 });
    expect(err).toMatch(/^kb: cannot write its output: [^\n]+\n$/);
  }
  // Nowhere to say why either: it still ends, with 1.
  expect(await shell("$KB --version 1</dev/null 2</dev/null")).toEqual({
    out: "",
    err: "",
    code: 1,
  });
});

test("a command goes on when what read its errors is gone", async () => {
  const { err, code } = await shell("$KB no-such-command");
  expect(err).not.toBe("");
  expect(
    await shell('$KB no-such-command 2>&1 >/dev/null | true; exit "${PIPESTATUS[0]}"'),
  ).toEqual({ out: "", err: "", code });
});
