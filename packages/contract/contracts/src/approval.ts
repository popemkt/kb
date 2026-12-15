import { Context } from "effect";
import { z } from "zod";
import { AGENT_ACTOR, actorKind, type Actor } from "@kb/model";
import {
  ManifestEntrySchema,
  callerRefusal,
  invocationCaller,
  type ActionInvocation,
  type ActionRequest,
  type ActionMode,
  type ActionReceipt,
  type BatchPart,
  type CallerKind,
} from "./actions.ts";
import type { Person } from "./person.ts";

/**
 * Approval (DESIGN.md → Action registry → Approval): what can be decided
 * about a call, whether a person stands behind it, who makes it on each
 * wire, and what a surface needs to project the decision. Who decides is
 * the guards' (Interception); the governance family's policies would be one
 * of them, and contribute none for now (DESIGN.md → Action registry → Current
 * stance). Every surface reads the decision the guards give its caller to
 * list its actions.
 */

/**
 * What is decided about a call, from least to most restrictive: it runs, it
 * runs once a person approves it, or it never runs.
 */
export const APPROVAL_DECISIONS = ["allow", "ask", "deny"] as const;
export type ApprovalDecision = (typeof APPROVAL_DECISIONS)[number];

/**
 * What a surface's wire format can carry, and who calls through it, declared
 * once by each surface that projects the registry (the CLI's `action-invoke`,
 * HTTP, MCP, WebMCP, the agent). The surface contract proves each declaration
 * by behaviour.
 */
export interface SurfaceWire {
  /** Whether a call on this wire has an envelope that can carry `approved`. */
  readonly carriesApproval: boolean;
  /**
   * Who a call on this wire is made by: the author its transaction records
   * (`KbTx.actor`), which grants the call nothing by itself.
   */
  readonly actor: Actor;
  /**
   * Caller kind admitted on this wire (`ActionDefinition.callers`). Defaults
   * from `actor` (`"person"` for `human`, `"program"` otherwise) when omitted.
   */
  readonly caller?: CallerKind;
  /** The original caller when this surface delegates a narrower call. */
  readonly callerCeiling?: NonNullable<ActionInvocation["callerCeiling"]>;
  /**
   * Whether the wire relays calls others make: the page's, which carries the
   * person's gestures, the agent it hosts, WebMCP's tools and the scripts it
   * runs, and kb's own in process. A call relayed from another wire in this
   * process (an {@link ActionInvocation}) keeps who made it; one that
   * carries a script's reach is the script's. Any other call on any wire is
   * made by the wire's own actor.
   */
  readonly relays?: true;
  /**
   * The `via` its process states for every call it makes that names none
   * (`ActionRequest.via`): what a CLI or MCP process was started for, from
   * `KB_VIA` (`viaOn`). Absent on a wire that serves many callers.
   */
  readonly via?: string;
}

/**
 * Whether a call on `wire` carries `what` it states: a person's approval,
 * where the wire carries approval, and a script's reach, where it relays
 * calls others make. What a wire does not carry is dropped, never refused.
 */
function carries(wire: SurfaceWire, what: "approved" | "script"): boolean {
  return what === "approved" ? wire.carriesApproval : wire.relays === true;
}

/**
 * Who made `call`, when it was already made on a wire in this process (an
 * {@link ActionInvocation}); undefined for a bare request, which says no one.
 */
export function madeBy(call: ActionRequest | ActionInvocation): Actor | undefined {
  return "actor" in call ? call.actor : undefined;
}

function identityOnWire(
  wire: SurfaceWire,
  request: ActionRequest | ActionInvocation,
  scripted: boolean,
  stamped: Person | null,
) {
  const relayed = wire.relays === true && "actor" in request ? request : undefined;
  // A relayed call keeps the person it was made by, as it keeps its actor;
  // any other is the person the surface vouched for behind this request.
  const person = relayed === undefined ? (stamped ?? undefined) : relayed.person;
  const authority = relayed ?? wire;
  const wireCaller = invocationCaller(wire);
  // An external envelope can narrow the page's identity to a program. The
  // receiver supplies every other caller kind, including capture credentials.
  const programRelay =
    relayed === undefined &&
    wire.relays === true &&
    wireCaller === "person" &&
    request.caller === "program";
  const actor = scripted ? "script" : programRelay ? AGENT_ACTOR : authority.actor;
  const caller: CallerKind = programRelay
    ? "program"
    : (authority.caller ?? wire.caller ?? invocationCaller({ actor }));
  const changedIdentity = relayed === undefined && (actor !== wire.actor || caller !== wireCaller);
  const callerCeiling =
    authority.callerCeiling ??
    wire.callerCeiling ??
    (changedIdentity ? { actor: wire.actor, caller: wireCaller } : undefined);
  return { actor, caller, callerCeiling, changedIdentity, person };
}

/**
 * `request` with no person on it: who a call is made for is never the
 * call's to say, but the wire's that stamps it (`onWire`), or the call's it
 * is made inside (`callWithin`).
 */
export function withoutPerson<T extends ActionRequest | ActionInvocation>(
  request: T,
): Omit<T, "person"> {
  if (!("person" in request)) return request;
  const { person: _stated, ...rest } = request;
  return rest;
}

/**
 * The invocation as it reaches the invoke core from `wire`: made by the
 * wire's actor or, on a wire that relays, by whoever made the call it
 * relays (`relays`), carrying only what the wire carries (`carries`), and
 * labelled with the wire's `via` when it states none of its own. Every
 * surface hands the core its calls through this. `person` is who the
 * surface vouches for behind this one request (the `kb ui` server's
 * identity providers, `Caller.person`): the wire is the surface's, the
 * person the request's. A call relayed from this process keeps its own.
 */
export function onWire(
  wire: SurfaceWire,
  request: ActionRequest | ActionInvocation,
  person: Person | null = null,
): ActionInvocation {
  const { approved, script, ...call } = withoutPerson(request);
  const scripted = script !== undefined && carries(wire, "script");
  const via = call.via ?? wire.via;
  const identity = identityOnWire(wire, request, scripted, person);
  const { actor, caller, callerCeiling, changedIdentity } = identity;
  return {
    ...call,
    ...(via === undefined ? {} : { via }),
    ...(approved !== undefined && carries(wire, "approved") && (!changedIdentity || !approved)
      ? { approved }
      : {}),
    ...(scripted ? { script } : {}),
    actor,
    caller,
    ...(callerCeiling === undefined ? {} : { callerCeiling }),
    ...(identity.person === undefined ? {} : { person: identity.person }),
  };
}

/**
 * Whether sandboxed code made the call: one that carried a script's reach
 * onto a wire that relays it (`onWire`), one made on the sandbox's own wire,
 * or one made while such a call runs (`callWithin`). The one actor kb holds
 * to anything by its name: such a call is held to its run's grant
 * (DESIGN.md → Sandbox → Grants), and never starts a script run.
 */
export function madeByScript(invocation: ActionInvocation): boolean {
  return actorKind(invocation.actor) === "script";
}

/**
 * The page's wire: what the UI sends, in the person's browser, when the
 * server knows it is the person's (DESIGN.md → Surfaces → Who the person
 * is). It relays the calls the page makes for others in its own process (the
 * agent sidebar's, WebMCP's, the scripts it hosts); a call that names none
 * is the person's gesture. A page the server vouches for nobody behind
 * calls on a local program's wire, and its gestures run there unrefused.
 */
export const PAGE_WIRE: SurfaceWire = {
  carriesApproval: true,
  actor: "human",
  caller: "person",
  relays: true,
};

/**
 * Whether a person stands behind the call: it says a person approved it, or
 * it is a person's own gesture. A human actor is the person, so a call that
 * asks is answered by the gesture itself; both are declared, not proven, and
 * whoever can claim one can claim the other.
 */
// GAP [[01M413SP3QSSQJMKKDK3W3J6G8]]
export function hasPerson(invocation: ActionInvocation): boolean {
  return invocation.approved ?? actorKind(invocation.actor) === "human";
}

/**
 * A node whose configuration a write sets or names, as the person asked to
 * approve it is shown it: each of its settings, with the values it holds
 * after the write.
 */
const ShownConfigurationSchema = z.object({
  node: z.string(),
  label: z.string(),
  settings: z.array(
    z.object({ field: z.string(), label: z.string(), values: z.array(z.string()) }),
  ),
});

/**
 * Why a call waits for a person, as a surface shows the ask: the refusal's
 * message, and for a write to configuration what it runs with.
 */
export const ApprovalAskSchema = z.object({
  message: z.string(),
  configuration: z.array(ShownConfigurationSchema).optional(),
});
export type ApprovalAsk = z.infer<typeof ApprovalAskSchema>;

const ConfigurationDetailsSchema = z.object({ configuration: z.array(ShownConfigurationSchema) });

/** The ask an `approval_required` receipt makes, read from the refusal it carries. */
export function approvalAsk(receipt: ActionReceipt): ApprovalAsk {
  if (receipt.status !== "failed") return { message: `${receipt.id} asks for approval` };
  const details = ConfigurationDetailsSchema.safeParse(receipt.details);
  return details.success
    ? { message: receipt.message, configuration: details.data.configuration }
    : { message: receipt.message };
}

/**
 * Whether a surface lists an action, given its entry in the manifest that
 * surface read: what is decided about a call to it there. The one rule is
 * this: a surface leaves out an action whose call could never succeed there
 * — one whose caller is outside its declaration, one that is denied, or one
 * that asks for approval on a wire that cannot carry it. A call by id still
 * reaches the invoke core, which refuses it.
 * And a surface lists each action once, under its id: an alias stays
 * callable, by its id or tool name, but is not listed again.
 */
export function listedOn(
  wire: SurfaceWire,
  entry: Pick<DecidedEntry, "decision" | "aliasOf" | "callers">,
): boolean {
  const { decision, aliasOf } = entry;
  if (aliasOf !== undefined || decision === "deny") return false;
  if (callerRefusal(entry, wire) !== null) return false;
  return decision === "allow" || wire.carriesApproval;
}

/**
 * One action as `kb.manifest` lists it to a caller: its manifest entry and
 * what is decided about that caller's call to it.
 */
export const DecidedEntrySchema = ManifestEntrySchema.extend({
  decision: z.enum(APPROVAL_DECISIONS),
});
export type DecidedEntry = z.infer<typeof DecidedEntrySchema>;

const ManifestActionsSchema = z.object({ actions: z.array(DecidedEntrySchema) });

/**
 * What a surface lists, from the receipt of the `kb.manifest` call it made on
 * its own wire: the actions {@link listedOn} keeps. A surface that cannot read
 * the manifest (a policy denies it, say) lists nothing, since it cannot know
 * what else it could call.
 */
export function listingOf(wire: SurfaceWire, receipt: ActionReceipt): DecidedEntry[] {
  return decidedActions(receipt).filter((entry) => listedOn(wire, entry));
}

/**
 * Every action a `kb.manifest` receipt lists, with what is decided about
 * the call that asked; none when the manifest could not be read.
 */
export function decidedActions(receipt: ActionReceipt): DecidedEntry[] {
  if (receipt.status !== "succeeded") return [];
  const parsed = ManifestActionsSchema.safeParse(receipt.output);
  return parsed.success ? parsed.data.actions : [];
}

/**
 * Whether the action `id` is available to `caller`, calling at `scope`,
 * from the actions `kb.manifest` listed for it (`decidedActions`): some
 * loaded plugin offers it on this host, under its id or an alias, the
 * scope reaches its mode (a read scope reaches only reads, as the invoke
 * core refuses a write made while reading), its declaration admits the
 * caller, and no guard denies it. It is the one rule a family's server
 * code (`actionAvailable`) and a page half (`useActionAvailable`) both ask
 * before calling an action that only some hosts offer, such as
 * `ext.agent.complete`, which only a `kb ui` hosting the agent has. An
 * available action may still be refused when called: a guard that asks
 * needs a person's approval, and a guard decides again on the input.
 */
export function availableIn(
  actions: readonly DecidedEntry[],
  id: string,
  caller: Pick<ActionInvocation, "actor" | "caller" | "callerCeiling">,
  scope: ActionMode["kind"],
): boolean {
  const entry = actions.find((action) => action.id === id);
  return (
    entry !== undefined &&
    (scope === "write" || entry.mode.kind === "read") &&
    entry.decision !== "deny" &&
    callerRefusal(entry, caller) === null
  );
}

/** An action as a call to it is decided: its id, its mode, and a batch's parts (`approvalSubject`). */
export interface CalledAction {
  readonly id: string;
  readonly mode: ActionMode;
  /** The actions it is a batch of, each with its own mode (`batchPartsOf`). */
  readonly batchOf?: readonly BatchPart[] | undefined;
}

/**
 * One call of a running chain, as the invoke core records it: the action it
 * invokes, and the family that provides that action (its plugin's root
 * name, `ext:<name>` in the registry's `source`), or null for core's.
 */
export interface ActionFrame {
  readonly id: string;
  readonly family: string | null;
}

/** The call a handler runs as: the invocation, and the action it invokes. */
export interface RunningCall {
  readonly invocation: ActionInvocation;
  readonly action: CalledAction;
  /** The family that provides the action this call invokes, or null for core's. */
  readonly family: string | null;
  /**
   * The calls this one runs inside, outermost first: empty for a call a
   * surface made, and each call made inside another adds that one. The
   * invoke core derives it from the call it nests in, and nothing a caller
   * sends can name it, so a commit can tell a family's own action, and
   * every call made inside one, from a call anyone could make
   * (`lockTxRefusal` in `@kb/model`). How deep a call runs is its length
   * plus one.
   */
  readonly within: readonly ActionFrame[];
  /**
   * The scope a call made from here is made at. While the action's own
   * handler runs it is the action's mode. While interceptors and guards
   * decide about the call, before it is allowed, and while the commit is
   * checked, it is `read`, so code that decides about a write cannot write
   * before that write is allowed, or in the middle of its commit.
   */
  readonly scope: ActionMode["kind"];
}

/**
 * The chain `call` runs in, outermost first, ending with `call` itself: the
 * calls it runs inside (`RunningCall.within`), then its own. Empty outside
 * any call.
 */
export function callChain(call: RunningCall | null): readonly ActionFrame[] {
  return call === null ? [] : [...call.within, { id: call.action.id, family: call.family }];
}

/**
 * The call a handler runs as. The invoke core provides it around each
 * call, its interceptors and guards as well as its handler, so an action
 * that answers by its caller (`kb.manifest` lists what is decided for that
 * caller) reads it here rather than from its input, the commit asks the
 * guards again with what the call writes, and a call any of them makes
 * nests in this one. Code that runs outside any invocation sees `null`.
 */
export const CurrentCall = Context.Reference<RunningCall | null>("kb/CurrentCall", {
  defaultValue: () => null,
});
