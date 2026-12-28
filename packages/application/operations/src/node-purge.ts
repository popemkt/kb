/**
 * Deleting for good what is in Trash (DESIGN.md → Removal). A page never runs
 * it on its own copy, where an undo could take it back or repeat it.
 */
import { Effect } from "effect";
import { z } from "zod";
import { type ActionDefinition, CurrentCall, KbCtx, type KbStore } from "@kb/contracts";
import {
  currentIso,
  domainError,
  type DomainError,
  goingWith,
  planPurge,
  present,
} from "@kb/model";
import { forcedBy, type PlannedNodeWrite } from "./actions.ts";
import { placedGraph } from "./place.ts";
import { persistPlannedEffect } from "./session.ts";
import { inTrash, inUse, ReferrersSchema, referrersTo } from "./trash-list.ts";

export const nodePurgeDef = {
  id: "node.purge",
  title: "Delete for good",
  description:
    "Delete nodes that are in Trash for good, each with everything under it. A person runs it " +
    "(kb rm --purge, kb trash empty); an agent's call is refused. The call carries what the person " +
    "was shown (trash.list's seen), which may tell of more than these nodes: only ids go. When a " +
    "node was changed, or filed under one of these, since then, nothing is deleted. A field that " +
    "holds values, or a tag that nodes have, stays until it is taken off them.",
  mode: { kind: "write", approval: "required" } as const,
  inputSchema: z.object({
    ids: z
      .array(z.string())
      .min(1)
      .describe("the nodes, each in Trash by itself or under one that is"),
    /** Bypass sys.* write-guard (browse yes / break no). */
    force: z.boolean().optional(),
  }),
  outputSchema: z.object({
    deleted: z.number().int().describe("how many nodes went, those under the ids among them"),
    referrers: ReferrersSchema.describe("who refers to one of them still"),
  }),
} satisfies ActionDefinition;

type NodePurgeInput = z.infer<typeof nodePurgeDef.inputSchema>;
type PurgeAnswer = z.infer<typeof nodePurgeDef.outputSchema>;

export const nodePurgeEffect = Effect.fn("node.purge")(function* (
  input: NodePurgeInput,
): Effect.fn.Return<PurgeAnswer, DomainError, KbCtx | KbStore> {
  // `persistPlannedEffect` holds the write to it; without one there is nothing to hold it to.
  if ((yield* CurrentCall)?.invocation.seen === undefined)
    return yield* domainError(
      "invalid_input",
      "node.purge deletes only what was shown: the call carries what trash.list said of these nodes (seen)",
    );
  const ctx = yield* KbCtx;
  const at = yield* currentIso;
  const planned = yield* persistPlannedEffect(
    ctx,
    Effect.fnUntraced(function* (stored): Effect.fn.Return<
      PlannedNodeWrite & { readonly answer: PurgeAnswer },
      DomainError
    > {
      const items = yield* inTrash(stored, input.ids);
      const going = new Set([...items.values()].flatMap((members) => [...members]));
      const all = goingWith(stored, going);
      const referrers = ctx.index.referrersOf(all);
      const used = inUse(ctx.index, referrers, going, going);
      if (used !== null) return yield* domainError("conflict", used.message, { id: used.id });
      const { graph, upserts } = placedGraph(stored, []);
      const { written, deletes } = planPurge(graph, [...items.keys()], at);
      return {
        upserts: upserts(written),
        deletes: [...deletes],
        answer: { deleted: going.size, referrers: referrersTo(ctx.index, referrers, all) },
      };
    }),
    forcedBy(input),
  );
  return present(planned, "a purge always writes").answer;
});
