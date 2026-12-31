/**
 * `node.putBack`: a deleted node put back as the store held it (DESIGN.md →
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
  type NodeId,
  planNodePutBack,
  present,
  type StoredGraph,
  syncDomain,
} from "@kb/model";
import { forcedBy } from "./actions.ts";
import { persistPlannedEffect, type PlannedWrite } from "./session.ts";

export const nodePutBackDef = {
  id: "node.putBack",
  title: "Put a node back",
  description:
    "Put a node that was deleted for good back as the store held it, with what was under it, to " +
    "take that delete back; one that went to Trash comes back with node.restore. nodes is the " +
    "node, then every node that was under it, each whole (its text, props, children and dates as " +
    "they were). Its values are kept as they are, even one whose node or field is gone; a child " +
    "not among nodes is left out. One of them that is in Trash comes out to its place as it is " +
    "now. To make a new node, use node.add.",
  mode: { kind: "write" } as const,
  inputSchema: z.object({
    nodes: z.array(WireNodeSchema).min(1),
    when: z
      .literal("absent")
      .optional()
      .describe("Leave the tree alone if its root is already there."),
    parent: z.string().nullable().describe("the node it goes under; null for the top level"),
    /** Index in its sibling group; the end when omitted. */
    position: z.number().int().nonnegative().optional(),
    /** Bypass sys.* write-guard (browse yes / break no). */
    force: z.boolean().optional(),
  }),
  outputSchema: z.object({
    /** The nodes that are back: the node, then those under it. */
    ids: z.array(z.string()),
  }),
} satisfies ActionDefinition;

type NodePutBackInput = z.infer<typeof nodePutBackDef.inputSchema>;

/** What one `node.putBack` writes over `stored`, stated once for the action and a batch of it. */
export const planPutBack = Effect.fn("node.putBack.plan")(function* (
  stored: StoredGraph,
  input: Omit<NodePutBackInput, "force">,
  at: string,
): Effect.fn.Return<PlannedWrite & { readonly back: readonly NodeId[] }, DomainError> {
  // A conditional removal can have kept the row on the server while the
  // page, still offline, already has the inverse of that removal.
  if (input.when === "absent" && stored.has(present(input.nodes[0], "a tree has a root").id)) {
    return { back: [], upserts: [], deletes: [] };
  }
  const graph = IndexedNodes.over(stored);
  const { back, putBack, written } = yield* syncDomain(() =>
    planNodePutBack(graph, { ...input, parent: input.parent ?? undefined }, at),
  );
  return { back, upserts: graph.upserts(written), deletes: [], putBack };
});

export const nodePutBackEffect = Effect.fn("node.putBack")(function* (
  input: NodePutBackInput,
): Effect.fn.Return<z.infer<typeof nodePutBackDef.outputSchema>, DomainError, KbCtx | KbStore> {
  const ctx = yield* KbCtx;
  const at = yield* currentIso;
  const planned = yield* persistPlannedEffect(
    ctx,
    (stored) => planPutBack(stored, input, at),
    forcedBy(input),
  );
  return { ids: [...present(planned, "putting back always answers").back] };
});
