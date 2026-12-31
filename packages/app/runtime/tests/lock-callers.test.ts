/** Authority is a property of a live call, independent of where an action is registered. */
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import {
  CurrentCall,
  CurrentInterception,
  GraphWrites,
  type ActionHandlerEnv,
  type ActionInvocation,
  type ActionReceipt,
  type KbContext,
} from "@kb/contracts";
import { extensionNodeId, present, type KbNode } from "@kb/model";
import { interceptionOf, invokeReceiptWith, type RegisteredAction } from "@kb/operations";
import { kbRuntimeLayer } from "../src/layers.ts";
import { sessionRegistry, withSessionRegistry } from "../src/registry.ts";
import { openKb } from "../src/session.ts";

const kitty = extensionNodeId("kitty");
const rival = extensionNodeId("rival");
const dormant = extensionNodeId("dormant");
const people = "people";
const placed = "sys.f.lock";
const declared = "sys.f.extension.locks";
const released = "sys.f.extension.lockRelease";
const at = "2026-12-01T00:00:00.000Z";
const entry = (holder: string) => ({ holder, parts: ["node"] });
const value = (record: unknown) => ({ t: "str" as const, v: JSON.stringify(record) });
const note = (id: string, props: KbNode["props"] = {}): KbNode => ({
  id,
  text: id,
  props,
  children: [],
  createdAt: at,
  updatedAt: at,
});

/** The second column is the holder a successful call must actually write. */
const callers = [
  ["person", people],
  ["cli", people],
  ["approved agent", people],
  ["unapproved agent", null],
  ["script", null],
  ["reaction", null],
  ["Kitty", kitty],
  ["rival", rival],
  ["rival calls Kitty", kitty],
  ["guard", null],
  ["read", null],
  ["ended", null],
  ["read claims Kitty", null],
  ["read claims person", null],
  ["Kitty claims rival", kitty],
  ["Kitty claims person", kitty],
] as const;
type Caller = (typeof callers)[number][0];

function request(caller: Caller, id: string, input: Record<string, unknown>): ActionInvocation {
  const base = { id, input };
  if (caller === "script")
    return {
      ...base,
      actor: "script",
      script: { subject: null, grant: { reads: "graph", actions: [id] } },
    };
  if (caller === "reaction") return { ...base, actor: { kind: "reaction", id: "probe" } };
  if (caller === "approved agent" || caller === "unapproved agent")
    return { ...base, actor: "agent", approved: caller === "approved agent" };
  return { ...base, actor: caller === "cli" ? "cli" : "human", approved: true };
}

function probe(
  id: string,
  source: string,
  kind: "read" | "write",
  effect: NonNullable<RegisteredAction["effect"]>,
): RegisteredAction {
  const schema = { parse: (v: unknown) => v };
  return {
    source,
    aliases: [],
    effect,
    def: {
      id,
      title: id,
      description: id,
      mode: { kind },
      inputSchema: schema,
      outputSchema: schema,
    },
  };
}

const matrix = Effect.fn("lock.callerMatrix")(function* (
  ctx: KbContext,
  caller: Caller,
  holder: string | null,
) {
  const own = holder ?? people;
  const other = own === kitty ? rival : kitty;
  const fixtures = [
    note("free"),
    note("own", { [placed]: [value(entry(own))] }),
    note("other", { [placed]: [value(entry(other))] }),
    note("covered", { [placed]: [value(entry(kitty))] }),
    note(kitty),
    note(dormant, { [released]: [value({ at, count: 1 })] }),
    note("inject"),
  ];
  yield* ctx.store.commitEffect({ upserts: fixtures, deletes: [] }, { at });
  ctx.index.applyTx({ upserts: fixtures, deletes: [] });
  const registry = yield* sessionRegistry(ctx);
  const actions = new Map(registry.byId);
  const call = (id: string, input: Record<string, unknown> = {}) =>
    invokeReceiptWith(actions, ctx, request(caller, id, input));
  const records = [
    [placed, entry(kitty)],
    [declared, { tags: { "sys.tag.kitty": { parts: ["node"] } } }],
    [released, { at, count: 1 }],
  ] as const;
  const act = Effect.gen(function* () {
    const read = (id: string) => present(ctx.index.getNode(id), id).props;
    const refuse = Effect.fnUntraced(function* (
      id: string,
      input: Record<string, unknown>,
      field: string,
    ) {
      const result = yield* call(id, input);
      expect(result, caller + " " + id + " " + field).toMatchObject({
        status: "failed",
        code: "forbidden",
      });
    });
    const before = yield* ctx.store.fingerprint;
    for (const [field, record] of records) {
      const set = value(record);
      const input = { id: "inject", setProps: [{ field, value: set }] };
      yield* refuse("node.update", { ...input, force: true }, field);
      yield* refuse(
        "node.batch",
        { calls: [{ action: "node.update", input }], force: true },
        field,
      );
      actions.set(
        "probe.commit",
        probe("probe.commit", "core", "write", () =>
          Effect.gen(function* () {
            const writes = yield* GraphWrites;
            yield* writes.commit(() =>
              Effect.succeed({ upserts: [note("inject", { [field]: [set] })], deletes: [] }),
            );
            return {};
          }),
        ),
      );
      yield* refuse("probe.commit", {}, field);
      yield* refuse(
        "node.putBack",
        { nodes: [note("restored", { [field]: [set] })], parent: null, force: true },
        field,
      );
    }
    expect(yield* ctx.store.fingerprint).toBe(before);
    const check = Effect.fnUntraced(function* (
      id: string,
      input: Record<string, unknown>,
      output?: Record<string, unknown>,
    ) {
      const fingerprint = yield* ctx.store.fingerprint;
      const result = yield* call(id, input);
      if (output) expect(result, id).toMatchObject({ status: "succeeded", output });
      else {
        expect(result, id).toMatchObject({
          status: "failed",
          code: caller === "unapproved agent" ? "approval_required" : "forbidden",
        });
        expect(yield* ctx.store.fingerprint).toBe(fingerprint);
      }
    });
    yield* check(
      "node.lock",
      { id: "free", parts: ["node"] },
      holder !== null ? { holder } : undefined,
    );
    expect(read("free")[placed]).toEqual(holder !== null ? [value(entry(holder))] : undefined);
    yield* check(
      "node.unlock",
      { id: "own" },
      holder !== null ? { holder, released: true } : undefined,
    );
    expect(read("own")[placed]).toEqual(holder !== null ? undefined : [value(entry(own))]);
    yield* check("node.unlock", { id: "other" });
    expect(read("other")[placed]).toEqual([value(entry(other))]);
    yield* check(
      "lock.release",
      { holder: "kitty" },
      holder === people ? { released: true } : undefined,
    );
    expect(Boolean(read(kitty)[released])).toBe(holder === people);
    yield* check(
      "lock.adopt",
      { holder: "dormant" },
      holder === people ? { adopted: true } : undefined,
    );
    expect(Boolean(read(dormant)[released])).toBe(holder !== people);
    return true;
  });
  return yield* withSessionRegistry(Effect.succeed(registry), () =>
    runAs(caller, ctx, actions, call, act),
  );
});

type Attempt = Effect.Effect<boolean, never, ActionHandlerEnv>;
type Call = (id: string) => Effect.Effect<ActionReceipt, never, ActionHandlerEnv>;
const runAs = Effect.fnUntraced(function* (
  caller: Caller,
  ctx: KbContext,
  actions: Map<string, RegisteredAction>,
  call: Call,
  act: Attempt,
) {
  const read = caller.startsWith("read");
  const family = caller === "rival" ? "rival" : "kitty";
  const forged = caller.endsWith("person") ? null : read ? "kitty" : "rival";
  const attempt = caller.includes("claims")
    ? act.pipe(
        Effect.provideService(CurrentCall, {
          invocation: request("approved agent", "fake", {}),
          action: { id: "fake", mode: { kind: "write" } },
          family: forged,
          within: [],
          scope: "write",
        }),
      )
    : act;
  const enter = "ext." + family + ".probe";
  actions.set(
    enter,
    probe(enter, "ext:" + family, read ? "read" : "write", () => attempt),
  );
  if (caller === "guard") {
    const actual = yield* CurrentInterception;
    let checked = false;
    const listeners = interceptionOf({
      guards: [
        {
          id: "probe",
          owner: "probe",
          value: {
            match: enter,
            before: () =>
              Effect.gen(function* () {
                checked = yield* act.pipe(
                  Effect.provideService(CurrentInterception, actual),
                  Effect.provide(kbRuntimeLayer(ctx)),
                );
                return { decision: "allow" as const };
              }),
          },
        },
      ],
    });
    actions.set(
      enter,
      probe(enter, "ext:kitty", "write", () => Effect.succeed(true)),
    );
    yield* call(enter).pipe(Effect.provideService(CurrentInterception, listeners));
    expect(checked).toBe(true);
    return;
  }
  if (caller === "ended") {
    let replay: Attempt | undefined;
    actions.set(
      enter,
      probe(enter, "ext:kitty", "write", () =>
        Effect.gen(function* () {
          replay = act.pipe(Effect.provideContext(yield* Effect.context<ActionHandlerEnv>()));
          return true;
        }),
      ),
    );
    yield* call(enter);
    yield* present(replay, "capture a live call");
    return;
  }
  if (caller === "rival calls Kitty") {
    actions.set(
      "ext.rival.probe",
      probe("ext.rival.probe", "ext:rival", "write", () => call(enter)),
    );
    expect(yield* call("ext.rival.probe")).toMatchObject({
      status: "succeeded",
      output: { status: "succeeded", output: true },
    });
    return;
  }
  if (read || family === "rival" || caller.startsWith("Kitty")) {
    expect(yield* call(enter)).toMatchObject({ status: "succeeded", output: true });
  } else yield* act;
});

for (const [caller, holder] of callers) {
  test("lock authority of " + caller, async () => {
    const root = await mkdtemp(join(tmpdir(), "kb-lock-caller-"));
    const ctx = await openKb(root);
    try {
      await Effect.runPromise(
        matrix(ctx, caller, holder).pipe(Effect.provide(kbRuntimeLayer(ctx))),
      );
    } finally {
      await Effect.runPromise(ctx.store.closeEffect);
      await rm(root, { recursive: true, force: true });
    }
  });
}
