/**
 * What a person or an agent does about Trash (DESIGN.md → Removal):
 * `node.restore` takes a node out of it, and the check below keeps what
 * protects a node a person's to change. What is in it, and deleting that for
 * good, are beside this (`trash-list.ts`, `node-purge.ts`). What being
 * there means, and where a node goes back to, is `@kb/model`'s (`trash.ts`);
 * a move in is any move under `sys.trash`, and a delete's (`removal.ts`).
 */
import { Effect } from "effect";
import { z } from "zod";
import {
  type ActionDefinition,
  type ValidationCheck,
  type CaptureTarget,
  KbCtx,
  type KbStore,
  type Place,
  RestoredSchema,
  sayingRestored,
} from "@kb/contracts";
import {
  changedFields,
  comesOutBefore,
  currentIso,
  domainError,
  type DomainError,
  excerptOf,
  isUnder,
  type KbNode,
  type NodeId,
  own,
  IndexedNodes,
  planNodeMove,
  planReturn,
  present,
  refName,
  type StoredGraph,
  type TagRules,
  syncDomain,
  SYSTEM_IDS,
  trashProvenanceOf,
  trashRootOf,
} from "@kb/model";
import { forcedBy, type PlannedNodeWrite } from "./actions.ts";
import { namedPlace, placeOf } from "./place.ts";
import { persistPlannedEffect } from "./session.ts";

export const nodeRestoreDef = {
  id: "node.restore",
  title: "Restore node",
  description:
    "Take a node out of Trash (the node sys.trash, where node.delete puts one), " +
    "with everything under it. It goes back under the node it was under, at its old place there " +
    "(how: back). When that node is gone, or is inside it now, or nothing says where it was, it " +
    "goes where a new node with no parent goes (placed), and the answer's parent says where. When " +
    "that node is itself in Trash the call is refused: restore that one first, or say where in " +
    "to. A node inside one that is in Trash comes out alone only with to. What node.delete deleted " +
    "for good cannot be restored: its answer's outcome says when it did.",
  mode: { kind: "write" } as const,
  places: "to",
  inputSchema: z.object({
    id: z.string(),
    to: z
      .string()
      .nullable()
      .optional()
      .describe("the node to put it under; null for the top level; omitted, where it was"),
    /** Bypass sys.* write-guard (browse yes / break no). */
    force: z.boolean().optional(),
  }),
  outputSchema: z.object({
    id: z.string(),
    /** The node it is under now; null at the top level. */
    parent: z.string().nullable(),
    how: z
      .enum(["back", "to", "placed"])
      .describe(
        "back: where it was; to: where the call said; placed: where a new node goes, since where it was is gone, is inside it now, or is not known",
      ),
    restored: RestoredSchema,
  }),
} satisfies ActionDefinition;

type NodeRestoreInput = z.infer<typeof nodeRestoreDef.inputSchema>;
type RestoreAnswer = z.infer<typeof nodeRestoreDef.outputSchema>;

/** What a refusal calls a node `stored` holds: its plain name, as a sentence quotes one. */
export const nameIn = (stored: StoredGraph, id: NodeId): string =>
  excerptOf(refName(id, (at) => stored.get(at)));

/** A restore that cannot be: `message`, with the node asked for and, when another comes first, that one (`root`). */
const refused = (message: string, details: { readonly id: NodeId; readonly root?: NodeId }) =>
  domainError("invalid_move", message, details);

/** `id` put at the end under `place`'s parent, over what that place needs first. */
const movedTo = Effect.fnUntraced(function* (
  stored: StoredGraph,
  id: NodeId,
  place: Place,
  at: string,
): Effect.fn.Return<KbNode[], DomainError> {
  const graph = IndexedNodes.over(stored, place.upserts);
  const node = present(graph.get(id), "a node in Trash is in the graph");
  return graph.upserts(
    yield* syncDomain(() => planNodeMove(graph, node, { parent: place.parent }, at)),
  );
});

/**
 * Where a new node would go, for a root whose own place is gone: the top level
 * when that is inside the root itself, as today is inside this week.
 */
const placeFor = Effect.fnUntraced(function* (
  stored: StoredGraph,
  root: NodeId,
  rules: TagRules,
): Effect.fn.Return<Place, DomainError, CaptureTarget> {
  const place = yield* placeOf(undefined, stored, rules);
  if (place.parent === null) return place;
  const graph = IndexedNodes.over(stored, place.upserts);
  return isUnder(graph, place.parent, root) ? namedPlace(null) : place;
});

/** What a restore writes, and what it answers. */
type PlannedRestore = PlannedNodeWrite & { readonly answer: RestoreAnswer };

/**
 * What one `node.restore` writes over `stored` to put `id` back, or `to` where
 * the call says, stated once for the action and a batch of it (`node.batch`).
 * Null when there is no place to go back to: the action then has one chosen
 * ({@link planPlaced}), and a batch, which chooses none, refuses.
 */
export const planRestore = Effect.fn("node.restore.plan")(function* (
  stored: StoredGraph,
  { id, to }: Omit<NodeRestoreInput, "force">,
  at: string,
): Effect.fn.Return<PlannedRestore | null, DomainError> {
  if (!stored.has(id)) return yield* domainError("not_found", `node not found: ${id}`, { id });
  const name = nameIn(stored, id);
  const root = trashRootOf(stored, id);
  if (root === undefined) return yield* refused(`${name} is not in Trash`, { id });

  if (to !== undefined) {
    if (to === SYSTEM_IDS.trash)
      return yield* refused(`${name} is in Trash, which is no place to restore it to`, { id });
    if (to !== null && trashRootOf(stored, to) !== undefined)
      return yield* refused(`${name} cannot go under ${nameIn(stored, to)}, which is in Trash`, {
        id,
      });
    const upserts = yield* movedTo(stored, id, namedPlace(to), at);
    return { upserts, deletes: [], answer: { id, parent: to, how: "to" } };
  }
  if (root !== id)
    return yield* refused(`${name} is in Trash under ${nameIn(stored, root)}`, { id, root });

  const from = trashProvenanceOf(stored.get(id))?.from ?? null;
  const outer = comesOutBefore(stored.get(id), (under) => trashRootOf(stored, under));
  if (from !== null && outer !== undefined) {
    const where = outer === from ? "" : ` under ${nameIn(stored, outer)}`;
    const said = `${name} was under ${nameIn(stored, from)}, which is in Trash${where}`;
    return yield* refused(said, { id, root: outer });
  }

  const graph = IndexedNodes.over(stored);
  const back = yield* syncDomain(() => planReturn(graph, id, at));
  return back === null
    ? null
    : { upserts: graph.upserts(back), deletes: [], answer: { id, parent: from, how: "back" } };
});

/** A batch's refusal of a restore that would have a place chosen for `id`. */
export const noPlaceBack = (stored: StoredGraph, id: NodeId): DomainError =>
  refused(`${nameIn(stored, id)} has no place to go back to: say where in to`, { id });

/** `id`, a root with no place to go back to, put where a new node would go. */
const planPlaced = Effect.fnUntraced(function* (
  stored: StoredGraph,
  id: NodeId,
  at: string,
  rules: TagRules,
): Effect.fn.Return<PlannedRestore, DomainError, CaptureTarget> {
  const place = yield* placeFor(stored, id, rules);
  return {
    upserts: yield* movedTo(stored, id, place, at),
    deletes: [],
    answer: { id, parent: place.parent, how: "placed", ...sayingRestored(place) },
  };
});

export const nodeRestoreEffect = Effect.fn("node.restore")(function* (
  input: NodeRestoreInput,
): Effect.fn.Return<RestoreAnswer, DomainError, KbCtx | KbStore | CaptureTarget> {
  const ctx = yield* KbCtx;
  const at = yield* currentIso;
  const planned = yield* persistPlannedEffect(
    ctx,
    Effect.fnUntraced(function* (stored) {
      return (
        (yield* planRestore(stored, input, at)) ??
        (yield* planPlaced(stored, input.id, at, ctx.rules))
      );
    }),
    forcedBy(input),
  );
  return present(planned, "a restore always writes").answer;
});

/** The fields that decide what is kept, each with what a value of it says: a person's to change. */
const KEPT_BY: Readonly<Record<NodeId, string>> = {
  [SYSTEM_IDS.trashEnabledField]: "whether this store's deletes go to Trash",
  [SYSTEM_IDS.weakField]: "whether a field keeps what its values name",
};

/**
 * Asks for a person where a write changes one of {@link KEPT_BY}, whoever
 * forces it: an agent that could would have a way to delete for good.
 */
export const trashSettingsCheck: ValidationCheck = {
  kind: "validation",
  decide({ writes, confirmed }) {
    if (confirmed) return null;
    const [decides] = writes
      .flatMap(({ before, after }) => changedFields(before, after))
      .flatMap((field) => own(KEPT_BY, field) ?? []);
    return decides === undefined
      ? null
      : {
          code: "approval_required",
          rule: "trash-settings",
          message: `Only a person changes ${decides}`,
        };
  },
};
