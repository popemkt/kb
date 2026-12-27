import type { NodeIndex } from "@kb/query";
import { Cause, Effect, Predicate } from "effect";
import {
  type ActionDefinition,
  type ActionEffectHandler,
  type ActionHandlerEnv,
  type ActionInvocation,
  type ActionMode,
  type ActionReceipt,
  failed,
  succeeded,
  type ExtensionPromiseHandler,
  type KbContext,
  CurrentCall,
  CurrentReactions,
  CurrentContextReferences,
  CurrentInterception,
  approvalSubject,
  callChain,
  callerRefusal,
  invocationCaller,
  isCaptureCaller,
  madeByScript,
} from "@kb/contracts";
import {
  ActionSchemaError,
  FailureCodeSchema,
  ResolveError,
  ensureDomainError,
  isDomainError,
  domainError,
  isZodError,
  parseBySchema,
  receiptCodeOf,
  type DomainError,
} from "@kb/model";
import {
  guardBefore,
  interceptInput,
  interceptOutput,
  refusalOf,
  sealedPart,
} from "./interception.ts";
import { CurrentCommitFrame, commitFrame, onceOnly } from "./commit-frame.ts";
import { familyOfSource, stampHandler, withoutActingFamily } from "./acting-family.ts";
import { callWithin, scriptRefusal } from "@kb/sandbox";
import { fillFromSession, withContextHint } from "./context-fill.ts";
/**
 * The invoke core: one registered-action shape, the core actions
 * paired with their handlers beside the definitions that own them, and the
 * one place a parsed input meets a handler and a failure becomes a receipt.
 * Runtime (server, CLI, MCP) composes this over its discovered registry; the
 * browser composes it over `isomorphicActions` alone. Neither owns a second copy.
 */
export interface RegisteredAction<R = ActionHandlerEnv> {
  def: ActionDefinition;
  /**
   * Effect-native handler. Preferred when set — composed directly inside
   * {@link invokeEffect} (no `tryPromise`).
   */
  effect?: ActionEffectHandler<R>;
  /**
   * Legacy Promise handler. Used only when {@link RegisteredAction.effect}
   * is absent (third-party `.kb/extensions`).
   */
  handler?: ExtensionPromiseHandler;
  /** "core" | "ext:<name>" */
  source: string;
  aliases: readonly string[];
}

export function coreNative<R>(
  def: ActionDefinition,
  effect: ActionEffectHandler<R>,
): RegisteredAction<R> {
  return { def, effect, source: "core", aliases: [] };
}

export function isEffectNativeAction(action: RegisteredAction): boolean {
  return typeof action.effect === "function";
}

/**
 * An extension's `effect` handler may be authored outside kb, so its declared
 * {@link ActionHandlerError} is a promise the module boundary cannot verify.
 * This is the runtime half of that promise: a failure outside the vocabulary
 * becomes an `internal` DomainError instead of escaping as a defect.
 */
function mapHandlerError(err: unknown): ActionSchemaError | DomainError {
  if (err instanceof ActionSchemaError) return err;
  return ensureDomainError(err);
}

/**
 * The one place a parsed input meets a handler that declared its own input
 * type. `(input: never)` is the standard encoding for "accepts whatever this
 * action's `inputSchema` produces", and `parsed` is what that very schema just
 * produced. No runtime check can see a contributed handler's signature (the
 * SDK's surface types it, and the kernel takes the plugin as written), so
 * the two are joined here once rather than asserted at each call site.
 */
function asDeclaredInput(parsed: unknown): never {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the one sanctioned boundary trust: the SDK types the shape, the registry joins it to the handler signature here, once
  return parsed as never;
}

/** Pair an action's handler with its parsed input; `null` when it has neither. */
function dispatch<R>(
  entry: RegisteredAction<R>,
  ctx: KbContext<NodeIndex>,
  parsed: unknown,
): Effect.Effect<unknown, ActionSchemaError | DomainError, R> | null {
  const { effect, handler } = entry;
  if (effect) {
    return Effect.scoped(effect(asDeclaredInput(parsed))).pipe(Effect.mapError(mapHandlerError));
  }
  if (handler) {
    return Effect.tryPromise({
      try: () => handler(ctx, asDeclaredInput(parsed)),
      catch: mapHandlerError,
    });
  }
  return null;
}

/**
 * A result that does not match its own `outputSchema` is a broken contract on
 * kb's side, not a caller error: the manifest published that shape and a
 * surface is about to publish a success receipt claiming it. So the same
 * parser runs on the way out, and a mismatch becomes an `internal` failure
 * carrying the schema's issues — a typed receipt, never a throw across the
 * boundary.
 *
 * The parsed value is what the receipt carries. Parsing that did not decide
 * the output would be a check performed and then discarded.
 */
const parseOutput = Effect.fnUntraced(function* (
  id: string,
  schema: ActionDefinition["outputSchema"],
  output: unknown,
) {
  return yield* parseBySchema(schema, output).pipe(
    Effect.mapError((err) =>
      domainError("internal", `action ${id} returned output its schema rejects: ${err.message}`, {
        action: id,
        issues: err instanceof ActionSchemaError ? err.issues : undefined,
      }),
    ),
  );
});

/** Keep JSON fields and values common to both projections at the same path. */
function commonOutput(left: unknown, right: unknown): unknown {
  if (Array.isArray(left) && Array.isArray(right) && left.length === right.length) {
    const items = left.map((item, index) => commonOutput(item, right[index]));
    return items.includes(undefined) ? undefined : items;
  }
  if (Predicate.isObject(left) && Predicate.isObject(right)) {
    const entries: [string, unknown][] = [];
    for (const [key, value] of Object.entries(left)) {
      if (!Object.hasOwn(right, key)) continue;
      const common = commonOutput(value, right[key]);
      if (common !== undefined) entries.push([key, common]);
    }
    return Object.fromEntries(entries);
  }
  return Object.is(left, right) ? left : undefined;
}

const projectOutput = Effect.fnUntraced(function* (
  id: string,
  output: unknown,
  callerProjection: ActionDefinition["outputSchema"] | undefined,
  ceilingProjection: ActionDefinition["outputSchema"] | undefined,
) {
  const projection = callerProjection ?? ceilingProjection;
  if (projection === undefined) return output;
  if (ceilingProjection === undefined || ceilingProjection === projection) {
    return yield* parseOutput(id, projection, output);
  }
  // Each schema sees the full validated result, independently of the other.
  // Compare what their results expose on the wire, including transformed values.
  const projected = yield* parseOutput(id, projection, structuredClone(output));
  const callerValue: unknown = JSON.parse(JSON.stringify(projected));
  const limited = yield* parseOutput(id, ceilingProjection, output);
  const ceilingValue: unknown = JSON.parse(JSON.stringify(limited));
  const common = commonOutput(callerValue, ceilingValue);
  if (common === undefined) {
    return yield* domainError("internal", `action ${id} has incompatible output projections`);
  }
  return common;
});

/** Keep diagnostics that can contain unprojected values on the host. */
const outputForCaller = Effect.fnUntraced(function* (
  def: ActionDefinition,
  invocation: ActionInvocation,
  output: Effect.Effect<unknown, DomainError>,
) {
  const caller = invocationCaller(invocation);
  const { callerCeiling } = invocation;
  const callerProjection = def.callerOutput?.[caller];
  const ceilingProjection =
    callerCeiling === undefined ? undefined : def.callerOutput?.[invocationCaller(callerCeiling)];
  const finish = Effect.gen(function* () {
    const validated = yield* parseOutput(def.id, def.outputSchema, yield* output);
    return yield* projectOutput(def.id, validated, callerProjection, ceilingProjection);
  });
  const capture = isCaptureCaller(caller);
  if (!capture && callerProjection === undefined && ceilingProjection === undefined) {
    return yield* finish;
  }
  return yield* finish.pipe(
    Effect.catchCause((cause) =>
      Effect.gen(function* () {
        if (Cause.hasInterruptsOnly(cause)) return yield* Effect.failCause(cause);
        const diagnostic = Cause.squash(cause);
        yield* Effect.logError(
          diagnostic instanceof Error ? diagnostic.message : String(diagnostic),
          isDomainError(diagnostic) ? diagnostic.details : undefined,
        );
        return yield* domainError(
          "internal",
          capture ? "capture action output is invalid" : "action output is invalid",
        );
      }),
    ),
  );
});

function invocationFor(def: ActionDefinition, invocation: ActionInvocation): ActionInvocation {
  if (def.requestEnvelope !== "input-only") return invocation;
  // Identity and script reach are stamped by the host. Session, via and
  // approval are outside this action's request envelope, even on PAGE_WIRE.
  const { session: _session, via: _via, ...inputOnly } = invocation;
  return { ...inputOnly, approved: false };
}

/**
 * How deep calls may nest, each made inside another (an action's handler
 * invoking, or a listener's): past it the call is refused, so a listener
 * or an action that calls back into what it intercepts cannot run away.
 */
export const MAX_CALL_DEPTH = 16;

/**
 * Effect invoke over a registry map — failures stay typed until a receipt mapper takes them.
 * Native handlers are composed directly (scoped); legacy Promise handlers are
 * the only path that uses `tryPromise`.
 */
export const invokeWith = Effect.fnUntraced(function* <R>(
  actions: ReadonlyMap<string, RegisteredAction<R>>,
  ctx: KbContext<NodeIndex>,
  asked: ActionInvocation,
  scope: ActionMode["kind"] = "write",
): Effect.fn.Return<ActionReceipt, ActionSchemaError | DomainError, R> {
  const inherited = yield* CurrentCommitFrame;
  if (inherited !== null && inherited.open()) return yield* invokeCall(actions, ctx, asked, scope);
  const services = yield* Effect.context<R>();
  const held = commitFrame(
    yield* CurrentReactions,
    (invocation) => invokeReceiptWith(actions, ctx, invocation),
    services,
  );
  return yield* invokeCall(actions, ctx, asked, scope).pipe(
    Effect.onExit(() => held.drain),
    Effect.provideService(CurrentCommitFrame, held.frame),
    onceOnly(asked, held.frame, ctx.store),
  );
});

const invokeCall = Effect.fn("kb.invoke")(function* <R>(
  actions: ReadonlyMap<string, RegisteredAction<R>>,
  ctx: KbContext<NodeIndex>,
  asked: ActionInvocation,
  scope: ActionMode["kind"],
): Effect.fn.Return<ActionReceipt, ActionSchemaError | DomainError, R> {
  // A call an action makes while another runs is made as that one's caller.
  const outer = yield* CurrentCall;
  const made = callWithin(outer, asked);
  const { id } = made;
  // The chain this call runs in is the invoke core's to record, from the
  // call it nests in: nothing the caller sends can name it (`RunningCall.within`).
  const within = Object.freeze(callChain(outer).map((frame) => Object.freeze({ ...frame })));
  const depth = within.length + 1;
  if (depth > MAX_CALL_DEPTH) {
    return failed(id, "internal", `calls nest deeper than ${MAX_CALL_DEPTH}; ${id} is refused`, {
      depth,
    });
  }
  const entry = actions.get(id);
  const denied = callerRefusal(entry?.def, made);
  if (denied !== null) return failed(id, "forbidden", denied);
  if (entry === undefined) return failed(id, "unknown_action", `unknown action: ${id}`);
  if (scope === "read" && entry.def.mode.kind === "write") {
    return failed(id, "forbidden", `${id} is a write, and a call made while reading may only read`);
  }
  // Every call passes the interceptors, then is put to the guards as it will
  // run (`interception.ts`). Held as sealed data (`sealedPart`) so no listener,
  // handler (`CurrentCall`), or nested call can mutate it or the action def.
  const action = yield* sealedPart(
    approvalSubject(entry.def, (part) => actions.get(part)?.def.mode),
  );
  const family = familyOfSource(entry.source);
  // Fill required inputs omitted in a tab session (`context-fill.ts`).
  const fill = yield* fillFromSession(entry.def, invocationFor(entry.def, made), outer);
  const held = yield* sealedPart(fill.invocation);
  // Listeners run with read reach; the handler runs with its action's mode.
  const asCall = (as: ActionInvocation, reach: ActionMode["kind"]) =>
    Effect.provideService(
      CurrentCall,
      Object.freeze({ invocation: as, action, family, within, scope: reach }),
    );
  const interception = yield* CurrentInterception;
  const asRead =
    (as: ActionInvocation) =>
    <A, E, Env>(eff: Effect.Effect<A, E, Env>) =>
      withoutActingFamily(eff.pipe(asCall(as, "read")));
  const invocation = yield* interceptInput(interception, { ctx, invocation: held, action }).pipe(
    Effect.flatMap(sealedPart),
    asRead(held),
  );
  const { input } = invocation;
  const outcome = yield* guardBefore(interception, {
    ctx,
    invocation,
    action,
    family,
    within,
    phase: "invoke",
  }).pipe(asRead(invocation));
  const refusal = refusalOf(outcome, invocation);
  if (refusal !== null) return failed(id, refusal.code, refusal.message, refusal.details);

  const hinted = withContextHint(entry.def, invocation, yield* CurrentContextReferences);
  const parsed = yield* parseBySchema(entry.def.inputSchema, input).pipe(
    Effect.mapError((err) => (err instanceof ActionSchemaError ? hinted(err) : err)),
  );
  const outOfReach = scriptRefusal(entry.def, invocation, parsed, ctx);
  if (outOfReach !== null) return failed(id, "forbidden", outOfReach.message, outOfReach.details);
  const run = dispatch(entry, ctx, parsed);
  if (run === null) return failed(id, "internal", `action has no effect or handler: ${id}`);

  const produced = yield* stampHandler(run, {
    write: entry.def.mode.kind === "write",
    family,
    enteringScript: madeByScript(invocation) && (outer === null || !madeByScript(outer.invocation)),
  }).pipe(asCall(invocation, entry.def.mode.kind));
  const output = interceptOutput(interception, { ctx, invocation, action }, produced).pipe(
    asRead(invocation),
  );
  const projected = yield* outputForCaller(entry.def, made, output);
  return succeeded(id, projected, fill.context);
});

/**
 * Effect invoke that always succeeds with an {@link ActionReceipt}.
 * Surfaces compose this inside Effect programs; typed failures from
 * {@link invokeWith} are mapped through the canonical receipt mapper.
 * Requires {@link ActionHandlerEnv} so native handlers receive Layers.
 */
export const invokeReceiptWith = Effect.fn("kb.invokeReceipt")(function* <R>(
  actions: ReadonlyMap<string, RegisteredAction<R>>,
  ctx: KbContext<NodeIndex>,
  invocation: ActionInvocation,
  scope?: ActionMode["kind"],
): Effect.fn.Return<ActionReceipt, never, R> {
  return yield* invokeWith(actions, ctx, invocation, scope).pipe(
    Effect.catch((err) => Effect.succeed(receiptFromError(invocation.id, err))),
  );
});

export function receiptFromError(id: string, err: unknown): ActionReceipt {
  if (err instanceof ActionSchemaError) {
    return failed(id, "invalid_input", err.message, err.issues);
  }
  if (isZodError(err)) {
    return failed(id, "invalid_input", err.message, err.issues);
  }
  if (isDomainError(err)) {
    return failed(id, receiptCodeOf(err), err.message, err.details);
  }
  if (err instanceof ResolveError) {
    return failed(id, receiptCodeOf(err), err.message, err.details);
  }
  if (err instanceof Error) {
    // DocsError and extension errors alike: any Error carrying a valid
    // FailureCode `code` maps to a typed failure.
    const parsed = FailureCodeSchema.safeParse(
      Predicate.hasProperty(err, "code") ? err.code : undefined,
    );
    if (parsed.success) {
      const details = Predicate.hasProperty(err, "details") ? err.details : undefined;
      return failed(id, parsed.data, err.message, details);
    }
    return failed(id, "internal", err.message);
  }
  return failed(id, "internal", String(err));
}
