import { expect, test } from "bun:test";
import {
  KB_LAUNCH_FLAGS,
  kbCommand,
  kbLaunchError,
  UNSAFE_KB_LAUNCH,
  type KbLaunch,
} from "../src/index.ts";

const SCRIPT: KbLaunch = {
  runtime: "/bin/bun",
  execArgv: KB_LAUNCH_FLAGS,
  entry: "/pkg/cli.js",
  compiled: false,
  packageRoot: null,
};
const PROGRAM: KbLaunch = {
  ...SCRIPT,
  entry: "/$bunfs/root/main.ts",
  compiled: true,
  packageRoot: "/pkg",
};

test("KB launch policy accepts only the exact published flags, in either order", () => {
  for (const launch of [SCRIPT, PROGRAM]) {
    expect(kbLaunchError(launch)).toBeNull();
    expect(kbLaunchError({ ...launch, execArgv: KB_LAUNCH_FLAGS.toReversed() })).toBeNull();
    for (const execArgv of [
      [],
      KB_LAUNCH_FLAGS.slice(1),
      KB_LAUNCH_FLAGS.slice(0, 1),
      [...KB_LAUNCH_FLAGS, "--preload=evil.ts"],
      [...KB_LAUNCH_FLAGS, "--env-file=evil"],
      [...KB_LAUNCH_FLAGS, "--config=evil.toml"],
    ])
      expect(kbLaunchError({ ...launch, execArgv })).toContain("unsafe Bun launch");
  }
  expect(UNSAFE_KB_LAUNCH).toBe(78);
});

test("a compiled kb says when nothing names its package", () => {
  expect(kbLaunchError({ ...PROGRAM, packageRoot: null })).toContain("KB_PKG_ROOT");
});

test("a kb starts itself again as it was started", () => {
  expect(kbCommand(SCRIPT)).toEqual(["/bin/bun", ...KB_LAUNCH_FLAGS, "/pkg/cli.js"]);
  expect(kbCommand(PROGRAM)).toEqual(["/bin/bun", "--aot-program-file", "/pkg/kb.aot"]);
});
