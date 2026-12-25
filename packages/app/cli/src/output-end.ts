/**
 * How the command ends when what it prints can no longer be written
 * (DESIGN.md → Surfaces → CLI). stdout says so with one `error` event,
 * whoever wrote to it: a command, commander's help, the MCP transport. So
 * the process's entry answers it once, for all of them. When it is stderr,
 * the command goes on: a server outlives what read its log.
 */
import { EXIT_CLOSED_OUTPUT, EXIT_FAILED } from "./exit.ts";

export function endWithOutput(): void {
  process.stdout.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code === "EPIPE") process.exit(EXIT_CLOSED_OUTPUT);
    // The exit waits for the line, whether or not it could be written.
    process.stderr.write(`kb: cannot write its output: ${error.message}\n`, () =>
      process.exit(EXIT_FAILED),
    );
  });
  // Unheard, it would make the exit code of a command that did its work 1.
  process.stderr.on("error", () => undefined);
}
