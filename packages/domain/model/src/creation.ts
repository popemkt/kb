/**
 * Creation record (DESIGN.md → write protection): weak creator ref
 * (`sys.f.createdBy`) + changed checkbox (`sys.f.changedByOthers`), written
 * only by the commit; caller-supplied values are ignored, never refused.
 */
import { CREATION_FIELDS, SYSTEM_IDS, type KbNode, type NodeId } from "./model.ts";
import type { NodeLike } from "./node-like.ts";
import { own } from "./own.ts";
import type { StoredGraph } from "./store-state.ts";
import { changedFields, type StoreTx } from "./tx.ts";

export interface CreationRecord {
  readonly by: NodeId;
  readonly changed: boolean;
}

/**
 * Creation record on `node`, or null when unknown. `changed` speaks for this
 * node only (uninstall checks every node under a deleted subtree). When in
 * doubt about `changed`, returns true so uninstall keeps the node.
 */
export function creationOf(node: Pick<NodeLike, "props"> | undefined): CreationRecord | null {
  const by = own(node?.props, SYSTEM_IDS.createdByField);
  if (by?.length !== 1 || by[0]?.t !== "ref" || by[0].v === "") return null;
  const mark = own(node?.props, SYSTEM_IDS.changedByOthersField);
  const changed =
    mark !== undefined &&
    mark.length > 0 &&
    !(mark.length === 1 && mark[0]?.t === "bool" && !mark[0].v);
  return { by: by[0].v, changed };
}

export const creationProps = ({ by, changed }: CreationRecord): KbNode["props"] => ({
  [SYSTEM_IDS.createdByField]: [{ t: "ref", v: by }],
  ...(changed ? { [SYSTEM_IDS.changedByOthersField]: [{ t: "bool", v: true }] } : {}),
});

/** `node` without `CREATION_FIELDS` in its props, or `node` itself when neither is present. */
export function withoutCreationFields<N extends Pick<KbNode, "props">>(node: N): N {
  if (!CREATION_FIELDS.some((field) => own(node.props, field) !== undefined)) return node;
  const props = Object.fromEntries(
    Object.entries(node.props).filter(([field]) => !CREATION_FIELDS.includes(field)),
  );
  return { ...node, props };
}

function callerMarkedChanged(node: Pick<NodeLike, "props">): boolean {
  const mark = own(node.props, SYSTEM_IDS.changedByOthersField);
  return mark?.length === 1 && mark[0]?.t === "bool" && mark[0].v;
}

export type CreationChanges = ReadonlyMap<NodeId, CreationRecord | null>;

export interface CreationContext {
  readonly actor: NodeId | null;
  readonly putBack?: ReadonlySet<NodeId>;
  readonly hostUpkeep?: boolean;
  readonly markedChanged?: ReadonlySet<NodeId>;
}

function matchesCreation(node: Pick<KbNode, "props">, wanted: CreationRecord | null): boolean {
  const by = own(node.props, SYSTEM_IDS.createdByField);
  const mark = own(node.props, SYSTEM_IDS.changedByOthersField);
  if (wanted === null) return by === undefined && mark === undefined;
  if (by?.length !== 1 || by[0]?.t !== "ref" || by[0].v !== wanted.by) return false;
  return wanted.changed
    ? mark?.length === 1 && mark[0]?.t === "bool" && mark[0].v
    : mark === undefined;
}

function changedByOthers(
  before: KbNode,
  next: KbNode,
  creator: NodeId,
  priorNodes: StoredGraph,
): boolean {
  if (before.text !== next.text) return true;
  if (changedFields(before, next).some((field) => !CREATION_FIELDS.includes(field))) return true;
  const had = new Set(before.children);
  return next.children.some(
    (child) => !had.has(child) && creationOf(priorNodes.get(child))?.by !== creator,
  );
}

function wantedCreation(
  previous: KbNode | undefined,
  next: KbNode,
  before: StoredGraph,
  { actor, putBack, hostUpkeep, markedChanged }: CreationContext,
): CreationRecord | null {
  if (previous === undefined) {
    if (putBack?.has(next.id) === true) {
      const held = creationOf(next);
      return held === null ? null : { by: held.by, changed: true };
    }
    return actor === null
      ? null
      : {
          by: actor,
          changed: markedChanged?.has(next.id) === true || callerMarkedChanged(next),
        };
  }
  const prior = creationOf(previous);
  if (prior === null) return null;
  const changed =
    prior.changed ||
    markedChanged?.has(next.id) === true ||
    (hostUpkeep !== true &&
      actor !== prior.by &&
      changedByOthers(previous, next, prior.by, before));
  return changed === prior.changed ? prior : { by: prior.by, changed: true };
}

/** What the commit of `tx` over `before` writes in `CREATION_FIELDS`. */
export function creationChangesOf(
  tx: StoreTx,
  before: StoredGraph,
  ctx: CreationContext,
): CreationChanges {
  const changes = new Map<NodeId, CreationRecord | null>();
  for (const next of tx.upserts) {
    const wanted = wantedCreation(before.get(next.id), next, before, ctx);
    if (!matchesCreation(next, wanted)) changes.set(next.id, wanted);
  }
  return changes;
}
