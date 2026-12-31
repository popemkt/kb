import type { Command } from "commander";
import { Effect } from "effect";
import { domainError } from "@kb/model";
import { resolveRootEffect, loadNtfy, writeOut } from "@kb/runtime";
import { cliAction } from "../command.ts";

interface Settings {
  ntfy?: string;
  tokenStdin?: boolean;
  off?: boolean;
}
export function pushCommand(program: Command): void {
  program
    .command("push")
    .description("Configure this host's notification wakeups for this store")
    .option("--ntfy <origin>", "ntfy HTTPS origin")
    .option("--token-stdin", "read a bearer token from standard input")
    .option("--off", "remove this host's ntfy configuration")
    .action(
      cliAction((globals, [opts]: [Settings]) =>
        Effect.gen(function* () {
          if (
            opts.off === true
              ? opts.ntfy !== undefined || opts.tokenStdin === true
              : opts.ntfy === undefined
          )
            return yield* domainError(
              "invalid_input",
              "Choose --ntfy <origin> [--token-stdin] or --off",
            );
          const root = yield* resolveRootEffect({ root: globals.root });
          const { configureNtfy } = yield* Effect.promise(loadNtfy);
          const token =
            opts.tokenStdin === true
              ? (yield* Effect.promise(() => Bun.stdin.text())).trim()
              : undefined;
          yield* configureNtfy(
            root,
            opts.ntfy === undefined ? undefined : { origin: opts.ntfy, token },
          );
          writeOut("Updated notification push for this store. Restart the serving host.");
          return 0;
        }),
      ),
    );
}
