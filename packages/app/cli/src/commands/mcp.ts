/**
 * `kb mcp`: the MCP server on stdio, or over Streamable HTTP with `--listen`,
 * a host the command loads only when it is the one run.
 */
import { type Command, CommanderError } from "commander";
import { Effect } from "effect";
import { resolveRootEffect, writeErr } from "@kb/runtime";
import { cliAction } from "../command.ts";
import { EXIT_OK, EXIT_USAGE } from "../exit.ts";

/** `kb mcp --session`: the one mode there is, following the person's most recently active tab. */
export const toSessionMode = (value: string): "follow" => {
  if (value === "follow") return value;
  throw new CommanderError(
    EXIT_USAGE,
    "commander.invalidArgument",
    `--session takes follow (each call in the person's most recently active tab), not ${value}`,
  );
};

export function mcpCommand(program: Command): void {
  program
    .command("mcp")
    .description("Serve the kb MCP server on stdio, or over Streamable HTTP with --listen")
    .option(
      "--session <mode>",
      "follow: make each call that names no session in the person's most recently active tab",
      toSessionMode,
    )
    .option(
      "--listen <address>",
      "serve over Streamable HTTP at /mcp instead of stdio: unix:<path> (mode 0600), 127.0.0.1:<port> or [::1]:<port>; no authentication",
    )
    .action(
      cliAction((globals, [opts]: [{ session?: "follow"; listen?: string }]) =>
        Effect.gen(function* () {
          const { listenMcp, mcpAddressOf, serveMcp } = yield* Effect.promise(
            () => import("@kb/mcp"),
          );
          const root = yield* resolveRootEffect({ root: globals.root });
          const options = opts.session === undefined ? {} : { session: opts.session };
          if (opts.listen === undefined) {
            yield* serveMcp(root, options);
            return EXIT_OK;
          }
          const { at } = yield* listenMcp(root, opts.listen, options);
          writeErr(`kb mcp listening on ${mcpAddressOf(at)}`);
          // It has no one client to end with: it listens until the process is stopped.
          return yield* Effect.never;
        }),
      ),
    );
}
