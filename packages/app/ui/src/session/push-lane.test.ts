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
const answerOf = async (push: Push) =>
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

  it("refuses at once what does not wait: asked alone, queued behind a write, or asked while parked", async () => {
    const { lane, set, asked } = server();
    const away = "kb is not reachable. Try again when it is back.";
    set("down");
    expect(await answerOf(lane.push(write("read"), { waits: false }))).toBe(away);
    expect(lane.state()).toEqual({ waiting: 0, pace: "moving" });
    lane.push(write("a"), { waits: true });
    const queued = answerOf(lane.push(write("read"), { waits: false }));
    expect(await queued).toBe(away);
    expect(await answerOf(lane.push(write("read"), { waits: false }))).toBe(away);
    expect(asked.map(({ id }) => id)).toEqual(["read", "a"]);
    expect(lane.state()).toEqual({ waiting: 1, pace: "parked" });
  });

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
