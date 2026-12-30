import { expect } from "bun:test";
import { KB_SOURCE_BIN } from "@kb/test-kit";

/** What a command left on the screen, or on stdout where it had no screen. */
export interface Said {
  readonly code: number;
  readonly lines: readonly string[];
}

/** The lines of what was printed. A refusal's details, the JSON under its line, are the action's and not what is held here. */
export const linesOf = (text: string): string[] =>
  text
    .replaceAll("\r\n", "\n")
    .replaceAll(/^\{\n[^]*?^\}\n/gm, "")
    .trimEnd()
    .split("\n");

/** Run kb at a terminal and answer its approval prompt after any intervening write. */
export async function atTerminal(
  root: string,
  env: NodeJS.ProcessEnv,
  answer: string,
  args: readonly string[],
  first?: () => Promise<unknown>,
): Promise<Said> {
  let screen = "";
  let answered = false;
  const child = Bun.spawn([KB_SOURCE_BIN, "--root", root, ...args], {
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
}
