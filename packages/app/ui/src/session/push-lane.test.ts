import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionRequest } from "@kb/contracts";
import type { ActionResponse } from "@/api/action";
import { Unreached } from "@/api/reach";
import { PushLane, type Push } from "./push-lane.ts";

const LINGER = 280;

/** A server that answers, refuses, is away, or does the work and loses its answer. */
function server() {
  const committed: ActionRequest[] = [];
  const asked: ActionRequest[] = [];
  const s = { mode: "up" as "up" | "down" | "cut", refuse: new Set<string>(), committed, asked };
  const post = async (call: ActionRequest): Promise<ActionResponse> => {
    asked.push(call);
    if (s.mode === "down") throw new Unreached("refused");
    if (s.refuse.has(call.id)) {
      return { status: "failed", id: call.id, code: "conflict", message: "changed" };
    }
    if (!committed.some(({ callId }) => callId === call.callId)) committed.push(call);
    if (s.mode === "cut") throw new Unreached("the answer was cut");
    return { status: "succeeded", id: call.id, output: null, rev: committed.length };
  };
  let calls = 0;
  return {
    ...s,
    set: (mode: typeof s.mode) => (s.mode = mode),
    lane: new PushLane(post, () => `call-${++calls}`),
  };
}

const write = (id: string, input: unknown = {}): ActionRequest => ({ id, input });
const done = (id: string): ActionResponse => ({ status: "succeeded", id, output: null, rev: 1 });
const answerOf = async (push: Pick<Push, "answer">) =>
  push.answer.then(
    ({ status }) => status,
    (error: unknown) => (error instanceof Error ? error.message : "?"),
  );

describe("the push lane over a server that goes away", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("keeps what waits in order, and sends it once the server is back", async () => {
    const { lane, set, committed, asked } = server();
    set("down");
    const answers = ["a", "b", "c"].map((id) => answerOf(lane.push(write(id), { waits: true })));
    await vi.advanceTimersByTimeAsync(0);
    expect(asked.map(({ id }) => id)).toEqual(["a"]);
    expect(lane.state()).toEqual({ waiting: 3, pace: "parked" });

    const paces: string[] = [];
    lane.subscribe(() => paces.push(`${lane.state().pace} ${lane.state().waiting}`));
    set("up");
    lane.resume();
    await vi.advanceTimersByTimeAsync(0);
    expect(await Promise.all(answers)).toEqual(["succeeded", "succeeded", "succeeded"]);
    expect(committed.map(({ id }) => id)).toEqual(["a", "b", "c"]);
    expect(paces).toEqual(["catching-up 3", "catching-up 2", "catching-up 1", "moving 0"]);
  });

  it("asks again by itself after a pause that doubles, up to ten seconds", async () => {
    const { lane, set, asked } = server();
    set("down");
    lane.push(write("a"), { waits: true });
    await vi.advanceTimersByTimeAsync(0);
    const at: number[] = [];
    const start = Date.now();
    for (let seen = asked.length; Date.now() - start < 40_000;) {
      await vi.advanceTimersByTimeAsync(100);
      if (asked.length > seen) at.push(Date.now() - start);
      seen = asked.length;
    }
    expect(at).toEqual([500, 1500, 3500, 7500, 15_500, 25_500, 35_500]);
    set("up");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(lane.state()).toEqual({ waiting: 0, pace: "moving" });
  });

  it("takes calls again once the server is back, also while it is asking again already", async () => {
    const answers: PromiseWithResolvers<ActionResponse>[] = [];
    const asked: string[] = [];
    const lane = new PushLane(
      ({ id }) => {
        asked.push(id);
        const next = Promise.withResolvers<ActionResponse>();
        answers.push(next);
        return next.promise;
      },
      () => "call",
    );
    lane.push(write("a"), { waits: true });
    answers[0]?.reject(new Unreached("refused"));
    await vi.advanceTimersByTimeAsync(500);
    // It asks again by itself, and has no answer yet: still parked, until it is told.
    expect([asked, lane.state().pace]).toEqual([["a", "a"], "parked"]);
    lane.resume();
    expect(lane.state()).toEqual({ waiting: 1, pace: "catching-up" });
    const read = answerOf({ answer: lane.read(write("read")) });
    answers[1]?.resolve(done("a"));
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toEqual(["a", "a", "read"]);
    answers[2]?.resolve(done("read"));
    expect(await read).toBe("succeeded");
    expect(lane.state()).toEqual({ waiting: 0, pace: "moving" });
    // A server that was not back after all parks it again.
    lane.push(write("b"), { waits: true });
    answers[3]?.reject(new Unreached("refused"));
    await vi.advanceTimersByTimeAsync(500);
    lane.resume();
    answers[4]?.reject(new Unreached("refused"));
    await vi.advanceTimersByTimeAsync(0);
    expect(lane.state()).toEqual({ waiting: 1, pace: "parked" });
  });

  it("asks again under the same call id, so a write whose answer was lost commits once", async () => {
    const { lane, set, committed, asked } = server();
    set("cut");
    const answer = answerOf(lane.push(write("a"), { waits: true }));
    await vi.advanceTimersByTimeAsync(0);
    expect(committed).toHaveLength(1);
    set("up");
    lane.resume();
    expect(await answer).toBe("succeeded");
    expect(asked.map(({ callId }) => callId)).toEqual(["call-1", "call-1"]);
    expect(committed).toHaveLength(1);
  });

  it("goes on past a refusal, which answers its own write only", async () => {
    const { lane, set, refuse, committed } = server();
    set("down");
    const answers = ["a", "b", "c"].map((id) => answerOf(lane.push(write(id), { waits: true })));
    await vi.advanceTimersByTimeAsync(0);
    refuse.add("b");
    set("up");
    lane.resume();
    expect(await Promise.all(answers)).toEqual(["succeeded", "failed", "succeeded"]);
    expect(committed.map(({ id }) => id)).toEqual(["a", "c"]);
  });

  it("sends what a refused call is made into in its place, before what is behind it, as a new call", async () => {
    const { lane, refuse, asked, committed, set } = server();
    refuse.add("a");
    let away = true;
    const again = async (sent: ActionRequest) => {
      if (away) throw new Unreached("away again");
      return sent.id === "a" ? write("a, on theirs", sent.input) : null;
    };
    const answers = ["a", "b"].map((id) => answerOf(lane.push(write(id), { waits: true, again })));
    await vi.advanceTimersByTimeAsync(0);
    // The server went while the call was made again: it waits as any call does.
    expect(lane.state()).toEqual({ waiting: 2, pace: "parked" });
    away = false;
    set("up");
    lane.resume();
    expect(await Promise.all(answers)).toEqual(["succeeded", "succeeded"]);
    expect(asked.map(({ id, callId }) => [id, callId])).toEqual([
      ["a", "call-1"],
      ["a", "call-1"],
      ["a, on theirs", "call-2"],
      ["b", "call-3"],
    ]);
    expect(committed.map(({ id }) => id)).toEqual(["a, on theirs", "b"]);
    refuse.add("b");
    expect(await answerOf(lane.push(write("b"), { waits: true, again }))).toBe("failed");
  });

  it.each([
    ["a write", (lane: PushLane) => lane.push(write("ask"), { waits: false }).answer],
    ["a read", (lane: PushLane) => lane.read(write("ask"))],
  ])(
    "refuses at once %s that does not wait: asked alone, behind a write, or while parked",
    async (_, ask) => {
      const { lane, set, asked } = server();
      const away = "kb is not reachable. Try again when it is back.";
      set("down");
      expect(await answerOf({ answer: ask(lane) })).toBe(away);
      expect(lane.state()).toEqual({ waiting: 0, pace: "moving" });
      lane.push(write("a"), { waits: true });
      expect(await answerOf({ answer: ask(lane) })).toBe(away);
      expect(await answerOf({ answer: ask(lane) })).toBe(away);
      expect(asked.map(({ id }) => id)).toEqual(["ask", "a"]);
      expect(lane.state()).toEqual({ waiting: 1, pace: "parked" });
    },
  );

  it("lets a keystroke join the last write that was never sent, and no other", async () => {
    const { lane, set, committed } = server();
    set("down");
    const first = lane.push(write("text", "a"), { waits: true, linger: LINGER });
    expect(lane.joinable(first)).toBe(true);
    await vi.advanceTimersByTimeAsync(LINGER);
    // It was sent, so the server may have it: the next keystroke is a write of its own.
    expect(lane.joinable(first)).toBe(false);

    const second = lane.push(write("text", "ab"), { waits: true, linger: LINGER });
    await vi.advanceTimersByTimeAsync(10 * LINGER);
    expect(lane.joinable(second)).toBe(true);
    lane.rejoin(second, write("text", "abc"), LINGER);
    expect(lane.state()).toEqual({ waiting: 2, pace: "parked" });

    lane.push(write("split"), { waits: true });
    expect(lane.joinable(second)).toBe(false);
    set("up");
    lane.resume();
    await vi.advanceTimersByTimeAsync(0);
    expect(committed.map(({ id, input }) => [id, input])).toEqual([
      ["text", "a"],
      ["text", "abc"],
      ["split", {}],
    ]);
  });
});

/** What a person's page does, `after` ms from what it did before. */
interface Step {
  readonly does: "types" | "writes" | "reads";
  readonly after: number;
}

/**
 * The page's writes as a server that takes 40 ms for each got them, and when,
 * with or without the reads among `steps`, none of which is ever answered.
 * Each write carries the number of the step it holds the last of.
 */
async function writesOf(steps: readonly Step[], reading: boolean) {
  const sent: (readonly [at: number, id: string, upTo: unknown])[] = [];
  /** For each read asked: the last write made before it, and the last the server had answered. */
  const seen: { readonly made: number; readonly held: number }[] = [];
  const start = Date.now();
  let held = -1;
  const lane = new PushLane(
    ({ id, input }) =>
      id === "read"
        ? new Promise(() => seen.push({ made: Number(input), held }))
        : new Promise((resolve) => {
            sent.push([Date.now() - start, id, input]);
            setTimeout(() => {
              held = Number(input);
              resolve({ status: "succeeded", id, output: null, rev: held });
            }, 40);
          }),
    () => "call",
  );
  let made = -1;
  let typed: Push | undefined;
  for (const [n, { does, after }] of steps.entries()) {
    await vi.advanceTimersByTimeAsync(after);
    if (does === "reads") {
      if (reading) void lane.read(write("read", made));
      continue;
    }
    made = n;
    if (does === "writes") lane.push(write("write", n), { waits: true });
    else if (typed !== undefined && lane.joinable(typed))
      lane.rejoin(typed, write("text", n), LINGER);
    else typed = lane.push(write("text", n), { waits: true, linger: LINGER });
  }
  await vi.advanceTimersByTimeAsync(10_000);
  return { sent, seen };
}

describe("a read on the push lane", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("changes nothing of the writes, and is asked once those before it are answered", async () => {
    const step = fc.record({
      does: fc.constantFrom("types", "types", "writes", "reads"),
      after: fc.constantFrom(0, 10, 60, 200, 300),
    } as const);
    await fc.assert(
      fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 20 }), async (steps) => {
        const { sent, seen } = await writesOf(steps, true);
        expect(sent).toEqual((await writesOf(steps, false)).sent);
        expect(seen).toHaveLength(steps.filter(({ does }) => does === "reads").length);
        for (const { made, held } of seen) expect(held).toBeGreaterThanOrEqual(made);
      }),
      { numRuns: 200 },
    );
  });
});
