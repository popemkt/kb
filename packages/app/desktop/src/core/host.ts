import { Effect, Schema } from "effect";
/** Where an action goes: the host's origin, and the credential a remote host asks for. */
export interface CaptureHost {
  readonly origin: string;
  readonly token?: string;
}

/** The outer `/api/action` envelope; each action's output is checked with its shared schema from `@kb/contracts`. */
const ActionAnswerSchema = Schema.Union([
  Schema.Struct({ status: Schema.Literal("succeeded"), output: Schema.Unknown }),
  Schema.Struct({
    status: Schema.Literal("failed"),
    code: Schema.optionalKey(Schema.String),
    message: Schema.optionalKey(Schema.String),
  }),
]);
export const decodeAnswer = Schema.decodeUnknownOption(ActionAnswerSchema);

/** Call `id` with `input` on `host`'s action endpoint, as a program (no Origin), with its credential when it has one. */
export const callAction = Effect.fn("kb.desktop.host.call")(function* (
  host: CaptureHost,
  id: string,
  input: unknown,
): Effect.fn.Return<unknown, string> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (host.token !== undefined) headers.authorization = `Bearer ${host.token}`;
  const res = yield* Effect.tryPromise({
    try: (signal) =>
      fetch(new URL("/api/action", host.origin), {
        method: "POST",
        headers,
        body: JSON.stringify({ id, input }),
        signal,
      }),
    catch: (err) =>
      `could not reach ${host.origin}: ${err instanceof Error ? err.message : String(err)}`,
  }).pipe(
    Effect.timeoutOrElse({
      duration: "15 seconds",
      orElse: () => Effect.fail(`${host.origin} did not answer`),
    }),
  );
  const body: unknown = yield* Effect.promise(() => res.json().catch(() => null));
  if (body === null) return yield* Effect.fail(`the host answered HTTP ${res.status}`);
  return body;
});
