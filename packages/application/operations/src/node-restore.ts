/**
 * `node.restore`: a deleted node put back as the store held it (DESIGN.md →
 * Putting a node back). It is what takes a `node.delete` back: an add would
 * read each value as one written now, and a store holds values no write of
 * today could make (a reference to a node deleted since).
 */
import { Effect } from "effect";
import { z } from "zod";
import { type ActionDefinition, KbCtx, type KbStore, WireNodeSchema } from "@kb/contracts";
import {
  currentIso,
  type DomainError,
  IndexedNodes,
  planNodeRestore,
  type StoredGraph,
  syncDomain,
} from "@kb/model";
import { forcedBy } from "./actions.ts";
import { persistPlannedEffect, type PlannedWrite } from "./session.ts";

export const nodeRestoreDef = {
  id: "node.restore",
  title: "Put a node back",
  description:
    "Put a deleted node back as the store held it, with what was under it, to take a delete " +
    "back: nodes is the node, then every node that was under it, each whole (its text, props, " +
    "children and dates as they were). Its values are kept as they are, even one whose node or " +
    "field is gone; a child not among nodes is left out. To make a new node, use node.add.",
  mode: { kind: "write" } as const,
  inputSchema: z.object({
    nodes: z.array(WireNodeSchema).min(1),
    parent: z.string().nullable().describe("the node it goes under; null for the top level"),
    /** Index in its sibling group; the end when omitted. */
    position: z.number().int().nonnegative().optional(),
    /** Bypass sys.* write-guard (browse yes / break no). */
    force: z.boolean().optional(),
  }),
  outputSchema: z.object({
    /** The nodes put back: the node, then those under it. */
    ids: z.array(z.string()),
  }),
} satisfies ActionDefinition;

type NodeRestoreInput = z.infer<typeof nodeRestoreDef.inputSchema>;

/** What one `node.restore` writes over `stored`, stated once for the action and a batch of it. */
export const planRestore = Effect.fn("node.restore.plan")(function* (
  stored: StoredGraph,
  input: Omit<NodeRestoreInput, "force">,
  at: string,
): Effect.fn.Return<PlannedWrite, DomainError> {
  const graph = IndexedNodes.over(stored);
  const { restored, written } = yield* syncDomain(() =>
    planNodeRestore(graph, { ...input, parent: input.parent ?? undefined }, at),
  );
  return { upserts: written.flatMap((id) => graph.get(id) ?? []), deletes: [], restored };
});

export const nodeRestoreEffect = Effect.fn("node.restore")(function* (
  input: NodeRestoreInput,
): Effect.fn.Return<z.infer<typeof nodeRestoreDef.outputSchema>, DomainError, KbCtx | KbStore> {
  const ctx = yield* KbCtx;
  const at = yield* currentIso;
  const planned = yield* persistPlannedEffect(
    ctx,
    (stored) => planRestore(stored, input, at),
    forcedBy(input),
  );
  return { ids: (planned?.restored ?? []).map((node) => node.id) };
});
