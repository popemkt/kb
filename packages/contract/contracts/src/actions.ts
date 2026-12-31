import type { SourceReader } from "@kb/extension-source";
import type { ExtensionStorage, ExtensionCompiler } from "./extension-install.ts";
import { Context, Predicate, type Effect } from "effect";
import type { FileSystem } from "effect/FileSystem";
import { z } from "zod";
import {
  FailureCodeSchema,
  actorKind,
  type Actor,
  type ActionSchema,
  type ActionSchemaError,
  type CodedError,
  type FailureCode,
  schemaToJsonSchema,
  present,
  type Seen,
} from "@kb/model";
import type { KbIndexService, QueryEngineService } from "@kb/query";
import type { Screens } from "./screen.ts";
import type { Person } from "./person.ts";
import { NO_CONTEXT, type ContextReferences } from "./context.ts";
import type { GraphWrites } from "./graph-writes.ts";
import type { KbCtx, KbStore, SessionSeed } from "./session.ts";
import type { TemplateRegistry } from "./template.ts";
import type { CaptureTarget } from "./capture-target.ts";
import type { ExtensionCatalog } from "./declaration.ts";
import type { ExtensionFailures } from "./extension-report.ts";
import type { FamilyKernels } from "./footprint.ts";
import type { ViewCatalog } from "./view-catalog.ts";
import type {
  Assets,
  CodeTrust,
  LegacyTrust,
  IgnoredRootFiles,
  LegacyDocsViews,
  SavedQueries,
} from "./workspace.ts";
import type { KbRoots } from "./roots.ts";

/**
 * What invoking an action does, declared once on its definition and read by
 * every surface: a `read` changes nothing, and a `write` may change the graph,
 * the workspace, or what a UI tab shows. A write can also declare approval:
 * `"required"`, a person must approve each call, or `"delegated"`, the
 * owner's own calls need no approval and anyone acting for them does. Core
 * enforces required approval in every deployment (DESIGN.md → Action registry → Current stance).
 * Every surface still shows it ({@link requiresApproval}). Approval exists
 * only on a write, so it is part of the write arm and not a flag beside the
 * mode.
 *
 * An action touches its own kb root and nothing else, unless its mode says
 * `outsideRoot`: it reaches past the root, to another store on this machine
 * or a process it starts. Either kind can, so it sits on both arms.
 *
 * The type is written out first, in the form the extension SDK declares
 * it in, and its schema is held to it both ways: `satisfies` refuses a mode
 * the type does not allow, and `tests/type-first.test.ts` one the schema
 * does not read. The contract an extension's action is held to
 * (`extensionContracts`) reads its mode through it.
 */
export type ActionMode =
  | { readonly kind: "read"; readonly outsideRoot?: true }
  | {
      readonly kind: "write";
      readonly approval?: "required" | "delegated";
      readonly outsideRoot?: true;
    };

export const ActionModeSchema = z.discriminatedUnion("kind", [
  // Strict, so a read that claims an approval is rejected, not stripped.
  z.strictObject({ kind: z.literal("read"), outsideRoot: z.literal(true).optional() }),
  z.strictObject({
    kind: z.literal("write"),
    approval: z.enum(["required", "delegated"]).optional(),
    outsideRoot: z.literal(true).optional(),
  }),
]) satisfies z.ZodType<ActionMode>;

/** True when an action with this mode declares that each call needs a person's approval. */
export function requiresApproval(mode: ActionMode): boolean {
  return mode.kind === "write" && mode.approval === "required";
}

/**
 * Who may invoke an action, declared on {@link ActionDefinition.callers} and
 * read by every listener and the invoke core (`DESIGN.md` → Action registry → Callers):
 *
 * - `"person"` — the UI's own page, representing a person session (`PAGE_WIRE`).
 * - `"program"` — a local program without a browser Origin (CLI, MCP, curl, another app; `HTTP_WIRE`).
 * - `"capture-device"` — a paired capture device presenting a bearer credential (`Authorization: Bearer kbcap_…`).
 * - `"capture-pairing"` — an unauthenticated capture client on `--capture-only` or exchanging a one-use pairing code.
 */
const CALLER_KINDS = ["person", "program", "capture-device", "capture-pairing"] as const;
export type CallerKind = (typeof CALLER_KINDS)[number];
export const CallerKindSchema = z.enum(CALLER_KINDS) satisfies z.ZodType<CallerKind>;

/** Default callers when an action omits `callers`: person sessions and local programs, no capture device access. */
const DEFAULT_CALLERS: readonly CallerKind[] = ["person", "program"];
type CallerAccess = { readonly callers?: readonly CallerKind[] | undefined };

/** True when `kind` is a capture caller (`capture-device` or `capture-pairing`). */
export function isCaptureCaller(kind: CallerKind): boolean {
  return kind === "capture-device" || kind === "capture-pairing";
}

/** The caller kinds `def` admits: its declared `callers`, or {@link DEFAULT_CALLERS} when omitted. */
function callersOf(def: CallerAccess): readonly CallerKind[] {
  return def.callers ?? DEFAULT_CALLERS;
}

/** True when `def` admits `kind`. */
function admitsCaller(def: CallerAccess, kind: CallerKind): boolean {
  return callersOf(def).includes(kind);
}

/** True when `def` admits any capture caller kind (`capture-device` or `capture-pairing`). */
export function admitsCaptureCaller(def: CallerAccess): boolean {
  return callersOf(def).some(isCaptureCaller);
}

/**
 * Why `kind` may not invoke `def`, or `null` when admitted.
 *
 * For capture callers (`capture-device`, `capture-pairing`), an unknown action
 * or one that declares no capture caller returns the same refusal so a capture
 * listener never leaks which non-capture actions exist.
 */
export function callerRefusal(
  def: CallerAccess | undefined,
  invocation: Pick<ActionInvocation, "actor" | "caller" | "callerCeiling">,
): string | null {
  const kind = invocationCaller(invocation);
  const { callerCeiling } = invocation;
  if (
    def !== undefined &&
    admitsCaller(def, kind) &&
    (callerCeiling === undefined || admitsCaller(def, invocationCaller(callerCeiling)))
  ) {
    return null;
  }
  if (isCaptureCaller(kind)) {
    if (def === undefined || !admitsCaptureCaller(def)) {
      return "this listener or credential only admits capture actions";
    }
    return kind === "capture-pairing"
      ? "pair a device before calling this action"
      : "call this action without a device credential";
  }
  return def === undefined ? null : "this caller may not invoke this action";
}

/**
 * The caller kind an invocation runs as: its explicit `caller`, or derived
 * from its actor (`"person"` for `human`, `"program"` for every other actor)
 * so an omitted caller never bypasses {@link ActionDefinition.callers}.
 */
export function invocationCaller(
  invocation: Pick<ActionInvocation, "actor" | "caller">,
): CallerKind {
  return invocation.caller ?? (actorKind(invocation.actor) === "human" ? "person" : "program");
}

/**
 * The input schema a surface publishes for an action's tool. MCP and WebMCP
 * both need a JSON Schema whose root is an object, so an action whose schema
 * is anything else is published as an object that takes no properties. An
 * input a tab session may fill (`ManifestEntry.context`) says so in its
 * description, and on a surface whose calls are made in a session
 * (`sessioned`) it is no longer required: the agent may leave it out. One
 * rule, so every surface shows an agent the same schema for the same action.
 */
export function toolInputSchema(
  entry: Pick<ManifestEntry, "inputSchema" | "context">,
  sessioned = false,
): { readonly type: "object" } & Record<string, unknown> {
  const { inputSchema } = entry;
  if (!Predicate.isObject(inputSchema) || inputSchema.type !== "object") {
    return { type: "object" as const, properties: {} };
  }
  const schema = { ...inputSchema, type: "object" as const };
  const context = new Map(Object.entries(entry.context ?? {}));
  const { properties, required } = inputSchema;
  if (context.size === 0 || !Predicate.isObject(properties)) return schema;
  const noted = Object.entries(properties).map(([key, property]) => {
    const fill = context.get(key);
    if (fill === undefined || !Predicate.isObject(property)) return [key, property];
    const note = sessioned
      ? `Left out, it is ${fill.description} in the call's tab session.`
      : `A call made in a tab session may leave it out for ${fill.description}.`;
    const said = typeof property.description === "string" ? `${property.description}. ` : "";
    return [key, { ...property, description: `${said}${note}` }];
  });
  const stillRequired = Array.isArray(required)
    ? required.filter((key) => !sessioned || !context.has(String(key)))
    : required;
  return {
    ...schema,
    properties: Object.fromEntries(noted),
    ...(stillRequired === undefined ? {} : { required: stillRequired }),
  };
}

/**
 * Services a native action handler may require. Provided as one merged Layer
 * at the invoke tip (`kbRuntimeLayer`); a handler that needs fewer of them
 * still assigns, because Effect's requirement channel is covariant.
 */
export type ActionHandlerEnv =
  | KbCtx
  | KbStore
  | SessionSeed
  | GraphWrites
  | KbIndexService
  | QueryEngineService
  | FileSystem
  | TemplateRegistry
  | CaptureTarget
  | ActionCatalog
  | ViewCatalog
  | ExtensionCatalog
  | ExtensionFailures
  | FamilyKernels
  | SavedQueries
  | LegacyDocsViews
  | Assets
  | SourceReader
  | ExtensionStorage
  | ExtensionCompiler
  | CodeTrust
  | IgnoredRootFiles
  | LegacyTrust
  | KbRoots
  | Screens;

/**
 * What an action handler may fail with. A closed vocabulary, not `unknown`:
 * every surface turns a failure into an {@link ActionReceipt}, and a receipt
 * needs a {@link FailureCode} — so a handler either fails with a schema
 * failure or with an error that names its code. `DomainError` and a bundled
 * extension's own error class both satisfy `CodedError`. Anything outside the
 * vocabulary is a defect; the one place an untyped handler crosses into this
 * channel is the extension module boundary, and `@kb/runtime`'s registry maps
 * it there.
 */
export type ActionHandlerError = ActionSchemaError | CodedError;

/**
 * Effect-native action handler. Input is already schema-parsed; the services
 * in {@link ActionHandlerEnv} come from Layers at the invoke tip.
 *
 * `input: never` is the standard encoding for "accepts whatever this action's
 * `inputSchema` produces": a handler declaring a concrete input type is
 * assignable, and the registry pairs the two at the one seam that knows both.
 */
export type ActionEffectHandler<R = ActionHandlerEnv> = (
  input: never,
) => Effect.Effect<unknown, ActionHandlerError, R>;

/**
 * The services every runtime can supply from its own store, node set and
 * query engine, and the view catalog and capture target it reads off its
 * own kernel — no filesystem, no workspace ports. An action whose handler requires only these
 * runs identically in the browser and on the server; the list of such actions
 * is `pageActions` in `@kb/bundled`, typed with this env so a
 * composition root that has nothing more can provide it without lying.
 */
export type IsomorphicActionEnv =
  | GraphWrites
  | KbCtx
  | KbStore
  | QueryEngineService
  | ViewCatalog
  | CaptureTarget;

/**
 * Action contract. Schemas are Standard Schema v1–compatible (zod 4 satisfies
 * this). JSON Schema for manifests is derived when the vendor is zod;
 * otherwise a permissive object schema is emitted.
 *
 * Built-ins / bundled extensions may set {@link ActionDefinition.effect};
 * third-party `.kb/extensions` keep a Promise `handler` (see ExtensionAction).
 * Manifest serialization ignores both handler fields.
 */
export interface ActionDefinition<
  TIn extends ActionSchema = ActionSchema,
  TOut extends ActionSchema = ActionSchema,
> {
  id: string;
  title: string;
  description: string;
  mode: ActionMode;
  /**
   * Caller kinds admitted to invoke this action (`DESIGN.md` → Action registry → Callers).
   * Defaults to {@link DEFAULT_CALLERS} (`["person", "program"]`, no capture device access).
   */
  callers?: readonly CallerKind[];
  /**
   * Optional per-caller output projection schemas. After the handler's output
   * passes `outputSchema`, the invoke core applies the caller's declared
   * projection to the receipt. A relay also applies its caller ceiling's
   * projection, keeping only output common to both.
   */
  callerOutput?: Readonly<Partial<Record<CallerKind, ActionSchema>>>;
  /** An input-only action drops request metadata and runs without person approval. */
  requestEnvelope?: "input-only";
  /**
   * The ids of the actions every call of this one is a batch of: it writes
   * what they write, so approval decides it as each of them as well as
   * itself, and required approval is enforced by core. Only ids:
   * each part's mode is its own definition's, and the registry resolves it
   * ({@link batchPartsOf}). Declared by the action, never inferred.
   */
  batchOf?: readonly string[];
  /**
   * The keys of its input whose values are the nodes a call acts on, read
   * or written: an id, a list of ids, or null for the outline's root. A
   * script's call reaches only nodes its subject holds, so a script may call
   * an action only when it declares them, and only with a call that names
   * one (DESIGN.md → Sandbox → Grants). Declared by the action, never
   * inferred.
   */
  targets?: readonly string[];
  /**
   * The required keys of its input a call made in a tab session may leave
   * out, each with the context reference that fills it from what the
   * session's person is looking at (`ContextReference`): `{ canvasId:
   * "ext.canvas.open" }`. Only required keys, so a call that works without a
   * session means the same with one; the registry refuses any other
   * (DESIGN.md → Action registry → What a session fills). Declared by the
   * action, never inferred.
   */
  context?: Readonly<Record<string, string>>;
  /**
   * The key of its input that names the nodes a call creates, an id or a
   * list of ids, which its output answers under the same key: an omitted
   * one is minted. A write the page commits first is pushed with the ids
   * its local commit minted there, so the server creates the nodes the
   * page already shows (DESIGN-UI.md → Mutations). Declared by the action,
   * never inferred.
   */
  mints?: string;
  /**
   * The key of its input that names the parent a call puts its node under,
   * null being the top level: a call that omits it may have the capture
   * target asked for one ({@link CaptureTarget}). A write the page commits
   * first is pushed with the place the page's capture target answered there,
   * so the server puts the node where the page shows it (DESIGN-UI.md →
   * Mutations). Declared by the action, never inferred.
   */
  places?: string;
  inputSchema: TIn;
  outputSchema: TOut;
  /**
   * Effect-native handler. When present, the registry composes it directly
   * (scoped) and never lifts it through `tryPromise`.
   */
  effect?: ActionEffectHandler;
}

/**
 * The invocation envelope every surface that receives one as data decodes
 * through: the HTTP body of `POST /api/action` and the JSON of
 * `kb action-invoke`. A surface that builds invocations itself (MCP maps a
 * tool call, the CLI's verbs plan one) constructs this same shape. An absent
 * or `null` input is the empty input.
 *
 * `approved` is the statement that a person approved this call: the answer
 * to a guard that asks (`approval_required`). It sits on the envelope, not in
 * the input, because it is about the call and not an argument to the action.
 * It survives only on a wire that carries approval (`onWire`): the page's,
 * `kb action-invoke`'s. An MCP tool call has no envelope, its arguments being
 * the input, and a local program's HTTP request has no person behind it, so
 * there a call a guard asks about stays refused.
 *
 * `session` is the tab session the call is made in (DESIGN.md → Action
 * registry → The tab session): a tab's name, which proves nothing and grants
 * nothing, so every wire carries it. A call made in a session is about what
 * that tab shows; one that names none is made in no tab.
 *
 * `via` is the caller's own label for the work the call belongs to (an agent
 * session, a job, a script run outside kb): kb records it on the transaction
 * the call commits (`KbTx.via`) and never interprets it, so a caller can later
 * ask which writes were its own (`graph.changes`). Like `session` it proves and
 * grants nothing, and every wire carries it; a wire whose process states one
 * gives it to every call that names none (`SurfaceWire.via`, `viaOn`).
 *
 * `callId` is the call's own id, minted by a caller that sends the call again
 * when no answer came (DESIGN.md → Action registry → A call that is
 * repeated). A call whose id the store's tail holds committed already, and is
 * answered as succeeded without running. Every wire carries it.
 *
 * `seen` is what the call's write takes the place of, as its caller saw it,
 * and the commit is refused when that is something else by then (DESIGN.md →
 * Action registry → What a call saw, which says what is compared). Like
 * `callId` it only narrows what the call does, so every wire carries it. It is
 * about the call's own write: a call made inside it decides on the graph as
 * that finds it, and carries none.
 *
 * `script` is a script's reach. A request never says who makes it: the
 * surface it arrives on does (`onWire`), so the envelope has no actor, and a
 * caller that sends one anyway has it dropped, never refused. A script's
 * reach survives only on a wire that relays calls others make (the page's,
 * kb's own in process), and is dropped on any other. What reaches the invoke
 * core is an {@link ActionInvocation}, which always names who makes it, the
 * author its transaction records.
 */
/** The longest `via` a call may state: a label, not a payload. */
const VIA_MAX = 256;
/** The longest `callId` a call may state. */
const CALL_ID_MAX = 64;

/**
 * The `via` a process was started with: `KB_VIA` from its environment, when
 * it is a label a call may state, else none. A process's environment is
 * passed in, so this stays free of any runtime.
 */
function viaOfEnv(env: Readonly<Record<string, string | undefined>>): string | undefined {
  const via = env.KB_VIA?.trim();
  return via === undefined || via === "" || via.length > VIA_MAX ? undefined : via;
}

/** What separates the parts of a `via` label, so a prefix can stop at one ({@link viaWithin}). */
const VIA_SEPARATORS = [":", "/", "."];

/**
 * Whether `via` is `prefix`'s or one of its parts: the same label, or one that
 * continues it past a separator (`:`, `/`, `.`). A prefix that ends in a
 * separator is its own boundary. So `job:a` holds `job:a` and `job:a:1`, not
 * `job:ab`; `job:` holds every `job:…`.
 */
export function viaWithin(via: string, prefix: string): boolean {
  if (via === prefix) return true;
  if (!via.startsWith(prefix)) return false;
  const boundary = VIA_SEPARATORS.some((s) => prefix.endsWith(s)) ? "" : via[prefix.length];
  return boundary === "" || VIA_SEPARATORS.includes(boundary ?? "");
}

/** {@link viaOfEnv} as the part of a wire it makes (`SurfaceWire.via`): empty when there is none. */
export function viaOn(env: Readonly<Record<string, string | undefined>>): {
  readonly via?: string;
} {
  const via = viaOfEnv(env);
  return via === undefined ? {} : { via };
}

export const SeenSchema = z.object({
  texts: z.record(z.string(), z.string()),
  values: z.record(z.string(), z.record(z.string(), z.array(z.string()).readonly())),
  gone: z.record(z.string(), z.string()),
}) satisfies z.ZodType<Seen>;

export const ActionRequestSchema = z.object({
  id: z.string().min(1),
  input: z
    .unknown()
    .optional()
    .transform((input): unknown => input ?? {}),
  approved: z.boolean().optional(),
  caller: CallerKindSchema.optional(),
  session: z.string().min(1).optional(),
  via: z.string().min(1).max(VIA_MAX).optional(),
  callId: z.string().min(1).max(CALL_ID_MAX).optional(),
  seen: SeenSchema.optional(),
  /** Page history already carries the values and rows of a tag change. */
  history: z.enum(["undo", "redo"]).optional(),
  /**
   * A script's call: what its run may reach — the node it runs for and its
   * grant — stamped by the host that answers the guest (`answerToolCall`)
   * on the call its wire made, never by the guest. The invoke core decides
   * the call against it.
   */
  script: z.object({ subject: z.string().nullable(), grant: z.unknown() }).optional(),
});
/** A call as a caller states it: who makes it is the surface's to say. */
export type ActionRequest = z.output<typeof ActionRequestSchema>;

/**
 * Parse an external action envelope. The receiving surface stamps identity
 * and approval. An explicit decline can only reduce authority.
 */
export function requestOf(
  raw: unknown,
): { readonly request: ActionRequest } | { readonly invalid: string } {
  const parsed = ActionRequestSchema.safeParse(raw);
  if (!parsed.success)
    return { invalid: parsed.error.issues.map((issue) => issue.message).join("; ") };
  const { approved, ...request } = parsed.data;
  return { request: approved === false ? { ...request, approved } : request };
}

/**
 * The envelope sent to another process. The receiving wire stamps identity
 * and can carry a restriction to program callers or a decline.
 */
export function envelopeOf(call: ActionRequest): ActionRequest {
  const { id, input, approved, caller, session, via, callId, seen, history, script } = call;
  return {
    id,
    input,
    ...(approved === false ? { approved } : {}),
    ...(caller === "program" ? { caller } : {}),
    ...(session === undefined ? {} : { session }),
    ...(via === undefined ? {} : { via }),
    ...(callId === undefined ? {} : { callId }),
    ...(seen === undefined ? {} : { seen }),
    ...(history === undefined ? {} : { history }),
    ...(script === undefined ? {} : { script }),
  };
}

/**
 * The `_meta` key a call over a protocol whose arguments are the input (an
 * MCP `tools/call`) names its tab session under: that protocol's own
 * envelope, so the input stays the action's.
 */
export const SESSION_META_KEY = "kb/session";

const SessionMetaSchema = z.object({ [SESSION_META_KEY]: z.string().min(1) });

/** The tab session a call's `_meta` names, if it names one. */
export function sessionOfMeta(meta: unknown): string | undefined {
  const parsed = SessionMetaSchema.safeParse(meta);
  return parsed.success ? parsed.data[SESSION_META_KEY] : undefined;
}

/**
 * A call as it reaches the invoke core: a request with who makes it, which
 * the surface it arrived on stamps (`onWire`) and every call made while
 * another runs takes from it, so no call reaches the core without an actor.
 * The actor is a record of who made the call (`KbTx.actor`), and grants
 * nothing by itself; only a script's call is held to more (`madeByScript`).
 */
export type ActionInvocation = ActionRequest & {
  readonly actor: Actor;
  /**
   * The person behind the call, when the surface it arrived on knows them:
   * the one the deployment's identity providers named for its request
   * (`onWire`), kept by every call made inside it (`callWithin`). Never
   * part of a request, so a caller cannot name one. A record of who, like
   * the actor (`KbTx.person`), that a guard may decide by; absent on a call
   * nobody is known behind (the CLI, MCP, a reaction).
   */
  readonly person?: Person;
  /** The surface's original caller when a relay narrows it. Stamped by the host. */
  readonly callerCeiling?: {
    readonly actor: Actor;
    readonly caller?: CallerKind | undefined;
  };
};

/** One input a session filled: the reference it was read from, and the value it read. */
const FilledInputSchema = z.object({ from: z.string(), value: z.unknown() });
export type FilledInput = z.infer<typeof FilledInputSchema>;

export const SucceededReceiptSchema = z.object({
  status: z.literal("succeeded"),
  id: z.string(),
  output: z.unknown(),
  /**
   * The inputs the call's tab session filled, by key: what "this" meant
   * (`ActionDefinition.context`). Absent when it filled none.
   */
  context: z.record(z.string(), FilledInputSchema).optional(),
});

export const FailedReceiptSchema = z.object({
  status: z.literal("failed"),
  id: z.string(),
  code: FailureCodeSchema,
  message: z.string(),
  details: z.unknown().optional(),
});

export const ActionReceiptSchema = z.discriminatedUnion("status", [
  SucceededReceiptSchema,
  FailedReceiptSchema,
]);
export type ActionReceipt = z.infer<typeof ActionReceiptSchema>;

export function succeeded(
  id: string,
  output: unknown,
  context?: Readonly<Record<string, FilledInput>>,
): ActionReceipt {
  return context === undefined
    ? { status: "succeeded", id, output }
    : { status: "succeeded", id, output, context: { ...context } };
}

export function failed(
  id: string,
  code: FailureCode,
  message: string,
  details?: unknown,
): Extract<ActionReceipt, { status: "failed" }> {
  return { status: "failed", id, code, message, details };
}

/**
 * One published action: its definition without the handlers, with both
 * schemas as JSON Schema. Every surface lists actions as these entries.
 */
export const ManifestEntrySchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string(),
  mode: ActionModeSchema,
  /** Caller kinds admitted to invoke this action when it differs from the default (`person`, `program`). */
  callers: z.array(CallerKindSchema).optional(),
  /** The actions this one is a batch of, each with its own mode ({@link batchPartsOf}). */
  batchOf: z.array(z.object({ id: z.string(), mode: ActionModeSchema })).optional(),
  /** What it takes and answers, as JSON Schema; absent from a listing asked to leave them out. */
  inputSchema: z.unknown().optional(),
  outputSchema: z.unknown().optional(),
  /**
   * The required inputs a call made in a tab session may leave out, each
   * with the reference that fills it and what that is on a pane
   * (`ActionDefinition.context`).
   */
  context: z
    .record(z.string(), z.object({ reference: z.string(), description: z.string() }))
    .optional(),
  /** Present when this id is a compat alias for another registered id. */
  aliasOf: z.string().optional(),
});
export type ManifestEntry = z.infer<typeof ManifestEntrySchema>;

/** One action a batch is a batch of, as approval weighs it: its id and its own declared mode. */
export interface BatchPart {
  readonly id: string;
  readonly mode: ActionMode;
}

/** A registered action's mode by id, as the registry that holds it answers. */
export type ModeOf = (id: string) => ActionMode | undefined;

/**
 * The parts a definition declares itself a batch of, each with the mode its
 * own definition states, read from the registry they are registered in. The
 * registry refuses to register a batch whose part it does not hold, so a
 * part is always found here.
 */
function batchPartsOf(
  def: Pick<ActionDefinition, "id" | "batchOf">,
  modeOf: ModeOf,
): BatchPart[] | undefined {
  return def.batchOf?.map((id) => ({
    id,
    mode: present(modeOf(id), `${def.id} is a batch of ${id}, which the registry holds`),
  }));
}

/** An action as approval weighs a call to it: its id, its mode, and its batch's parts. */
export function approvalSubject(def: ActionDefinition, modeOf: ModeOf) {
  const parts = batchPartsOf(def, modeOf);
  return { id: def.id, mode: def.mode, ...(parts === undefined ? {} : { batchOf: parts }) };
}

export function actionToManifestEntry(
  def: ActionDefinition,
  modeOf: ModeOf,
  references: ContextReferences = NO_CONTEXT,
): ManifestEntry {
  const parts = batchPartsOf(def, modeOf);
  const context = Object.entries(def.context ?? {}).map(([key, reference]) => [
    key,
    { reference, description: references.of(reference)?.description ?? reference },
  ]);
  return {
    id: def.id,
    title: def.title,
    description: def.description,
    mode: def.mode,
    ...(def.callers === undefined ? {} : { callers: [...def.callers] }),
    ...(parts === undefined ? {} : { batchOf: parts }),
    inputSchema: schemaToJsonSchema(def.inputSchema, "input"),
    outputSchema: schemaToJsonSchema(def.outputSchema, "output"),
    ...(context.length === 0 ? {} : { context: Object.fromEntries(context) }),
  };
}

/**
 * The manifest of the registry an invocation runs in, provided at the invoke
 * tip like the templates are. It is how `kb.manifest` lists the registry it is
 * itself a member of, without an action reaching the registry. It is listed
 * when called: its JSON Schemas are built for a call that lists them, not for
 * every call the tip serves.
 */
export class ActionCatalog extends Context.Service<
  ActionCatalog,
  () => readonly (ManifestEntry & { readonly source: string })[]
>()("kb/ActionCatalog") {}

/**
 * What a call made from inside the core may do: `read` refuses a call to an
 * action that writes after caller admission. The `write` scope lets the
 * invoke core decide the call like any other.
 */
type InvokeScope = "read" | "write";

/**
 * One call through the invoke core, within `scope`, made while another runs:
 * it is made as that one's caller (`callWithin`).
 */
export type CoreInvoker = (
  request: ActionRequest,
  scope: InvokeScope,
) => Effect.Effect<ActionReceipt>;

/**
 * How code the core is already running reaches the invoke core. Drawing a
 * view's page is a read, so a figure that calls actions (a code view's
 * snapshot) calls them as `read`; a family's action that needs a view's
 * rendered bytes (`ext.docs.*`) asks `render.view` as `read`, the backbone
 * every surface asks; a script run once on request (`script.run`) calls as
 * `write`, each call decided as its envelope says (the `script` actor). A
 * host that provides none has no invoke core under such calls: a figure
 * draws nothing, and such an action fails.
 */
export const CoreInvoke = Context.Reference<CoreInvoker | null>("kb/CoreInvoke", {
  defaultValue: () => null,
});
