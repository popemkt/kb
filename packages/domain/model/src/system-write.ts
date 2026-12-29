/**
 * Which writes to a system node are a person's to make (DESIGN.md → Data
 * model → write protection; AGENTS.md → Data-plane freedom).
 *
 * A `sys.*` node is seeded, and its owner's code reads its id and what it
 * ships: the ids its seeded lists hold, in order. That is all the rule
 * keeps. Ownership follows the id, so the rule needs no record of what was
 * seeded: a `sys.*` id in a seeded node's list is its owner's, and any other
 * id there is a person's.
 *
 * - **Its text is the person's.** A label is cosmetic; code names the node by
 *   its id, and the seed keeps an edited label on every open.
 * - **Its lists are additive.** Its children, its tag's template, what its
 *   tag extends and the views it is shown in
 *   ({@link ADDITIVE_FIELDS}) take a person's ids anywhere among the
 *   seeded ones, and give them back. Each keeps every `sys.*` id it
 *   held, in the order it held them ({@link isShipped}).
 * - **Its settings are the person's.** A system field that carries
 *   `sys.f.configures`, naming the node, their list `sys.extensions` (every
 *   extension's node) or a kind the node is (`sys.tag`: every tag), is a
 *   setting of it, written like any field's values on any node. The field
 *   must itself be a system field: only the owner's `force` mints or
 *   retargets one, so a field anyone may add cannot declare itself a setting
 *   of a node it does not own. The switch (`sys.f.extension.enabled`) is a
 *   setting like any other, and `extension.switch` writes it through the
 *   same rule.
 * - **The rest is its owner's.** Minting or deleting a system node, its place
 *   (the list that holds it, a person's node's too, and its rank there), its
 *   creation stamp, and the values of any other field are written only with
 *   `force`.
 *
 * The rule is actor-neutral: "a person" is whoever makes the call, so an
 * agent over MCP or HTTP, a family's action and a reaction write under it
 * as the page does. It says only what the commit refuses; the guards,
 * intercepts and approvals a call passes through apply as they did.
 *
 * One statement for every surface. The commit refuses a transaction that
 * breaks it ({@link systemTxRefusal}, read by `persistEffect` in
 * `@kb/operations`, its one owner), on the server and on the page's replica
 * alike, and the page's field rows read {@link isWritableField} to offer an
 * edit only where the write would land.
 */
import { SYSTEM_IDS, isExtensionNodeId, isSysPrefixed, type KbNode, type NodeId } from "./model.ts";
import { changedFields } from "./tx.ts";
import { keepsOrder, movedIn } from "./kept-order.ts";
import { refValuesOf, typeRefsOf, type NodeLike } from "./node-like.ts";
import type { JudgedWrite } from "./trash-write.ts";
import type { HostRefusal, SystemRefusal } from "./write-refusal.ts";

/**
 * The node a setting is checked against: its id, and its props where they
 * are at hand (its kinds, `sys.f.type`, are what a setting of a kind reads).
 */
export interface Configured {
  readonly id: NodeId;
  readonly props?: NodeLike["props"];
}

/** How a write finds the nodes it is checked against: the graph before it. */
export type NodeOf = (id: NodeId) => Pick<NodeLike, "props"> | undefined;

/**
 * Whether the field `fieldId` (its node `fieldNode`) is a setting of
 * `node`: a system field whose `sys.f.configures` names that node, names
 * `sys.extensions` where the node is an extension's, or names a kind the
 * node is (one of its `sys.f.type` refs: `sys.tag` for every tag).
 */
export function configures(
  fieldId: NodeId,
  fieldNode: Pick<NodeLike, "props"> | undefined,
  node: Configured,
): boolean {
  if (!isSysPrefixed(fieldId)) return false;
  const named = refValuesOf(fieldNode, SYSTEM_IDS.configuresField);
  const kinds = node.props === undefined ? [] : typeRefsOf({ props: node.props });
  return named.some((target) =>
    target === SYSTEM_IDS.extensionsRoot
      ? isExtensionNodeId(node.id)
      : target === node.id || kinds.includes(target),
  );
}

/**
 * How a person may write values of the field `fieldId` (its node
 * `fieldNode`) on `node`: `closed` without force (a system node's field
 * that is not one of its settings), `managed` deliberately (a family writes
 * them, `sys.f.managedBy` names it, and the page asks for the step), or
 * `open`. Managed is friction, not a lock: the commit admits a person's
 * write of a managed value as any other, and the family's constraints say
 * what a value may be.
 */
export type FieldWriting =
  | { readonly kind: "open" }
  | { readonly kind: "managed"; readonly family: NodeId }
  | { readonly kind: "closed" };

export function fieldWriting(
  node: Configured,
  fieldId: NodeId,
  fieldNode: Pick<NodeLike, "props"> | undefined,
): FieldWriting {
  if (isSysPrefixed(node.id) && !configures(fieldId, fieldNode, node)) return { kind: "closed" };
  const [family] = refValuesOf(fieldNode, SYSTEM_IDS.managedByField);
  return family === undefined ? { kind: "open" } : { kind: "managed", family };
}

/**
 * Whether a person may write values of the field `fieldId` on `node`
 * without force ({@link fieldWriting}: anything but `closed`).
 */
export function isWritableField(
  node: Configured,
  fieldId: NodeId,
  fieldNode: Pick<NodeLike, "props"> | undefined,
): boolean {
  return fieldWriting(node, fieldId, fieldNode).kind !== "closed";
}

/**
 * The fields whose values on a system node are a list a person may add to: a
 * tag's template, `sys.f.fields`, the tags it extends, `sys.f.extends`, and the
 * views any node is shown in, `sys.f.views`.
 * The seed unions what it ships into each of them (`ensureSystemSeed`).
 */
export const ADDITIVE_FIELDS: ReadonlySet<NodeId> = new Set([
  SYSTEM_IDS.fieldsField,
  SYSTEM_IDS.extendsField,
  SYSTEM_IDS.viewsField,
]);

/**
 * Whether `id`, a value of an {@link ADDITIVE_FIELDS} field of the node
 * `holder`, is what `holder`'s owner ships there: a system id on a system node.
 * The commit keeps it, in its place; any other id there is a person's, theirs
 * to take back.
 */
export function isShipped(holder: NodeId, id: NodeId): boolean {
  return isSysPrefixed(holder) && isSysPrefixed(id);
}

/** The node ids `values` hold: what an additive field's list is made of. */
const idsOf = (values: KbNode["props"][string] | undefined): NodeId[] =>
  (values ?? []).flatMap((value) => (value.t === "ref" ? [value.v] : []));

/**
 * Why writing `next` over `before` (the node as the graph holds it now,
 * absent for a new one) is not a person's to make without force, or null
 * when it is, as far as the node itself tells: its children are theirs to
 * change but for the system nodes among them ({@link systemTxRefusal}). A
 * node that is not a system node is always theirs. A system node takes a new
 * text, a person's ids in its additive fields, and the values of the fields
 * that configure it, as `fieldOf` reads those fields; minting one is never a
 * person's write.
 */
export function systemWriteRefusal(
  before: KbNode | undefined,
  next: KbNode,
  fieldOf: NodeOf,
): SystemRefusal | null {
  if (!isSysPrefixed(next.id)) return null;
  const id = next.id;
  if (before === undefined) return { rule: "mint", id };
  if (before.order !== next.order) return { rule: "place", id };
  if (before.createdAt !== next.createdAt) return { rule: "stamp", id };
  for (const field of changedFields(before, next)) {
    if (ADDITIVE_FIELDS.has(field)) {
      if (
        !keepsOrder(idsOf(before.props[field]), idsOf(next.props[field]), (v) => isShipped(id, v))
      )
        return { rule: "list", id, field };
    } else if (!isWritableField(before, field, fieldOf(field))) {
      return { rule: "setting", id, field };
    }
  }
  return null;
}

/**
 * Why committing `write` over the graph `nodeOf` reads is not a person's to
 * make without force, or null when it is: the removal of a system node, an
 * upsert {@link systemWriteRefusal} refuses, or a list, whoever's, that moves
 * a system node the graph holds ({@link movedIn}). A removal is asked first:
 * the transaction that removes a seeded node also takes it from its parent's
 * list, and the node removed is what the write is about. Each refusal names
 * that node, and not the one whose list held it.
 */
export function systemTxRefusal(
  { upserts, removes }: JudgedWrite,
  nodeOf: (id: NodeId) => KbNode | undefined,
): SystemRefusal | null {
  const removed = removes.find((id) => isSysPrefixed(id));
  if (removed !== undefined) return { rule: "delete", id: removed };
  const placed = (id: NodeId) => isSysPrefixed(id) && nodeOf(id) !== undefined;
  for (const next of upserts) {
    const before = nodeOf(next.id);
    const refusal = systemWriteRefusal(before, next, nodeOf);
    if (refusal !== null) return refusal;
    const moved = movedIn(before?.children ?? [], next.children, placed);
    if (moved !== undefined) return { rule: "place", id: moved };
  }
  return null;
}

/**
 * The fields only the commit writes: a caller may not add, change or clear
 * them on any node, `--force` and `systemWrites: "system"` included. A
 * caller's transaction is judged here; the commit's own notes are not.
 */
const HOST_ONLY_FIELDS: ReadonlySet<NodeId> = new Set([SYSTEM_IDS.creationField]);

const sameFieldValues = (
  a: KbNode["props"][string] | undefined,
  b: KbNode["props"][string] | undefined,
): boolean => JSON.stringify(a ?? []) === JSON.stringify(b ?? []);

/**
 * Why a caller's write to `write` touches a host-only field (`HOST_ONLY_FIELDS`),
 * or null when it does not. Putting back a deleted node (`putsBack` names the
 * ids) or a whole store back (`statePutBack`) restores what the store held, so
 * it is not judged as a new write.
 */
export function hostOnlyFieldRefusal(
  write: { readonly upserts: readonly KbNode[] },
  before: (id: NodeId) => Pick<KbNode, "props"> | undefined,
  options: {
    readonly putBack?: ReadonlySet<NodeId>;
    readonly statePutBack?: boolean;
  } = {},
): HostRefusal | null {
  if (options.statePutBack === true) return null;
  for (const next of write.upserts) {
    if (options.putBack?.has(next.id) === true) continue;
    const previous = before(next.id);
    for (const field of HOST_ONLY_FIELDS) {
      if (!sameFieldValues(previous?.props[field], next.props[field])) {
        return { rule: "host_only", id: next.id, field };
      }
    }
  }
  return null;
}
