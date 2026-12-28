/** `kb lock` and `kb unlock`: a person locks or releases a node by hand. */
import type { Command } from "commander";
import type { KbContext } from "@kb/contracts";
import { LOCK_PARTS, resolveFieldIn } from "@kb/model";
import { collect, kbAction, runPlanEffect, type GlobalOpts } from "../command.ts";
import { UsageError } from "../map.ts";

interface LockOpts {
  readonly part: string[];
  readonly field: string[];
}

function partsOf(opts: LockOpts): ("node" | "children" | "fields" | "values")[] | undefined {
  for (const part of opts.part) {
    if (!(LOCK_PARTS as readonly string[]).includes(part)) {
      throw new UsageError({
        message: `unknown part ${part}; expected one of ${LOCK_PARTS.join(", ")}`,
      });
    }
  }
  const picked = LOCK_PARTS.filter((part) => opts.part.includes(part));
  if (picked.length > 0) return picked;
  return opts.field.length > 0 ? ["values"] : undefined;
}

function mapLock(ctx: KbContext, id: string, opts: LockOpts, action: "node.lock" | "node.unlock") {
  const fields = opts.field.map((field) => resolveFieldIn(ctx.index.stored, field));
  const parts = partsOf(opts);
  return {
    id: action,
    input: {
      id,
      ...(parts === undefined ? {} : { parts }),
      ...(fields.length === 0 ? {} : { fields }),
    },
  };
}

function register(program: Command, action: "node.lock" | "node.unlock"): void {
  const name = action === "node.lock" ? "lock" : "unlock";
  program
    .command(name)
    .description(
      action === "node.lock"
        ? "Lock a node by hand, whole or by part (and optionally by field values)"
        : "Release your lock on a node, whole or by part (and optionally by field values)",
    )
    .argument("<id>", "node id")
    .option("--part <part>", `part to ${name}: ${LOCK_PARTS.join(", ")} (repeatable)`, collect, [])
    .option(
      "--field <field>",
      "field name or id whose values to lock or release (repeatable)",
      collect,
      [],
    )
    .action(
      kbAction((ctx, globals: GlobalOpts, [id, opts]: [string, LockOpts]) =>
        runPlanEffect(ctx, mapLock(ctx, id, opts, action), globals),
      ),
    );
}

export function lockCommands(program: Command): void {
  register(program, "node.lock");
  register(program, "node.unlock");
}
