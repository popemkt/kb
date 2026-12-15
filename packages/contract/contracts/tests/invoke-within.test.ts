/**
 * Calls a family's code makes inside its own running call
 * (`invoke-within.ts`): they take the scope and the caller from the running
 * call, never from their author, and refuse when no call runs or no invoke
 * core is under the running code.
 */
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import {
  CoreInvoke,
  CurrentCall,
  actionAvailable,
  invokeAction,
  type ActionMode,
  type CoreInvoker,
  type DecidedEntry,
  type RunningCall,
} from "@kb/contracts";

const running = (scope: ActionMode["kind"]): RunningCall => ({
  invocation: { id: "ext.a.run", input: {}, actor: "human" },
  action: { id: "ext.a.run", mode: { kind: scope } },
  family: "a",
  within: [],
  scope,
});

const entry = (id: string, kind: ActionMode["kind"]): DecidedEntry => ({
  id,
  title: id,
  description: id,
  mode: { kind },
  inputSchema: {},
  outputSchema: {},
  decision: "allow",
});

/** A core that answers the manifest with one read and one write, and records every other call with its scope. */
function recordingCore(calls: Array<{ id: string; scope: ActionMode["kind"] }>): CoreInvoker {
  return (request, scope) =>
    Effect.sync(() => {
      if (request.id === "kb.manifest") {
        return {
          status: "succeeded" as const,
          id: request.id,
          output: { actions: [entry("ext.a.reads", "read"), entry("ext.a.writes", "write")] },
        };
      }
      calls.push({ id: request.id, scope });
      return { status: "succeeded" as const, id: request.id, output: null };
    });
}

describe("outside a running call", () => {
  test("invokeAction is refused, naming why, and actionAvailable is false", async () => {
    const calls: Array<{ id: string; scope: ActionMode["kind"] }> = [];
    const [receipt, available] = await Effect.runPromise(
      Effect.all([invokeAction("ext.a.reads", {}), actionAvailable("ext.a.reads")]).pipe(
        Effect.provideService(CoreInvoke, recordingCore(calls)),
      ),
    );
    expect(receipt).toMatchObject({ status: "failed", code: "forbidden" });
    expect(available).toBe(false);
    expect(calls).toEqual([]);
  });
});

describe("with no invoke core under the running call", () => {
  test("invokeAction fails as internal, and actionAvailable is false", async () => {
    const [receipt, available] = await Effect.runPromise(
      Effect.all([invokeAction("ext.a.reads", {}), actionAvailable("ext.a.reads")]).pipe(
        Effect.provideService(CurrentCall, running("write")),
      ),
    );
    expect(receipt).toMatchObject({ status: "failed", code: "internal" });
    expect(available).toBe(false);
  });
});

describe("inside a running call", () => {
  test("a call is made at the running call's scope, which actionAvailable answers by", async () => {
    for (const scope of ["read", "write"] as const) {
      const calls: Array<{ id: string; scope: ActionMode["kind"] }> = [];
      const [reads, writes] = await Effect.runPromise(
        Effect.gen(function* () {
          yield* invokeAction("ext.a.writes", {});
          return [yield* actionAvailable("ext.a.reads"), yield* actionAvailable("ext.a.writes")];
        }).pipe(
          Effect.provideService(CurrentCall, running(scope)),
          Effect.provideService(CoreInvoke, recordingCore(calls)),
        ),
      );
      expect(calls).toEqual([{ id: "ext.a.writes", scope }]);
      expect(reads).toBe(true);
      expect(writes).toBe(scope === "write");
    }
  });
});
