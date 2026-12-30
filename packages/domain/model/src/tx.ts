import { canonicalJson } from "./canonical.ts";
import { cardinalityOf } from "./field-type.ts";
import { valueConformanceError } from "./field-value.ts";
import { personRef, type Actor, type PersonRef } from "./actor.ts";
import { forestError } from "./forest.ts";
import { CREATION_FIELDS, type KbNode, type NodeId } from "./model.ts";
import { own } from "./own.ts";
import type { StoredGraph } from "./store-state.ts";
import { TxOver } from "./tx-over.ts";
import { trashRootOf } from "./trash.ts";
import { docsViewNameError, docsViewNameOf, isDocsView } from "./view-node.ts";

/**
 * One store transaction: the nodes to write and the ids to drop. The shape
 * the domain validates, so it is authored here rather than on the port that
 * transports it.
 */
export interface StoreTx {
  upserts: KbNode[];
  deletes: NodeId[];
}

/** Read the final nodes without copying the rest of the graph. */
export function nodesAfter(
  before: (id: NodeId) => KbNode | undefined,
  tx: { readonly upserts: readonly KbNode[]; readonly deletes: readonly NodeId[] },
) {
  const deleted = new Set(tx.deletes);
  const written = new Map(tx.upserts.map((node) => [node.id, node]));
  return (id: NodeId) => (deleted.has(id) ? undefined : (written.get(id) ?? before(id)));
}

/** One node a call writes: as it was (absent when new) and as it will be (absent when deleted). */
export interface NodeWrite {
  readonly before: KbNode | undefined;
  readonly after: KbNode | undefined;
}

function sameValues(
  a: KbNode["props"][string] | undefined,
  b: KbNode["props"][string] | undefined,
) {
  return JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
}

/** The fields whose values differ between `before` and `after`. */
export function changedFields(
  before: Pick<KbNode, "props"> | undefined,
  after: Pick<KbNode, "props"> | undefined,
): string[] {
  const fields = new Set([...Object.keys(before?.props ?? {}), ...Object.keys(after?.props ?? {})]);
  return [...fields].filter(
    (field) => !sameValues(own(before?.props, field), own(after?.props, field)),
  );
}

/** Each node a transaction writes, against the state it will apply to. */
export function writesOf(tx: StoreTx, nodeOf: (id: NodeId) => KbNode | undefined): NodeWrite[] {
  return [
    ...tx.upserts.map((after) => ({ before: nodeOf(after.id), after })),
    ...tx.deletes.map((id) => ({ before: nodeOf(id), after: undefined })),
  ];
}

/** `previous` with `tx` applied: deletes first, then upserts replace whole nodes. */
export function applyTx(previous: readonly KbNode[], tx: StoreTx): Map<NodeId, KbNode> {
  const next = new Map(previous.map((node) => [node.id, node]));
  for (const id of tx.deletes) next.delete(id);
  for (const node of tx.upserts) next.set(node.id, node);
  return next;
}

/**
 * The transaction that turns `previous` into `next`.
 *
 * The inverse of applying one, and it lives beside it for that reason: the
 * only place that needs a diff is an ingest path that was handed a whole node
 * set instead of the transaction that produced it (an external process wrote
 * the store). Everything downstream — the log, the index, the wire — speaks
 * transactions, so the conversion happens once, here, in node terms.
 */
export function diffTx(previous: ReadonlyArray<KbNode>, next: ReadonlyArray<KbNode>): StoreTx {
  const before = new Map(previous.map((node) => [node.id, node]));
  const upserts: KbNode[] = [];
  const deletes: NodeId[] = [];
  const seen = new Set<NodeId>();
  for (const node of next) {
    seen.add(node.id);
    const prev = before.get(node.id);
    if (prev === undefined || canonicalJson(prev) !== canonicalJson(node)) upserts.push(node);
  }
  for (const id of before.keys()) {
    if (!seen.has(id)) deletes.push(id);
  }
  return { upserts, deletes };
}

/**
 * The first value a transaction writes that its field cannot hold.
 *
 * "Writes" is the upserted node's values that its stored version did not hold
 * under the same field — an upsert replaces the whole node, so the unchanged
 * rest of it is carried, not written. Checking only the written values is what
 * keeps a store with legacy values editable: renaming a node never fails over
 * a value it has held since before its field was typed. A node the
 * transaction puts back held what it is put back with (`TxOver.heldOf`).
 *
 * A field declared `cardinality: one` holds at most one value, so a write
 * that leaves it holding two is refused — whether it appended a second value
 * or replaced one without removing the other. The same scoping applies: a
 * field that already held two before its declaration is not rechecked until a
 * transaction writes to it.
 *
 * GAP [[01M39YM7VRD0K4H70E48R71VRP]] — values already stored are not
 * rechecked, so a retype or a delete in `tx` can strand them.
 */
function writtenValueError(next: TxOver): string | null {
  for (const node of next.written.values()) {
    const stored = next.heldOf(node.id)?.props;
    for (const [fieldId, values] of Object.entries(node.props)) {
      if (CREATION_FIELDS.includes(fieldId)) continue;
      const before = own(stored, fieldId) ?? [];
      const held = new Set(before.map((value) => canonicalJson(value)));
      const written = values.filter((value) => !held.has(canonicalJson(value)));
      for (const value of written) {
        const err = valueConformanceError(fieldId, value, next);
        if (err !== null) return `node ${node.id}: ${err}`;
      }
      // Changed, not merely new: [v] -> [v, v] writes no new value but is a
      // second one all the same.
      const changed = canonicalJson(values) !== canonicalJson(before);
      if (changed && values.length > 1) {
        if (cardinalityOf(next.get(fieldId)?.props, (id) => next.get(id)) === "one") {
          return `node ${node.id}: field ${fieldId} holds one value and would hold ${values.length}`;
        }
      }
    }
  }
  return null;
}

/**
 * The first docs view a transaction names that its name cannot name
 * (`docsViewNameError`). Scoped like the value check: only a node the
 * transaction makes a docs view, or renames while it is one, is checked, so
 * a store that already holds a bad name stays editable and `docs.check`
 * reports it.
 *
 * The rest of a view node's settings are not checked here: the check that
 * would (`@kb/views`' `viewNodeFor`) needs the view keys, which build on
 * this package, so only `view.propose` runs it.
 * GAP [[01M40X308W34T0PGSN12S9K2K2]]
 */
function writtenDocsViewNameError(next: TxOver): string | null {
  for (const node of next.written.values()) {
    if (!isDocsView(node)) continue;
    const was = next.heldOf(node.id);
    if (was !== undefined && isDocsView(was) && docsViewNameOf(was) === docsViewNameOf(node))
      continue;
    // One in Trash takes no name, as with a field's: `meantBy` finds this one before it.
    const live = [...next.values()].filter(
      (other) => isDocsView(other) && trashRootOf(next, other.id) === undefined,
    );
    const err = docsViewNameError(node, live);
    if (err !== null) return `node ${node.id}: ${err}`;
  }
  return null;
}

/**
 * Validate the graph `tx` would leave over `base` before it can be
 * persisted: the outline is a forest (every child exists, has one parent, no
 * cycles, no orphaned descendants), every value the transaction writes
 * conforms to its field, and every docs view it names or renames has a name
 * of its own. Over a forest it reads what the transaction reaches, not the
 * store. `putBack` are the nodes among its upserts it puts back as a store
 * held them (`node.putBack`): what they held then is not written now, so it
 * is not judged, while their place in the outline is.
 */
export function txIntegrityError(
  base: StoredGraph,
  tx: StoreTx,
  putBack: readonly KbNode[] = [],
): string | null {
  const next = new TxOver(base, tx, putBack);
  return forestError(next) ?? writtenValueError(next) ?? writtenDocsViewNameError(next);
}

/**
 * One committed transaction as the log records it.
 *
 * `rev` is the log's position, so a client that has seen `rev` knows exactly
 * what it is missing; `origin` is the client that caused the write, carried so
 * a watcher can recognise the confirming echo of its own optimistic apply
 * rather than so the server can skip it. `at` is the caller's `Clock` reading:
 * the log is synchronous, and the seam that owns time is an Effect service.
 * `actor` is who made the call that committed it, when an invocation did; it
 * is recorded for later use, and nothing decides by it. `person` is the
 * person an identity provider named behind that call, when one did (who
 * added an expense on a shared server, where every page is `human`).
 * `session` is the tab
 * session that call was made in, when it named one: what a person's tab, or
 * an agent working in it, wrote there. `via` is the caller's own label for the
 * work that call belonged to, when it stated one (an agent session, a job):
 * kb records it and never reads it. `callId` is the call's own id, when its
 * caller gave it one to be able to send it again.
 */
export interface KbTx {
  rev: number;
  ops: StoreTx;
  at: string;
  origin?: string;
  actor?: Actor;
  person?: PersonRef;
  session?: string;
  via?: string;
  callId?: string;
}

/**
 * The transaction a tail records at `rev`: the ops, and the caller's half of
 * the record, with no key for what the caller did not say.
 */
export function recordedTx(
  rev: number,
  ops: StoreTx,
  record: {
    readonly at: string;
    readonly origin?: string;
    readonly actor?: Actor;
    readonly person?: PersonRef;
    readonly session?: string;
    readonly via?: string;
    readonly callId?: string;
  },
): KbTx {
  return {
    rev,
    ops,
    at: record.at,
    ...(record.origin === undefined ? {} : { origin: record.origin }),
    ...(record.actor === undefined ? {} : { actor: record.actor }),
    ...(record.person === undefined ? {} : { person: personRef(record.person) }),
    ...(record.session === undefined ? {} : { session: record.session }),
    ...(record.via === undefined ? {} : { via: record.via }),
    ...(record.callId === undefined ? {} : { callId: record.callId }),
  };
}
