import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setPostAction } from "@/api/action";
import { fixtureGraph } from "@/api/fixture-graph";
import { invoke, resetPushLaneForTests } from "@/session/runtime";
import { followGraph, whenGraphSettles } from "@/stores/graph-settled";
import { useGraphStore } from "@/stores/graph.store";

const [row] = structuredClone(fixtureGraph.nodes);

/** The server's write number `n` reaches the page. */
const write = (n: number) => {
  if (row === undefined) throw new Error("the fixture graph is empty");
  useGraphStore.getState().applyTx([{ ...row, text: `write ${n}` }], [], { rev: n });
};

/** `count` writes from number `from`, `every` ms apart. */
async function writes(count: number, every: number, from = 2): Promise<void> {
  for (let n = from; n < from + count; n++) {
    write(n);
    await vi.advanceTimersByTimeAsync(every);
  }
}

const page = () => useGraphStore.getState();

describe("a graph that settles after a change", () => {
  let stop: () => void;
  const settled = vi.fn<() => unknown>();
  beforeEach(() => {
    vi.useFakeTimers();
    settled.mockReset();
    useGraphStore.getState().hydrateFromWire(structuredClone(fixtureGraph.nodes), 1, "api");
    stop = whenGraphSettles(settled);
  });
  afterEach(() => {
    stop();
    vi.useRealTimers();
  });

  it("is told of once, a second after the last write of a run", async () => {
    await writes(20, 100);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(850);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    expect(settled).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(settled).toHaveBeenCalledTimes(1);
  });

  it("is told of every five seconds while the writes never pause", async () => {
    await writes(600, 50);
    expect(settled.mock.calls.length).toBeGreaterThanOrEqual(5);
    expect(settled.mock.calls.length).toBeLessThanOrEqual(6);
  });

  it("is no change while only this tab has the write, and is one once the server has it", async () => {
    setPostAction(() => new Promise(() => {}));
    try {
      const before = page().index?.generation;
      const id = fixtureGraph.nodes[0]?.id;
      expect(await invoke("node.update", { id, text: "only here" })).toMatchObject({
        status: "succeeded",
      });
      expect(page().index?.generation).not.toBe(before);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(settled).not.toHaveBeenCalled();
      page().applyTx([], [], { rev: 2 });
      await vi.advanceTimersByTimeAsync(1000);
      expect(settled).toHaveBeenCalledTimes(1);
    } finally {
      resetPushLaneForTests();
      setPostAction(null);
    }
  });

  it.each(["resolve", "reject"] as const)(
    "is told of again only once what it began is done, once for all that settled meanwhile (%s)",
    async (how) => {
      const readings: PromiseWithResolvers<void>[] = [];
      settled.mockImplementation(() => {
        const next = Promise.withResolvers<void>();
        readings.push(next);
        return next.promise;
      });
      await writes(1, 1000);
      expect(readings).toHaveLength(1);
      await writes(3, 2000, 10);
      expect(readings).toHaveLength(1);
      readings[0]?.[how]();
      await vi.advanceTimersByTimeAsync(0);
      expect(readings).toHaveLength(2);
      readings[1]?.[how]();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(readings).toHaveLength(2);
      await writes(1, 1000, 20);
      expect(readings).toHaveLength(3);
      // Stopped while it is being read: what moves after that is told to nobody.
      write(30);
      stop();
      readings[2]?.[how]();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(readings).toHaveLength(3);
    },
  );

  it("is read at once by what follows it, and again only after that", async () => {
    const readings: PromiseWithResolvers<void>[] = [];
    const unfollow = followGraph(() => {
      const next = Promise.withResolvers<void>();
      readings.push(next);
      return next.promise;
    });
    expect(readings).toHaveLength(1);
    await writes(1, 5000);
    expect(readings).toHaveLength(1);
    readings[0]?.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(readings).toHaveLength(2);
    unfollow();
  });
});
