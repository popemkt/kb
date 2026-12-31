/**
 * A script's call, decided against what its run may reach (DESIGN.md →
 * Sandbox → Grants): the grant its host stamped on the call, and the node
 * the run is for. The invoke core asks this for every call made as the
 * `script` actor, from either host — the page's frame and the server's
 * runs alike — so a script reaches through any action only what its
 * subject holds, as the action declares what a call acts on (`targets`).
 */
import type { NodeIndex } from "@kb/query";
import { Option, Schema } from "effect";
import {
  invocationCaller,
  madeBy,
  hasPerson,
  madeByScript,
  withoutPerson,
  type ActionDefinition,
  type ActionInvocation,
  type ActionRequest,
  type KbContext,
  type RunningCall,
} from "@kb/contracts";
import { isVocabulary } from "./vocabulary.ts";
import {
  canonicalJson,
  nodesAfter,
  removedBy,
  SYSTEM_IDS,
  type KbNode,
  type NodeId,
  type StoreTx,
} from "@kb/model";
import { CodeGrant, callTargets, grantRefusal, readsWholeGraph, subjectReach } from "./grant.ts";

const decodeGrant = Schema.decodeUnknownOption(CodeGrant);

/**
 * `request` as a call made while `outer` runs, as an action calls another
 * through its host (`CoreInvoke`): a call a script's call makes is that
 * script's, with its reach, whatever it says, so the grant follows the call
 * down; an inner call retains its wire's attribution, but only its caller's approval
 * can authorize it, even when it labels itself human. Entering
 * a script narrows the call to the script's grant and strips approval. Null for a bare request made while nothing runs: no
 * one makes it. An inner call is made for the person the outer one was,
 * whatever it says, as it is made with the outer one's approval: a script
 * a person's page runs acts for that person, under its own grant. A call made inside another is made in the outer call's tab
 * session, and for its `via`: a script's always, any other's unless it names
 * its own. What it commits is the outer call's work, so it carries the outer
 * call's `callId`, whatever it says.
 */
function inheritedCaller(
  outer: ActionInvocation | undefined,
  request: ActionRequest | ActionInvocation,
) {
  if (outer !== undefined) return invocationCaller(outer);
  return "caller" in request ? request.caller : undefined;
}

/** The person `request` was already made for, when it is an invocation that names one. */
function personOf(request: ActionRequest | ActionInvocation): ActionInvocation["person"] {
  return "person" in request ? request.person : undefined;
}

export function callWithin(outer: RunningCall | null, request: ActionInvocation): ActionInvocation;
export function callWithin(
  outer: RunningCall | null,
  request: ActionRequest | ActionInvocation,
): ActionInvocation | null;
export function callWithin(
  outer: RunningCall | null,
  asked: ActionRequest | ActionInvocation,
): ActionInvocation | null {
  const caller = outer?.invocation;
  const callerCeiling = caller?.callerCeiling;
  const { callId: stated, ...rest } = asked;
  const callId = caller === undefined ? stated : caller.callId;
  const request = {
    ...rest,
    ...(callerCeiling === undefined ? {} : { callerCeiling }),
    ...(callId === undefined ? {} : { callId }),
  };
  if (caller !== undefined && (madeByScript(caller) || madeBy(request) === "script")) {
    return scriptWithin(caller, request);
  }
  return ordinaryWithin(caller, request);
}

function ordinaryWithin(
  caller: ActionInvocation | undefined,
  request: ActionRequest | ActionInvocation,
): ActionInvocation | null {
  // Identified actors keep their provenance through ordinary nested calls.
  const actor =
    typeof caller?.actor === "object" ? caller.actor : (madeBy(request) ?? caller?.actor);
  if (actor === undefined) return null;
  const session = request.session ?? caller?.session;
  const via = request.via ?? caller?.via;
  const callerKind = inheritedCaller(caller, request);
  const { approved: statedApproval, ...requestData } = withoutPerson(request);
  const approved =
    caller === undefined ? statedApproval : statedApproval === false ? false : hasPerson(caller);
  const person = caller === undefined ? personOf(request) : caller.person;
  return {
    ...requestData,
    actor,
    ...(person === undefined ? {} : { person }),
    ...(callerKind === undefined ? {} : { caller: callerKind }),
    ...(approved === undefined ? {} : { approved }),
    ...(session === undefined ? {} : { session }),
    ...(via === undefined ? {} : { via }),
  };
}

/** Enter or continue a script scope: preserve its grant and drop inherited approval. */
function scriptWithin(
  caller: ActionInvocation,
  request: ActionRequest | ActionInvocation,
): ActionInvocation {
  const scope = madeByScript(caller) ? caller : request;
  const { approved: _ignored, session: _stated, via: _label, ...rest } = withoutPerson(request);
  return {
    ...rest,
    actor: "script",
    ...(caller.person === undefined ? {} : { person: caller.person }),
    caller: invocationCaller(caller),
    ...((scope.session ?? caller.session) === undefined
      ? {}
      : { session: scope.session ?? caller.session }),
    ...((scope.via ?? caller.via) === undefined ? {} : { via: scope.via ?? caller.via }),
    ...(scope.script === undefined ? {} : { script: scope.script }),
  };
}

/** Why a script may not make this call, with the grant it was decided by; null when it may, or when it is no script's. */
export function scriptRefusal(
  def: Pick<ActionDefinition, "targets">,
  invocation: ActionInvocation,
  input: unknown,
  ctx: KbContext<NodeIndex>,
): { readonly message: string; readonly details?: unknown } | null {
  if (!madeByScript(invocation)) return null;
  const scope = invocation.script;
  if (scope === undefined) {
    return { message: "a script's call says what its run may reach, and this one says nothing" };
  }
  const grant = Option.getOrUndefined(decodeGrant(scope.grant));
  if (grant === undefined) return { message: "this script's call carries no grant kb can read" };
  const refusal = grantRefusal(
    grant,
    { subject: scope.subject, node: (id) => ctx.index.getNode(id) },
    invocation.id,
    input,
    callTargets(def.targets, input),
  );
  return refusal === null ? null : { message: refusal, details: { grant } };
}

/** The nodes `ids` names that `reach` does not hold, said for a refusal; null when it holds them all. */
function beyond(reach: ReadonlySet<NodeId>, ids: Iterable<NodeId>): NodeId[] | null {
  const outside = [...new Set(ids)].filter((id) => !reach.has(id));
  return outside.length === 0 ? null : outside;
}

/** The node each node is under, in the graph `after` reads, found when first asked. */
function parentsAfter(
  ids: readonly NodeId[],
  after: (id: NodeId) => KbNode | undefined,
): (id: NodeId) => NodeId | undefined {
  let parents: Map<NodeId, NodeId> | undefined;
  return (id) => {
    parents ??= new Map(
      ids.flatMap((at) => {
        const node = after(at);
        return node === undefined ? [] : node.children.map((child) => [child, node.id] as const);
      }),
    );
    return parents.get(id);
  };
}

/**
 * Whether `next`, written over `was`, is Trash taking in what the write
 * `removes` and nothing else: where a removed node goes, not a node written.
 */
function takesIn(was: KbNode | undefined, next: KbNode, removes: ReadonlySet<NodeId>): boolean {
  if (was?.id !== SYSTEM_IDS.trash) return false;
  const children = next.children.filter((id) => !removes.has(id));
  return canonicalJson({ ...next, children, updatedAt: was.updatedAt }) === canonicalJson(was);
}

/**
 * Why a script's call may not commit `tx`, or null when it may, or when the
 * call is no script's (DESIGN.md → Sandbox → Grants). Every write passes the
 * commit, whichever action planned it, so the reach of a script's writes is
 * decided there, by what the transaction does rather than what the call's
 * input names: each node it removes, and each it writes as it was and as it
 * will be, is the subject or under it, and so is each node a written node
 * comes to point at (`KbIndex.referencesOf`), unless it is of the
 * vocabulary every node is written in (`isVocabulary`: a tag, a field, an
 * option). A reference already there is the script's to keep: it may move
 * the card a person made for a node elsewhere, and may not make one. A node it
 * moves into Trash is removed, as one it deletes is (`removedBy`): it was the
 * subject's, and where it goes is not asked.
 */
export function scriptWriteRefusal(
  invocation: ActionInvocation,
  tx: StoreTx,
  ctx: KbContext<NodeIndex>,
): { readonly message: string; readonly details: unknown } | null {
  if (!madeByScript(invocation)) return null;
  const subject = invocation.script?.subject ?? null;
  const before = (id: NodeId) => ctx.index.getNode(id);
  const { written, deleted, get: after } = nodesAfter(before, tx);
  // A replacement survives. Only a node actually gone or moved into
  // Trash may be outside the subject after the write.
  const final = {
    upserts: [...written.values()],
    deletes: [...deleted].filter((id) => !written.has(id)),
  };
  const removes = new Set(removedBy(final, ctx.index.stored));
  const was = subjectReach({ subject, node: before });
  const willBe = subjectReach({ subject, node: after });
  const refuse = (what: string, ids: NodeId[]) => ({
    message: `${invocation.id} ${what} ${ids.join(", ")}, outside this script's subject ${subject ?? "(none)"}`,
    details: { subject, outside: ids },
  });
  const upserts = final.upserts.filter((node) => !takesIn(before(node.id), node, removes));
  const touched = beyond(was, [
    ...removes,
    ...upserts.flatMap((node) => (before(node.id) === undefined ? [] : [node.id])),
  ]);
  if (touched !== null) return refuse("writes", touched);
  const placed = beyond(
    willBe,
    upserts.flatMap((node) => (removes.has(node.id) ? [] : [node.id])),
  );
  if (placed !== null) return refuse("puts", placed);
  const parentOf = parentsAfter([...ctx.nodes.map((node) => node.id), ...written.keys()], after);
  const pointed = beyond(
    willBe,
    upserts.flatMap((node) => {
      const had = before(node.id);
      const old = had === undefined ? new Set<NodeId>() : ctx.index.referencesOf(had);
      return [...ctx.index.referencesOf(node)].filter(
        (id) => !old.has(id) && !isVocabulary(id, after, parentOf),
      );
    }),
  );
  return pointed === null ? null : refuse("points at", pointed);
}

/** Whether `invocation` reads the whole graph: any call but a script's, and a script's whose grant reads it. */
function readsGraph(invocation: ActionInvocation | undefined): boolean {
  if (invocation === undefined || !madeByScript(invocation)) return true;
  const grant = Option.getOrUndefined(decodeGrant(invocation.script?.grant));
  return grant !== undefined && readsWholeGraph(grant);
}

/**
 * Whether a script that does not read the graph reads the node `id` of
 * `byId` in full: its subject and what is under it, and the vocabulary every
 * node is written in (`isVocabulary`: a tag, a field, an option), as its
 * writes may name them.
 */
function readsInFull(
  invocation: ActionInvocation | undefined,
  byId: ReadonlyMap<NodeId, KbNode>,
): (id: NodeId) => boolean {
  const node = (id: NodeId) => byId.get(id);
  const reach = subjectReach({ subject: invocation?.script?.subject ?? null, node });
  const parentOf = parentsAfter([...byId.keys()], node);
  return (id) => reach.has(id) || isVocabulary(id, node, parentOf);
}

/**
 * The nodes a call may read, as it reads them, of `nodes` (of two with one
 * id, the later): every one for a call that reads the graph (`readsGraph`);
 * for any other script, what it reads in full (`readsInFull`), and every
 * other node bare — its id, with no words, fields or children — so what
 * points at it still finds it and what it says stays unread. An action that
 * reads kb around what a call names (a canvas's description, its lints, its
 * picture, the field an edge binds) reads it through these.
 */
export function readableNodes(
  invocation: ActionInvocation | undefined,
  nodes: readonly KbNode[],
): KbNode[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  if (readsGraph(invocation)) return [...byId.values()];
  const inFull = readsInFull(invocation, byId);
  return [...byId.values()].map((node) =>
    inFull(node.id) ? node : { ...node, text: "", props: {}, children: [] },
  );
}

/**
 * The datalog `run` answers, as a call may read its answers over `nodes`:
 * every row for a call that reads the graph; for any other script, only the
 * rows that name no node it reads bare, so what a query is asked on its
 * behalf (a field's target query) never answers about a node beyond its
 * subject.
 */
export function readableQuery(
  invocation: ActionInvocation | undefined,
  nodes: readonly KbNode[],
  run: (edn: string) => unknown[][],
): (edn: string) => unknown[][] {
  if (readsGraph(invocation)) return run;
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const inFull = readsInFull(invocation, byId);
  const readable = (cell: unknown) => typeof cell !== "string" || !byId.has(cell) || inFull(cell);
  return (edn) => run(edn).filter((row) => (Array.isArray(row) ? row : [row]).every(readable));
}
