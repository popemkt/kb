/**
 * What a person deletes from a command line (DESIGN.md → Removal): `kb rm`,
 * which does what the store's Trash says, and the question before anything in
 * Trash is deleted for good, which `kb rm --purge` and `kb trash empty` ask.
 * Each says what became of a node, by its name, and the command that comes next.
 */
import { Effect } from "effect";
import type { z } from "zod";
import { type ActionReceipt, failed, type KbContext, onWire } from "@kb/contracts";
import {
  excerptOf,
  type FailureCode,
  isTrashOn,
  type NodeId,
  refName,
  subtreesOf,
  trashRootOf,
} from "@kb/model";
import { nodeDeleteDef, nodePurgeDef, trashListDef } from "@kb/operations";
import { writeOut } from "@kb/runtime";
import {
  ACTION_INVOKE_WIRE,
  type ForceOpts,
  type GlobalOpts,
  invokeCliEffect,
  outputLines,
  report,
} from "./command.ts";
import { countOf } from "./format.ts";
import { mapRm } from "./map.ts";

export type TrashList = z.infer<typeof trashListDef.outputSchema>;
type TrashAsked = z.infer<typeof trashListDef.inputSchema>;

/** The nodes that refer to something, as a line says them: how many, and the first of them by name. */
export function referredTo({ count, first }: TrashList["items"][number]["referrers"]): string {
  const more = count > first.length ? ", …" : "";
  return `${countOf(count)}: ${first.map(({ text }) => excerptOf(text)).join(", ")}${more}`;
}

/** An item by its name and its size. */
const sized = ({ text, nodes }: { readonly text: string; readonly nodes: number }): string =>
  `${excerptOf(text)} (${countOf(nodes)})`;

/** What `trash.list` answers for `asked`: `list` when it did, and always its receipt. */
export const trashOf = Effect.fn("cli.trashOf")(function* (ctx: KbContext, asked: TrashAsked) {
  const receipt = yield* invokeCliEffect(
    ctx,
    onWire(ACTION_INVOKE_WIRE, { id: trashListDef.id, input: asked }),
  );
  const list =
    receipt.status === "succeeded" ? trashListDef.outputSchema.parse(receipt.output) : undefined;
  return { receipt, list };
});

/**
 * Delete `ids` for good once the person at the terminal says yes to what they
 * are shown: the lines `naming` the items, then who still refers to them. What
 * cannot go is said before anybody is asked, but where the call is forced,
 * which the action judges.
 */
const askedPurge = Effect.fn("cli.purge")(function* (
  ctx: KbContext,
  input: z.infer<typeof nodePurgeDef.inputSchema>,
  naming: (items: TrashList["items"]) => readonly string[],
) {
  const { receipt, list } = yield* trashOf(ctx, { ids: input.ids });
  if (list === undefined) return receipt;
  const { items, referrers, seen } = list;
  const refused = items.flatMap((item) => item.refused ?? []);
  if (refused.length > 0 && input.force !== true)
    return failed(nodePurgeDef.id, "conflict", refused.join("\n"));
  const shown = [...naming(items)];
  if (referrers !== undefined && referrers.count > 0) {
    const they = referrers.count === 1 ? "It" : "They";
    const where = items.length === 1 ? "this was" : "these were";
    shown.push(`Still referred to by ${referredTo(referrers)}`);
    shown.push(`${they} will show "deleted" where ${where}.`);
  }
  const call = { id: nodePurgeDef.id, input, ...(seen === undefined ? {} : { seen }) };
  return yield* invokeCliEffect(ctx, onWire(ACTION_INVOKE_WIRE, call), shown);
});

/** {@link report}, and after a refusal by `code` what is so now, for a person. */
function reportPurge(
  receipt: ActionReceipt,
  globals: GlobalOpts,
  said: (deleted: number) => string,
  { code, now }: { readonly code: FailureCode; readonly now: string },
): number {
  const exit = report(
    receipt,
    globals,
    outputLines(nodePurgeDef, ({ deleted }) => [said(deleted)]),
  );
  if (globals.json !== true && receipt.status === "failed" && receipt.code === code) writeOut(now);
  return exit;
}

export interface RmOpts extends ForceOpts {
  purge?: boolean;
}

/** `kb rm`: take a node away, and with `purge` ask to delete it for good when that leaves it in Trash. */
export const removeNode = Effect.fn("cli.rm")(function* (
  ctx: KbContext,
  globals: GlobalOpts,
  id: NodeId,
  { force, purge }: RmOpts,
) {
  const nodeOf = (at: NodeId) => ctx.index.getNode(at);
  const text = refName(id, nodeOf);
  const { size: nodes } = subtreesOf({ get: nodeOf }, [id]);
  const wasInTrash = trashRootOf(ctx.index.stored, id) !== undefined;
  const receipt = yield* invokeCliEffect(
    ctx,
    onWire(ACTION_INVOKE_WIRE, mapRm({ id, ...(force === undefined ? {} : { force }) })),
  );
  const trashed =
    receipt.status === "succeeded" &&
    nodeDeleteDef.outputSchema.parse(receipt.output).outcome === "trashed";
  if (purge === true && trashed) {
    const input = { ids: [id], ...(force === true ? { force } : {}) };
    return reportPurge(
      yield* askedPurge(ctx, input, (items) => items.map(sized)),
      globals,
      (deleted) => `deleted for good: ${sized({ text, nodes: deleted })}`,
      { code: "approval_required", now: `${excerptOf(text)} stays in Trash · kb restore ${id}` },
    );
  }
  const became = {
    absent: `nothing to delete: there is no node ${id}`,
    trashed: wasInTrash
      ? `already in Trash: ${excerptOf(text)} · kb restore ${id} or kb rm --purge ${id}`
      : `moved to Trash: ${sized({ text, nodes })} · kb restore ${id}`,
    deleted:
      wasInTrash || isTrashOn(ctx.index.stored)
        ? `deleted ${id}: it was empty`
        : `deleted for good: ${sized({ text, nodes })} · Trash is off in this store`,
  };
  return report(
    receipt,
    globals,
    outputLines(nodeDeleteDef, ({ outcome }) => [became[outcome]]),
  );
});

/**
 * `kb trash empty`: ask to delete for good what is in Trash, or what went in
 * more than `olderThan` days ago. What cannot go is named and left there.
 */
export const emptyTrash = Effect.fn("cli.trash.empty")(function* (
  ctx: KbContext,
  globals: GlobalOpts,
  olderThan: number | undefined,
) {
  const { receipt, list } = yield* trashOf(
    ctx,
    olderThan === undefined ? {} : { olderThanDays: olderThan },
  );
  const since =
    olderThan === undefined ? "" : ` for more than ${olderThan} day${olderThan === 1 ? "" : "s"}`;
  const items = list?.items ?? [];
  if (items.length === 0)
    return report(receipt, globals, () => [
      olderThan === undefined ? "Trash is empty" : `nothing in Trash${since}`,
    ]);
  const ids = items.filter(({ refused }) => refused === null).map(({ id }) => id);
  const stays = items.flatMap(({ text, refused }) =>
    refused === null ? [] : [`${excerptOf(text)} stays: ${refused}`],
  );
  const purged =
    ids.length === 0
      ? failed(nodePurgeDef.id, "conflict", stays.join("\n"))
      : yield* askedPurge(ctx, { ids }, (going) => [
          `${going.length} in Trash${since}: ${going.map(sized).join(", ")}`,
          ...stays,
        ]);
  return reportPurge(
    purged,
    globals,
    (deleted) => `deleted for good: ${ids.length} (${countOf(deleted)})`,
    { code: "conflict", now: "Nothing was deleted · kb trash shows what is there now" },
  );
});
