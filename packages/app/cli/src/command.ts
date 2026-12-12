/**
 * The CLI's command edges: how a command's Effect becomes Commander's
 * promise and an exit code, how one that needs a session opens it, and the
 * wire every command invokes actions on. Every command module builds on
 * these, so none of them is a copy.
 */
import { openSync } from "node:fs";
import { ReadStream, WriteStream } from "node:tty";
import { createInterface } from "node:readline/promises";
import { type Command, CommanderError } from "commander";
import { Cause, Effect, type Scope, Option } from "effect";
import type { FileSystem } from "effect/FileSystem";
import {
  ActionCatalog,
  type ActionReceipt,
  type ActionInvocation,
  type KbContext,
  onWire,
  type SurfaceWire,
} from "@kb/contracts";
import {
  invokeReceiptEffect,
  kbRuntimeLayer,
  openKbScoped,
  processVia,
  type ActionHandlerEnv,
  resolveRootEffect,
  RootNotFoundError,
  writeOut,
  writeErr,
  bunFileSystemLayer,
} from "@kb/runtime";
import { type FailureCode, ResolveError, isDomainError, receiptCodeOf } from "@kb/model";
import { UsageError, type PlannedAction } from "./map.ts";
import { EXIT_USAGE } from "./arguments.ts";
import { filledLines, formatReceipt } from "./format.ts";

export const EXIT_OK = 0;
export const EXIT_FAILED = 1;

export interface GlobalOpts {
  json?: boolean;
  root?: string;
}

/**
 * Commander's own `.option()` declarations are the schema for an option bag,
 * and `opts<T>()` is the library's typed accessor for reading one back.
 */
function getGlobals(cmd: Command): GlobalOpts {
  return cmd.optsWithGlobals<GlobalOpts>();
}

/** The one shape of a CLI failure: JSON envelope under --json, else stderr. */
function reportFailure(
  code: FailureCode,
  message: string,
  json: boolean,
  exitCode: number,
): number {
  if (json) {
    writeOut(JSON.stringify({ status: "failed", code, message }));
  } else {
    writeErr(message);
  }
  return exitCode;
}

export function handleCliError(err: unknown, json: boolean): number {
  if (err instanceof UsageError || err instanceof RootNotFoundError) {
    return reportFailure("invalid_input", err.message, json, EXIT_USAGE);
  }
  if (err instanceof ResolveError) {
    // Domain lookup/move failures (unknown field/tag, ambiguous, forbidden,
    // invalid move) surface as typed receipts — never `internal`.
    return reportFailure(receiptCodeOf(err), err.message, json, EXIT_FAILED);
  }
  if (isDomainError(err)) {
    return reportFailure(receiptCodeOf(err), err.message, json, EXIT_FAILED);
  }
  if (err instanceof CommanderError) {
    if (err.code === "commander.helpDisplayed") return EXIT_OK;
    if (err.code === "commander.version") return EXIT_OK;
    writeErr(err.message);
    return EXIT_USAGE;
  }
  return reportFailure(
    "internal",
    err instanceof Error ? err.message : String(err),
    json,
    EXIT_FAILED,
  );
}

/**
 * The CLI's one promise edge. Commander wants an action callback that returns
 * a promise; everything behind it is an Effect, and `process.exitCode` is set
 * here and nowhere else. The `.option()`/`.argument()` declarations on the
 * command are what type `A`.
 */
export function cliAction<A extends readonly unknown[], E>(
  body: (globals: GlobalOpts, args: A) => Effect.Effect<number, E, FileSystem | Scope.Scope>,
): (this: Command, ...args: A) => Promise<void> {
  return function (this: Command, ...args: A): Promise<void> {
    const globals = getGlobals(this);
    return Effect.runPromise(
      // `suspend` so a plan built eagerly by the body (a bad `--prop`, say)
      // fails inside the Effect rather than throwing out of Commander.
      Effect.suspend(() => body(globals, args)).pipe(
        Effect.scoped,
        Effect.provide(bunFileSystemLayer),
        Effect.catchCause((cause) =>
          Effect.succeed(handleCliError(Cause.squash(cause), globals.json === true)),
        ),
        Effect.tap((code) =>
          Effect.sync(() => {
            process.exitCode = code;
          }),
        ),
        Effect.asVoid,
      ),
    );
  };
}

/**
 * A command that needs an open kb session: resolve the root, open the store,
 * and run `body` under {@link kbRuntimeLayer}.
 */
export function kbAction<A extends readonly unknown[], E>(
  body: (
    ctx: KbContext,
    globals: GlobalOpts,
    args: A,
  ) => Effect.Effect<number, E, ActionHandlerEnv>,
): (this: Command, ...args: A) => Promise<void> {
  return cliAction((globals, args) =>
    Effect.gen(function* () {
      const root = yield* resolveRootEffect({ root: globals.root });
      const ctx = yield* openKbScoped(root);
      return yield* body(ctx, globals, args).pipe(Effect.provide(kbRuntimeLayer(ctx)));
    }),
  );
}

/** The JSON envelope cannot approve, so listing on this wire omits asks.
 * The CLI can approve through a controlling-terminal confirmation, owned by invokeCliEffect. */
export const ACTION_INVOKE_WIRE: SurfaceWire = {
  carriesApproval: false,
  actor: "cli",
  caller: "program",
  ...processVia,
};

/**
 * Print a command's receipt: as is under --json, the failure as the CLI
 * reports every one, and otherwise the `lines` a command reads its output
 * as. The exit code is the receipt's.
 */
export function report(
  receipt: ActionReceipt,
  globals: GlobalOpts,
  lines: (output: unknown) => readonly string[],
): number {
  if (globals.json === true || receipt.status === "failed") {
    writeOut(formatReceipt(receipt, { json: globals.json === true }));
    return receipt.status === "succeeded" ? EXIT_OK : EXIT_FAILED;
  }
  for (const line of filledLines(receipt)) writeErr(line);
  for (const line of lines(receipt.output)) writeOut(line);
  return EXIT_OK;
}

/** An action's output as lines, read through its definition's schema. */
export function outputLines<T>(
  def: {
    id: string;
    outputSchema: {
      safeParse: (
        value: unknown,
      ) => { success: true; data: T } | { success: false; error: { message: string } };
    };
  },
  lines: (output: T) => readonly string[],
): (output: unknown) => readonly string[] {
  return (output) => {
    const parsed = def.outputSchema.safeParse(output);
    return parsed.success
      ? lines(parsed.data)
      : [`${def.id} answered in another shape: ${parsed.error.message}`];
  };
}

/**
 * Ask the person at this process's terminal a yes/no `question` after
 * `preface`, and answer whether they said yes. No terminal, or no answer in
 * two minutes, is no: the terminal is the one place a person answers, so a
 * pipe or a script never does.
 */
export const askTerminal = Effect.fn("askTerminal")(function* <R>(
  preface: Effect.Effect<string, never, R>,
  question: string,
) {
  return yield* Effect.acquireUseRelease(
    Effect.sync(() => {
      let input: ReadStream | undefined;
      let output: WriteStream | undefined;
      try {
        input = new ReadStream(openSync("/dev/tty", "r"));
        output = new WriteStream(openSync("/dev/tty", "w"));
        const terminal = createInterface({ input, output });
        return { terminal, input, output };
      } catch {
        input?.destroy();
        output?.destroy();
        return null;
      }
    }),
    (tty) =>
      Effect.gen(function* () {
        if (tty === null) return false;
        tty.output.write(yield* preface);
        const answer = yield* Effect.promise(() =>
          tty.terminal.question(`${question} [y/N] `),
        ).pipe(Effect.timeoutOption(120_000));
        return Option.isSome(answer) && /^(y|yes)$/i.test(answer.value.trim());
      }),
    // The terminal's echo of the answer is still queued on its output when
    // the answer arrives: the output is ended and flushed, never destroyed
    // under those writes, which would fail the process after a yes.
    (tty) =>
      Effect.promise(
        () =>
          new Promise<void>((resolve) => {
            if (tty === null) return resolve();
            tty.terminal.close();
            tty.input.destroy();
            tty.output.once("error", () => resolve());
            tty.output.end(() => resolve());
          }),
      ),
  );
});

/** Invoke through the CLI; only a terminal confirmation can approve a call. */
export const invokeCliEffect = Effect.fn("invokeCliEffect")(function* (
  ctx: KbContext,
  invocation: ActionInvocation,
) {
  const { approved: _approved, ...call } = invocation;
  const receipt = yield* invokeReceiptEffect(ctx, call);
  if (receipt.status !== "failed" || receipt.code !== "approval_required") return receipt;
  const approved = yield* askTerminal(
    Effect.gen(function* () {
      // The session's own catalog: composing a registry apart from it, blind
      // to the store's extension switches, would replace the session's and
      // unload the families the approved retry runs on.
      const title =
        (yield* ActionCatalog)().find((entry) => entry.id === call.id)?.title ?? call.id;
      return `${typeof call.actor === "string" ? call.actor : JSON.stringify(call.actor)}: ${title} (${call.id}) ${JSON.stringify(call.input)}\n${receipt.message}\n`;
    }),
    "Approve this call?",
  );
  return approved ? yield* invokeReceiptEffect(ctx, { ...call, approved: true }) : receipt;
});

/** Run a planned registry action and write formatted stdout. */
export function runPlanEffect(
  ctx: KbContext,
  plan: PlannedAction,
  globals: GlobalOpts,
  opts: { command?: string } = {},
): Effect.Effect<number, Error, ActionHandlerEnv> {
  return Effect.gen(function* () {
    const receipt = yield* invokeCliEffect(
      ctx,
      onWire(ACTION_INVOKE_WIRE, { id: plan.id, input: plan.input }),
    );

    writeOut(
      formatReceipt(receipt, {
        json: globals.json === true,
        command: opts.command,
      }),
    );
    return receipt.status === "succeeded" ? EXIT_OK : EXIT_FAILED;
  });
}

/** Commander's collector for a repeatable option. */
export function collect(value: string, previous: string[]): string[] {
  return previous.concat([value]);
}

export interface ForceOpts {
  force?: boolean;
}
export interface IdOpts {
  id?: string;
}
