import { join, resolve } from "node:path";
import text from "./kb-launch-flags.txt" with { type: "text" };

/** What Bun gets for kb: from every launcher of its JavaScript, and compiled into the program. */
export const KB_LAUNCH_FLAGS: readonly string[] = Object.freeze(
  text
    .trim()
    .split("\n")
    .map((line) => line.trim()),
);

/** kb's CLI as a package may hold it: compiled to machine code (`bin/build-cli --program`). */
const KB_PROGRAM = "kb.aot";

export const UNSAFE_KB_LAUNCH = 78;

/** How a kb process was started. */
export interface KbLaunch {
  readonly runtime: string;
  readonly execArgv: readonly string[];
  /** The module it was started with; null when the runtime names none. */
  readonly entry: string | null;
  /** Whether it is the compiled program, which has its flags from its build. */
  readonly compiled: boolean;
  /** The package it runs from, which the package's launcher names in `KB_PKG_ROOT`; null in a checkout. */
  readonly packageRoot: string | null;
}

/** How this process was started. */
export function thisLaunch(): KbLaunch {
  // oxlint-disable-next-line node/no-process-env -- the install layout's single env read
  const { KB_PKG_ROOT: root } = process.env;
  return {
    runtime: process.execPath,
    execArgv: process.execArgv,
    entry: process.argv[1] ?? null,
    compiled: Bun.isStandaloneExecutable,
    packageRoot: root === undefined || root === "" ? null : resolve(root),
  };
}

/**
 * Why kb must not run as it was started, or null. Extra startup arguments
 * could override config or execute a preload, so the contract is exact.
 */
export function kbLaunchError(launch: KbLaunch): string | null {
  const actual = launch.execArgv.toSorted();
  const expected = KB_LAUNCH_FLAGS.toSorted();
  if (
    actual.length !== expected.length ||
    !actual.every((argument, index) => argument === expected[index])
  ) {
    return `kb: unsafe Bun launch; use kb's launcher or pass exactly ${KB_LAUNCH_FLAGS.join(" ")} before cli.js. Repository .env and bunfig.toml must not configure kb.`;
  }
  return launch.compiled && launch.packageRoot === null
    ? `kb: ${KB_PROGRAM} runs from its package; use the package's kb, which names the package in KB_PKG_ROOT.`
    : null;
}

/**
 * The command that starts the same kb again, before kb's own arguments. The
 * program's flag is also in its package's `launch-flags` (`bin/build-cli`),
 * for the launchers, which run before kb does; the startup contract starts a
 * kb both ways, so neither can move alone.
 */
export function kbCommand(launch: KbLaunch): readonly [string, ...string[]] {
  if (launch.compiled && launch.packageRoot !== null) {
    return [launch.runtime, "--aot-program-file", join(launch.packageRoot, KB_PROGRAM)];
  }
  return [launch.runtime, ...KB_LAUNCH_FLAGS, ...(launch.entry === null ? [] : [launch.entry])];
}
