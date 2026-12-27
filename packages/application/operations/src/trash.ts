/**
 * What a person or an agent does about Trash (DESIGN.md → Removal):
 * `node.restore` takes a node out of it, and `trash.list` says what is in it.
 * What being there means, and where a node goes back to, is `@kb/model`'s
 * (`trash.ts`); a move in is any move under `sys.trash`.
 */
import { Effect } from "effect";
import { z } from "zod";
import { type ActionDefinition, type CaptureTarget, KbCtx, type KbStore } from "@kb/contracts";
import {
  currentIso,
  domainError,
  type DomainError,
  excerptOf,
  isUnder,
  type KbNode,
  type NodeId,
  planNodeMove,
  planReturn,
  present,
  refName,
  type StoredGraph,
  syncDomain,
  SYSTEM_IDS,
  trashedIn,
  trashProvenanceOf,
  trashRootOf,
} from "@kb/model";
import { forcedBy, type PlannedNodeWrite } from "./actions.ts";
import {
  NamedNodeSchema,
  namedPlace,
  type Place,
  placedGraph,
  placeOf,
  RestoredSchema,
  sayingRestored,
} from "./place.ts";
import { persistPlannedEffect } from "./session.ts";

export const nodeRestoreDef = {
  id: "node.restore",
  title: "Restore node",
  description:
    "Take a node out of Trash (the node sys.trash; node.update with that parent puts one in), " +
    "with everything under it. It goes back under the node it was under, at its old place there " +
    "(how: back). When that node is gone, or is inside it now, or nothing says where it was, it " +
    "goes where a new node with no parent goes (placed), and the answer's parent says where. When " +
    "that node is itself in Trash the call is refused: restore that one first, or say where in " +
    "to. A node inside one that is in Trash comes out alone only with to. node.delete does not go " +
    "through Trash, so what it deleted cannot be restored here.",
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
const nameIn = (stored: StoredGraph, id: NodeId): string =>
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
  const { graph, upserts } = placedGraph(stored, place.upserts);
  const node = present(graph.get(id), "a node in Trash is in the graph");
  return upserts(yield* syncDomain(() => planNodeMove(graph, node, { parent: place.parent }, at)));
});

/**
 * Where a new node would go, for a root whose own place is gone: the top level
 * when that is inside the root itself, as today is inside this week.
 */
const placeFor = Effect.fnUntraced(function* (
  stored: StoredGraph,
  root: NodeId,
): Effect.fn.Return<Place, DomainError, CaptureTarget> {
  const place = yield* placeOf(undefined, stored);
  if (place.parent === null) return place;
  const { graph } = placedGraph(stored, place.upserts);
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
  const outer = from === null ? undefined : trashRootOf(stored, from);
  if (from !== null && outer !== undefined && outer !== id) {
    const where = outer === from ? "" : ` under ${nameIn(stored, outer)}`;
    const said = `${name} was under ${nameIn(stored, from)}, which is in Trash${where}`;
    return yield* refused(said, { id, root: outer });
  }

  const { graph, upserts } = placedGraph(stored, []);
  const back = yield* syncDomain(() => planReturn(graph, id, at));
  return back === null
    ? null
    : { upserts: upserts(back), deletes: [], answer: { id, parent: from, how: "back" } };
});

/** A batch's refusal of a restore that would have a place chosen for `id`. */
export const noPlaceBack = (stored: StoredGraph, id: NodeId): DomainError =>
  refused(`${nameIn(stored, id)} has no place to go back to: say where in to`, { id });

/** `id`, a root with no place to go back to, put where a new node would go. */
const planPlaced = Effect.fnUntraced(function* (
  stored: StoredGraph,
  id: NodeId,
  at: string,
): Effect.fn.Return<PlannedRestore, DomainError, CaptureTarget> {
  const place = yield* placeFor(stored, id);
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
      return (yield* planRestore(stored, input, at)) ?? (yield* planPlaced(stored, input.id, at));
    }),
    forcedBy(input),
  );
  return present(planned, "a restore always writes").answer;
});

/** How many of the nodes that refer to an item the list names. */
const NAMED_REFERRERS = 3;

export const trashListDef = {
  id: "trash.list",
  title: "List what is in Trash",
  description:
    "List what is in Trash, in its order there: each node that was put there, with how many " +
    "nodes went with it (itself among them), the day it went, the node it was under, and which " +
    "nodes outside it refer to it or to a node under it. node.restore takes one out.",
  mode: { kind: "read" } as const,
  inputSchema: z.object({}),
  outputSchema: z.object({
    items: z.array(
      NamedNodeSchema.extend({
        nodes: z.number().int().describe("how many nodes it is, itself among them"),
        at: z.string().nullable().describe("the day it was put there; null when nothing says"),
        from: z
          .object({ id: z.string(), text: z.string().nullable().describe("null when it is gone") })
          .nullable()
          .describe(
            "the node it was under; null for the top level, or with no at, when nothing says",
          ),
        referrers: z.object({
          count: z.number().int(),
          first: z.array(NamedNodeSchema).describe(`the first ${NAMED_REFERRERS} of them`),
        }),
      }),
    ),
  }),
} satisfies ActionDefinition;

type TrashItem = z.infer<typeof trashListDef.outputSchema>["items"][number];

export const trashListEffect = Effect.fn("trash.list")(function* (): Effect.fn.Return<
  z.infer<typeof trashListDef.outputSchema>,
  never,
  KbCtx
> {
  const { index } = yield* KbCtx;
  const named = (id: NodeId) => ({ id, text: refName(id, (at) => index.getNode(at)) });
  const itemOf = (root: NodeId, members: ReadonlySet<NodeId>): TrashItem => {
    const said = trashProvenanceOf(index.getNode(root));
    const from = said?.from ?? null;
    const referrers = [...new Set([...members].flatMap((id) => index.referrersOf(id)))]
      .filter((id) => !members.has(id))
      .toSorted();
    return {
      ...named(root),
      nodes: members.size,
      at: said?.at ?? null,
      from:
        from === null
          ? null
          : { id: from, text: index.getNode(from) === undefined ? null : named(from).text },
      referrers: {
        count: referrers.length,
        first: referrers.slice(0, NAMED_REFERRERS).map(named),
      },
    };
  };
  const members = new Map<NodeId, Set<NodeId>>();
  for (const [id, root] of trashedIn(index.stored)) {
    const held = members.get(root);
    if (held === undefined) members.set(root, new Set([id]));
    else held.add(id);
  }
  return { items: [...members].map(([root, held]) => itemOf(root, held)) };
});
