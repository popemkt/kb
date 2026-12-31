/**
 * What is in Trash, and what may be deleted for good of it (DESIGN.md →
 * Removal): `trash.list`, and the questions `node.purge` asks of the same
 * nodes (`node-purge.ts`). A page asks the server for both: what a person says
 * yes to is what the store holds, not a page's copy that may be behind it.
 */
import { Effect } from "effect";
import { z } from "zod";
import {
  type GraphRules,
  type ActionDefinition,
  KbCtx,
  NamedNodeSchema,
  SeenSchema,
} from "@kb/contracts";
import {
  addDays,
  currentLocalDate,
  domainError,
  type DomainError,
  formatDay,
  goingWith,
  isContextualRef,
  inTrashOf,
  isTrashOn,
  type NodeId,
  own,
  present,
  refName,
  seenOf,
  type StoredGraph,
  subtreesOf,
  SYSTEM_IDS,
  trashRootOf,
  typeRefsOf,
  walkUp,
  writeRefusalMessage,
} from "@kb/model";
import { type NodeIndex, referrersInto } from "@kb/query";
import { nameIn } from "./trash.ts";
import { personWriteRefusal } from "./write-refusal.ts";

/** How many of the nodes that refer to an item the list names. */
const NAMED_REFERRERS = 3;

/** Nodes that refer to something, as an answer says them. */
export const ReferrersSchema = z.object({
  count: z.number().int(),
  first: z.array(NamedNodeSchema).describe(`the first ${NAMED_REFERRERS} of them`),
});

/** Who refers to each node a question here is about, asked of the index once for all of them. */
type Referrers = ReturnType<NodeIndex["referrersOf"]>;
const ASKED = "who refers to a node was asked before";

/**
 * What a person knows `id`, which refers to something, by: its name, or, of a
 * row that only shows another node and has no words of its own, the name of
 * what it is under.
 */
function knownBy(index: NodeIndex, id: NodeId): string {
  const nodeOf = (at: NodeId) => index.getNode(at);
  const isBare = (at: NodeId) => isContextualRef(nodeOf(at)) && nodeOf(at)?.text.trim() === "";
  const above = [...walkUp(id, (at) => index.stored.parentOf(at))];
  return refName(above.find((at) => !isBare(at)) ?? id, nodeOf);
}

/** The nodes outside `going` that refer to one of it, by what `referrers` says of each. */
export function referrersTo(
  index: NodeIndex,
  referrers: Referrers,
  going: ReadonlySet<NodeId>,
): z.infer<typeof ReferrersSchema> {
  const by = referrersInto(referrers, going);
  const named = (id: NodeId) => ({ id, text: knownBy(index, id) });
  return { count: by.length, first: by.slice(0, NAMED_REFERRERS).map(named) };
}

/**
 * Why `members` may not be deleted for good with what is `going`, whoever asks
 * and forces it, or null when they may: a value would lose its field, or a node
 * its tag, and nobody could see it.
 */
export function inUse(
  index: NodeIndex,
  referrers: Referrers,
  members: Iterable<NodeId>,
  going: ReadonlySet<NodeId>,
): { readonly id: NodeId; readonly message: string } | null {
  for (const id of members) {
    const users = present(referrers.get(id), ASKED).filter((by) => {
      const node = going.has(by) ? undefined : index.getNode(by);
      return (
        node !== undefined && (own(node.props, id) !== undefined || typeRefsOf(node).includes(id))
      );
    });
    if (users.length === 0) continue;
    const [nodes, them] =
      users.length === 1 ? ["1 node", "that node"] : [`${users.length} nodes`, "them"];
    const message = `${nameIn(index.stored, id)} is used on ${nodes}. Take it off ${them} first, or leave it in Trash.`;
    return { id, message };
  }
  return null;
}

export const trashListDef = {
  id: "trash.list",
  title: "List what is in Trash",
  description:
    "List what is in Trash, in its order there: each node that was put there, with how many " +
    "nodes went with it (itself among them), the day it went, the node it was under, which " +
    "nodes outside it refer to it or to a node under it, and why it cannot be deleted for good, " +
    "if it cannot. node.restore takes one out. Asked for some of them, by ids or by " +
    "olderThanDays, the answer also says who refers to them taken together, and what they hold " +
    "(seen), which node.purge must carry.",
  mode: { kind: "read" } as const,
  inputSchema: z.object({
    ids: z
      .array(z.string())
      .min(1)
      .optional()
      .describe("only these nodes, each in Trash by itself or under one that is"),
    olderThanDays: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe("only what was put there more than this many days ago"),
  }),
  outputSchema: z.object({
    on: z.boolean().describe("whether what is deleted goes to Trash in this store"),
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
        referrers: ReferrersSchema,
        refused: z
          .string()
          .nullable()
          .describe("why it cannot be deleted for good with the others listed; null when it can"),
      }),
    ),
    referrers: ReferrersSchema.optional().describe(
      "of the items asked for, taken together: which nodes outside all of them refer to one",
    ),
    seen: SeenSchema.optional().describe("what the items asked for hold: node.purge's seen"),
  }),
} satisfies ActionDefinition;

type TrashListInput = z.infer<typeof trashListDef.inputSchema>;
type TrashItem = z.infer<typeof trashListDef.outputSchema>["items"][number];
/** An item of the list and every node it is, itself first. */
type Members = ReadonlyMap<NodeId, ReadonlySet<NodeId>>;

/**
 * Each of `ids`, less one that is under another of them, with every node it
 * is. It fails for one that is not in Trash.
 */
export const inTrash = Effect.fnUntraced(function* (
  stored: StoredGraph,
  ids: readonly NodeId[],
): Effect.fn.Return<Members, DomainError> {
  for (const id of ids) {
    if (!stored.has(id)) return yield* domainError("not_found", `node not found: ${id}`, { id });
    if (trashRootOf(stored, id) === undefined)
      return yield* domainError("conflict", `${nameIn(stored, id)} is not in Trash`, { id });
  }
  const all = subtreesOf(stored, ids);
  const tops = ids.filter((id) => !all.has(stored.parentOf(id) ?? SYSTEM_IDS.trash));
  return new Map(tops.map((id) => [id, subtreesOf(stored, [id])]));
});

/** Every node that is in Trash by itself, in the order it is there. */
const rootsIn = ({ trashed }: Pick<NodeIndex, "trashed">): readonly NodeId[] =>
  [...trashed].flatMap(([id, root]) => (id === root ? [id] : []));

/** Why each of `items` cannot be deleted for good with the rest of them, for those that cannot. */
function refusals(
  rules: GraphRules,
  index: NodeIndex,
  referrers: Referrers,
  items: Members,
): ReadonlyMap<NodeId, string> {
  const stays = new Map<NodeId, string>();
  const going = new Set([...items.values()].flatMap((members) => [...members]));
  const leave = (item: NodeId, members: ReadonlySet<NodeId>, why: string): void => {
    stays.set(item, why);
    for (const id of members) going.delete(id);
  };
  for (const [item, members] of items) {
    const refusal = personWriteRefusal({ upserts: [], removes: [...members] }, index, rules);
    if (refusal !== null)
      leave(item, members, "message" in refusal ? refusal.message : writeRefusalMessage(refusal));
  }
  // One that stays may use a field or a tag of another, which then stays too.
  for (let before = -1; before !== stays.size;) {
    before = stays.size;
    for (const [item, members] of items) {
      const why = stays.has(item) ? null : inUse(index, referrers, members, going);
      if (why !== null) leave(item, members, why.message);
    }
  }
  return stays;
}

export const trashListEffect = Effect.fn("trash.list")(function* ({
  ids,
  olderThanDays,
}: TrashListInput): Effect.fn.Return<
  z.infer<typeof trashListDef.outputSchema>,
  DomainError,
  KbCtx
> {
  const { index, rules } = yield* KbCtx;
  const { stored } = index;
  const standing = (id: NodeId) => present(inTrashOf(stored, id), "what is listed is in Trash");
  const since = formatDay(addDays(yield* currentLocalDate, -(olderThanDays ?? 0)));
  const items = new Map(
    [...(yield* inTrash(stored, ids ?? rootsIn(index)))].filter(
      ([id]) => olderThanDays === undefined || (standing(id).at ?? since) < since,
    ),
  );
  const all = goingWith(stored, items.keys());
  const referrers = index.referrersOf(all);
  const stays = refusals(rules, index, referrers, items);
  const nameOf = (id: NodeId) => refName(id, (of) => index.getNode(of));
  const itemOf = ([id, members]: [NodeId, ReadonlySet<NodeId>]): TrashItem => {
    const { root, at, from: left } = standing(id);
    const from = root === id ? left : (stored.parentOf(id) ?? null);
    return {
      id,
      text: nameOf(id),
      nodes: members.size,
      at,
      from: from === null ? null : { id: from, text: stored.has(from) ? nameOf(from) : null },
      referrers: referrersTo(index, referrers, goingWith(stored, [id])),
      refused: stays.get(id) ?? null,
    };
  };
  const list = { on: isTrashOn(stored), items: [...items].map(itemOf) };
  if (ids === undefined && olderThanDays === undefined) return list;
  return {
    ...list,
    referrers: referrersTo(index, referrers, all),
    seen: seenOf([...all].map((id) => ({ before: stored.get(id), after: undefined }))),
  };
});
