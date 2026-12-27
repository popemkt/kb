/**
 * `kb procedure`: the procedures this kb offers, one's status, and walking
 * it (DESIGN.md → Action registry → Procedures). Every step runs through
 * `procedure.step`, so the terminal decides a step's approval as it decides
 * any call's; `--yes` only spares the "run it?" question, and stops at a
 * decision, which is never taken for a person.
 *
 * `kb migrate` is the same walk over a family's migration, whose procedure
 * is `migration.<id>` (DESIGN.md → Action registry → Plugin data
 * migrations), with its keep-or-roll-back decision named as flags.
 */
import type { Command } from "commander";
import { Effect } from "effect";
import type { z } from "zod";
import {
  migrationProcedureId,
  ActionReceiptSchema,
  PlanReadingSchema,
  onWire,
  type KbContext,
  type ProcedureStatus,
  type StepStatus,
} from "@kb/contracts";
import { graphemes, partDiff, visibleText } from "@kb/model";
import {
  migrationListDef,
  migrationPlanDef,
  procedureListDef,
  procedureStatusDef,
  procedureStepDef,
} from "@kb/operations";
import { writeErr, writeOut } from "@kb/runtime";
import {
  ACTION_INVOKE_WIRE,
  askTerminal,
  invokeCliEffect,
  kbAction,
  outputLines,
  report,
  type GlobalOpts,
} from "../command.ts";
import { EXIT_FAILED, EXIT_OK } from "../exit.ts";
import { formatReceipt } from "../format.ts";

/** How many writes a plan prints unless every one is asked for (`--all`). */
const PLAN_CAP = 20;
/** How much of a write's name its heading line keeps. */
const NAME_CAP = 60;

type PlanPart = z.infer<typeof PlanReadingSchema>["writes"][number]["parts"][number];

/** A part's change as one line: what it keeps, `[-removed-]` and `{+added+}`, whitespace drawn. */
function diffLine(part: PlanPart): string {
  return partDiff(part)
    .map((span) =>
      span.kind === "same"
        ? visibleText(span.text)
        : span.kind === "removed"
          ? `[-${visibleText(span.text, true)}-]`
          : `{+${visibleText(span.text, true)}+}`,
    )
    .join("");
}

/**
 * A plan reading as lines (DESIGN.md → Plugin data migrations): its counts,
 * each write as what it does, its name and id, then each part's diff; the
 * first `cap` of the writes it holds, then how many it and the reading
 * left out, and `more`, how to see them. What `--plan` prints and what a
 * walk shows before a step that names its changes.
 */
export function planLines(
  reading: z.infer<typeof PlanReadingSchema>,
  cap: number,
  more: string,
): string[] {
  const name = (text: string) => {
    const chars = graphemes(visibleText(text));
    return chars.length > NAME_CAP ? `${chars.slice(0, NAME_CAP).join("")}…` : chars.join("");
  };
  const left = reading.more + Math.max(0, reading.writes.length - cap);
  return [
    `creates ${reading.creates}, changes ${reading.changes}, deletes ${reading.deletes}`,
    ...reading.writes
      .slice(0, cap)
      .flatMap((write) => [
        `  ${write.kind} ${name(write.name) || "Untitled"}  (${write.id})`,
        ...write.parts.map((part) => `      ${part.label}: ${diffLine(part)}`),
      ]),
    ...(left === 0 ? [] : [`  … and ${left} more (${more})`]),
  ];
}

interface ProcedureOpts {
  readonly run?: boolean;
  readonly yes?: boolean;
  readonly action?: string;
}

interface WalkOpts {
  /** Do not ask before a step. */
  readonly yes: boolean;
  /** The action to take at the decision the walk meets. */
  readonly action: string | undefined;
  /** Run the next step only. */
  readonly once: boolean;
}

/** A step as lines: behind (✓), next (→) or ahead, a decision's actions (the recommended one marked), and its notes. */
function stepLines(step: StepStatus, current: string | null): string[] {
  const mark = step.done ? "✓" : step.id === current ? "→" : " ";
  const named = (a: StepStatus["actions"][number]) =>
    `${a.id} (${a.title}${a.id === step.recommended ? ", recommended" : ""})`;
  const offers = step.decision ? `  — decide: ${step.actions.map(named).join(" | ")}` : "";
  const failed = step.check.status === "failed" ? `  [check failed: ${step.check.message}]` : "";
  return [
    `${mark} ${step.id}  ${step.title}${offers}${failed}`,
    ...step.notes.map((note) => `    ${note}`),
  ];
}

function statusLines(status: ProcedureStatus): string[] {
  const next = status.steps.find((step) => step.id === status.current);
  return [
    `${status.title} (${status.id})`,
    ...status.steps.flatMap((step) => stepLines(step, status.current)),
    next === undefined
      ? "every step is done"
      : next.decision
        ? `awaiting a decision: kb procedure ${status.id} --action <${next.actions.map((a) => a.id).join("|")}>`
        : `next: kb procedure ${status.id} --run`,
  ];
}

const statusOf = (ctx: KbContext, procedure: string) =>
  invokeCliEffect(
    ctx,
    onWire(ACTION_INVOKE_WIRE, { id: procedureStatusDef.id, input: { procedure } }),
  ).pipe(
    Effect.map((receipt) => {
      if (receipt.status === "failed") return { read: false, receipt } as const;
      const parsed = procedureStatusDef.outputSchema.safeParse(receipt.output);
      return parsed.success
        ? ({ read: true, status: parsed.data } as const)
        : ({ read: false, receipt } as const);
    }),
  );

/**
 * What a step's `changes` call reads, as lines, the first {@link PLAN_CAP}
 * writes; a reading that fails or is not a plan reading says so in a line
 * rather than stopping the walk.
 */
const changesOf = (ctx: KbContext, call: NonNullable<StepStatus["changes"]>) =>
  invokeCliEffect(ctx, onWire(ACTION_INVOKE_WIRE, { id: call.action, input: call.input })).pipe(
    Effect.map((receipt) => {
      if (receipt.status === "failed") return [`its changes could not be read: ${receipt.message}`];
      const parsed = PlanReadingSchema.safeParse(receipt.output);
      return parsed.success
        ? [
            `its changes (${call.action}):`,
            ...planLines(parsed.data, PLAN_CAP, `${call.action} reads them all`),
          ]
        : [`its changes (${call.action}) are not a plan reading`];
    }),
  );

/** What a walk shows before it asks to run `step`: the status, then the changes the step is about. */
const prefaceOf = (ctx: KbContext, status: ProcedureStatus, step: StepStatus) =>
  (step.changes === undefined ? Effect.succeed([]) : changesOf(ctx, step.changes)).pipe(
    Effect.map((changes) => `${[...statusLines(status), ...changes].join("\n")}\n`),
  );

/** Decode the step's nested receipt and report a failure or a check that stayed put. */
function reportStepResult(output: unknown, globals: GlobalOpts, step: string): string | undefined {
  const parsed = procedureStepDef.outputSchema
    .extend({ receipt: ActionReceiptSchema })
    .safeParse(output);
  if (!parsed.success) {
    writeErr(`invalid procedure step result: ${parsed.error.message}`);
    return undefined;
  }
  const result = parsed.data;
  if (result.receipt.status === "failed") {
    writeOut(formatReceipt(result.receipt, { json: globals.json === true }));
    return undefined;
  }
  if (result.status.current === step) {
    for (const line of statusLines(result.status)) writeOut(line);
    writeErr(`stopped after ${step}: its check did not advance the procedure`);
    return undefined;
  }
  return result.receipt.output === undefined ? "" : `: ${JSON.stringify(result.receipt.output)}`;
}

/**
 * Walk `procedure` from its next step (or run that step alone, `once`):
 * each one asked about first unless `yes`, a decision taken only when
 * `action` names one of its actions, and a step that fails or is declined
 * stopping the walk where it is.
 */
export const walk = Effect.fn("kb.procedure.walk")(function* (
  ctx: KbContext,
  globals: GlobalOpts,
  procedure: string,
  opts: WalkOpts,
) {
  let decided = false;
  for (let ran = 0; !opts.once || ran === 0; ran++) {
    const read = yield* statusOf(ctx, procedure);
    if (!read.read) {
      writeOut(formatReceipt(read.receipt, { json: globals.json === true }));
      return EXIT_FAILED;
    }
    const { status } = read;
    const step = status.steps.find((s) => s.id === status.current);
    if (step === undefined) {
      for (const line of statusLines(status)) writeOut(line);
      return EXIT_OK;
    }
    // A decision is the person's: taken once, and only as named.
    if (step.decision && (opts.action === undefined || decided)) {
      for (const line of statusLines(status)) writeOut(line);
      return EXIT_OK;
    }
    const action = decided ? undefined : opts.action;
    if (!opts.yes) {
      const go = yield* askTerminal(
        prefaceOf(ctx, status, step),
        `Run ${step.id}${action === undefined ? "" : ` (${action})`}?`,
      );
      if (!go) {
        writeErr(`stopped before ${step.id}`);
        return EXIT_OK;
      }
    }
    const receipt = yield* invokeCliEffect(
      ctx,
      onWire(ACTION_INVOKE_WIRE, {
        id: procedureStepDef.id,
        input: { procedure, step: step.id, ...(action === undefined ? {} : { action }) },
      }),
    );
    if (receipt.status === "failed") {
      writeOut(formatReceipt(receipt, { json: globals.json === true }));
      return EXIT_FAILED;
    }
    const output = reportStepResult(receipt.output, globals, step.id);
    if (output === undefined) return EXIT_FAILED;
    writeErr(`ran ${step.id}${output}`);
    decided = decided || step.decision;
  }
  const after = yield* statusOf(ctx, procedure);
  if (after.read) for (const line of statusLines(after.status)) writeOut(line);
  return EXIT_OK;
});

/** `kb procedure [id] [--run] [--yes] [--action <id>]`. */
export function procedureCommands(program: Command): void {
  program
    .command("procedure")
    .description(
      "The procedures this kb offers; with an id, its steps and the next one; --run walks it from there",
    )
    .argument("[id]", "the procedure, as `kb procedure` lists it")
    .option("--run", "run its steps in order from the next one, asking before each", false)
    .option(
      "--yes",
      "with --run: do not ask before each step (approvals still ask; stops at a decision)",
      false,
    )
    .option(
      "--action <id>",
      "the action to take at a decision step (with --run, or alone for that step)",
    )
    .action(
      kbAction((ctx, globals, [id, opts]: [string | undefined, ProcedureOpts]) => {
        if (id === undefined)
          return invokeCliEffect(
            ctx,
            onWire(ACTION_INVOKE_WIRE, { id: procedureListDef.id, input: {} }),
          ).pipe(
            Effect.map((receipt) =>
              report(
                receipt,
                globals,
                outputLines(procedureListDef, (out) =>
                  out.procedures.length === 0
                    ? ["no procedures"]
                    : out.procedures.map(
                        (p) =>
                          `${p.id}  ${p.title}  ${p.current === null ? "done" : `next: ${p.current}`}`,
                      ),
                ),
              ),
            ),
          );
        if (opts.run === true)
          return walk(ctx, globals, id, {
            yes: opts.yes === true,
            action: opts.action,
            once: false,
          });
        // `--action` alone is the person's decision at the next step, and only that.
        if (opts.action !== undefined)
          return walk(ctx, globals, id, { yes: true, action: opts.action, once: true });
        return invokeCliEffect(
          ctx,
          onWire(ACTION_INVOKE_WIRE, { id: procedureStatusDef.id, input: { procedure: id } }),
        ).pipe(
          Effect.map((receipt) =>
            report(receipt, globals, outputLines(procedureStatusDef, statusLines)),
          ),
        );
      }),
    );
}

interface MigrateOpts {
  readonly yes?: boolean;
  readonly status?: boolean;
  readonly plan?: boolean;
  readonly all?: boolean;
  readonly keep?: boolean;
  readonly rollback?: boolean;
}

/** `kb migrate [id] [--yes] [--status] [--plan [--all]] [--keep | --rollback]`. */
export function migrateCommands(program: Command): void {
  program
    .command("migrate")
    .description(
      "The data migrations the loaded families ship; with an id, run it: back up, preview, apply, verify, then keep or roll back after a trial",
    )
    .argument("[id]", "the migration, as `kb migrate` lists it (<family>.<id>)")
    .option("--yes", "do not ask before each step (approvals still ask; never keeps)", false)
    .option("--status", "show where the migration stands, running nothing", false)
    .option("--plan", "show what it would write now, node by node, running nothing", false)
    .option("--all", `with --plan: every write, not the first ${PLAN_CAP}`, false)
    .option("--keep", "end its trial: keep it (its backup becomes an ordinary one)", false)
    .option("--rollback", "end its trial: put the store back to the backup taken before it", false)
    .action(
      kbAction((ctx, globals, [id, opts]: [string | undefined, MigrateOpts]) => {
        if (id === undefined)
          return invokeCliEffect(
            ctx,
            onWire(ACTION_INVOKE_WIRE, { id: migrationListDef.id, input: {} }),
          ).pipe(
            Effect.map((receipt) =>
              report(
                receipt,
                globals,
                outputLines(migrationListDef, (out) =>
                  out.migrations.length === 0
                    ? ["no migrations"]
                    : out.migrations.map(
                        (m) =>
                          `${m.id}  ${m.title}  ${m.state ?? "not run"}  ${m.problem !== undefined ? `cannot plan: ${m.problem}` : m.pending ? `pending, ${m.changes} change(s) now` : "nothing to do"}`,
                      ),
                ),
              ),
            ),
          );
        const procedure = migrationProcedureId(id);
        if (opts.keep === true && opts.rollback === true) {
          writeErr("--keep and --rollback are the two answers to one decision: give one");
          return Effect.succeed(EXIT_FAILED);
        }
        const decided = opts.keep === true ? "keep" : opts.rollback === true ? "rollback" : null;
        if (decided !== null)
          return walk(ctx, globals, procedure, { yes: true, action: decided, once: true });
        if (opts.plan === true)
          return invokeCliEffect(
            ctx,
            onWire(ACTION_INVOKE_WIRE, {
              id: migrationPlanDef.id,
              input: { migration: id, ...(opts.all === true ? {} : { limit: PLAN_CAP }) },
            }),
          ).pipe(
            Effect.map((receipt) =>
              report(
                receipt,
                globals,
                outputLines(migrationPlanDef, (plan) => {
                  const [counts = "", ...writes] = planLines(
                    plan,
                    Infinity,
                    "--all shows every one",
                  );
                  return [
                    `${plan.migration}: ${counts} (planned at ${plan.at}${plan.previewed ? ", as previewed" : ""})`,
                    ...writes,
                  ];
                }),
              ),
            ),
          );
        if (opts.status === true)
          return invokeCliEffect(
            ctx,
            onWire(ACTION_INVOKE_WIRE, { id: procedureStatusDef.id, input: { procedure } }),
          ).pipe(
            Effect.map((receipt) =>
              report(receipt, globals, outputLines(procedureStatusDef, statusLines)),
            ),
          );
        return walk(ctx, globals, procedure, {
          yes: opts.yes === true,
          action: undefined,
          once: false,
        });
      }),
    );
}
