/** `kb trash` and `kb restore`: what is in Trash, and taking a node out of it (DESIGN.md → Removal). */
import type { Command } from "commander";
import { Effect, Predicate } from "effect";
import type { z } from "zod";
import { type ActionReceipt, type KbContext, onWire } from "@kb/contracts";
import { excerptOf, type NodeId, refName, trashProvenanceOf } from "@kb/model";
import { nodeRestoreDef, trashListDef } from "@kb/operations";
import {
  ACTION_INVOKE_WIRE,
  type ForceOpts,
  invokeCliEffect,
  kbAction,
  outputLines,
  report,
} from "../command.ts";
import { aligned, countOf, restoredLines } from "../format.ts";
import { UsageError } from "../map.ts";

type TrashList = z.infer<typeof trashListDef.outputSchema>;
type TrashItem = TrashList["items"][number];

/** Where an item was, as its row says it. */
function wasIn({ at, from }: TrashItem): string {
  if (at === null) return "";
  if (from === null) return "from the top level";
  return from.text === null ? "where it was is deleted" : `from ${excerptOf(from.text)}`;
}

/** The nodes that refer to an item, as its row says it: how many, and the first of them. */
function referredTo({ count, first }: TrashItem["referrers"]): string {
  if (count === 0) return "";
  const more = count > first.length ? ", …" : "";
  const names = first.map(({ text }) => excerptOf(text)).join(", ");
  return `referred to by ${countOf(count)}: ${names}${more}`;
}

/** What is in Trash as lines: how many items, then each with its size, its day, where it was and who refers to it. */
export function trashLines({ items }: TrashList): string[] {
  if (items.length === 0) return ["Trash is empty"];
  const rows = items.map((item) => [
    item.id,
    excerptOf(item.text),
    countOf(item.nodes),
    item.at ?? "no date",
    wasIn(item),
    referredTo(item.referrers),
  ]);
  return [`${items.length} in Trash`, ...aligned(rows).map((line) => line.trimEnd())];
}

/** Why a restored node is not where it was, read from what it said in Trash (`from`). */
function whyPlaced(ctx: KbContext, from: NodeId | null | undefined): string {
  if (from === undefined || from === null) return "nothing says where it was";
  return ctx.index.getNode(from) === undefined
    ? "where it was is deleted"
    : "where it was is under it now";
}

/**
 * A refused restore with its ways out, for a person at a terminal: the node
 * the refusal names as the one to restore first, or a place of their own.
 */
function withWaysOut(receipt: ActionReceipt, id: NodeId): ActionReceipt {
  if (receipt.status !== "failed" || !Predicate.isObject(receipt.details)) return receipt;
  const { root } = receipt.details;
  if (typeof root !== "string") return receipt;
  return {
    ...receipt,
    message: `${receipt.message}. Restore that one (kb restore ${root}) or say where: kb restore ${id} --to <id>`,
  };
}

interface RestoreOpts extends ForceOpts {
  to?: string;
  top?: boolean;
}

export function trashCommands(program: Command): void {
  program
    .command("trash")
    .description(
      "List what is in Trash, and which nodes refer to it (kb mv <id> sys.trash puts a node there)",
    )
    .action(
      kbAction((ctx, globals) =>
        invokeCliEffect(ctx, onWire(ACTION_INVOKE_WIRE, { id: trashListDef.id, input: {} })).pipe(
          Effect.map((receipt) => report(receipt, globals, outputLines(trashListDef, trashLines))),
        ),
      ),
    );

  program
    .command("restore")
    .description(
      "Take a node out of Trash (kb trash lists it), back where it was or to a place you name",
    )
    .argument("<id>", "node id")
    .option("--to <id>", "put it under this node")
    .option("--top", "put it at the top level", false)
    .option("--force", "allow restoring sys.* nodes", false)
    .action(
      kbAction((ctx, globals, [id, opts]: [string, RestoreOpts]) =>
        Effect.gen(function* () {
          if (opts.top === true && opts.to !== undefined) {
            return yield* new UsageError({ message: "kb restore: --to and --top name two places" });
          }
          const to = opts.top === true ? null : opts.to;
          const from = trashProvenanceOf(ctx.index.getNode(id))?.from;
          const input = {
            id,
            ...(to === undefined ? {} : { to }),
            ...(opts.force === true ? { force: true } : {}),
          };
          const receipt = yield* invokeCliEffect(
            ctx,
            onWire(ACTION_INVOKE_WIRE, { id: nodeRestoreDef.id, input }),
          );
          const nameOf = (node: NodeId) => excerptOf(refName(node, (at) => ctx.index.getNode(at)));
          return report(
            globals.json === true ? receipt : withWaysOut(receipt, id),
            globals,
            outputLines(nodeRestoreDef, (out) => [
              `restored ${nameOf(out.id)}, ${out.parent === null ? "at the top level" : `under ${nameOf(out.parent)}`}` +
                (out.how === "placed" ? `: ${whyPlaced(ctx, from)}` : ""),
              ...restoredLines(out),
            ]),
          );
        }),
      ),
    );
}
