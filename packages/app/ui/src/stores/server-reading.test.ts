import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadManifest } from "@/lib/manifest";
import { serverReading } from "@/stores/server-reading";
import { useUiStore } from "@/stores/ui.store";

const connection = (status: "open" | "closed") => useUiStore.getState().setWsStatus(status);
const manifest = () =>
  loadManifest(Promise.resolve({ manifest: { actions: [], views: [], extensions: [] } }));
/** Everything already started, done. */
const turn = () => vi.advanceTimersByTimeAsync(0);

/** A reading whose askings are answered by hand, in the order they were made. */
function reading() {
  const asked: PromiseWithResolvers<string>[] = [];
  const seen: string[] = [];
  const followed = serverReading(
    () => {
      const next = Promise.withResolvers<string>();
      asked.push(next);
      return next.promise;
    },
    (answer) => seen.push(answer),
    (answer) => answer === "failed",
  );
  return {
    ...followed,
    seen,
    times: () => asked.length,
    answer: async (n: number, answer: string) => {
      asked[n]?.resolve(answer);
      await turn();
    },
  };
}

describe("a reading of the server", () => {
  let stop: () => void;
  beforeEach(() => {
    vi.useFakeTimers();
    connection("closed");
  });
  afterEach(() => {
    stop();
    vi.useRealTimers();
    useUiStore.setState({ wsStatus: "idle" });
  });

  it("is asked again as the manifest is, and for a connection that opens only while it failed", async () => {
    const list = reading();
    stop = list.follow();
    void list.ask();
    await list.answer(0, "failed");
    expect(list.times()).toBe(1);
    connection("open");
    await list.answer(1, "read");
    connection("closed");
    connection("open");
    await vi.advanceTimersByTimeAsync(5000);
    expect(list.times()).toBe(2);
    await manifest();
    expect(list.times()).toBe(3);
    await list.answer(2, "read again");
    expect(list.seen).toEqual(["failed", "read", "read again"]);
  });

  it("is asked again when an asking made while kb was away fails only after it is back", async () => {
    const list = reading();
    stop = list.follow();
    void list.ask();
    connection("open");
    await list.answer(0, "failed");
    await vi.advanceTimersByTimeAsync(1000);
    expect(list.times()).toBe(2);
  });

  it("that kb refuses is asked once more for each connection, not over and over", async () => {
    connection("open");
    const list = reading();
    stop = list.follow();
    void list.ask();
    await list.answer(0, "failed");
    await vi.advanceTimersByTimeAsync(1000);
    await list.answer(1, "failed");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(list.times()).toBe(2);
    connection("closed");
    connection("open");
    expect(list.times()).toBe(3);
  });

  it("is asked no more once it is not followed, a failure on its way included", async () => {
    const list = reading();
    stop = list.follow();
    void list.ask();
    await list.answer(0, "failed");
    void list.ask();
    stop();
    await list.answer(1, "failed");
    connection("open");
    await manifest();
    await vi.advanceTimersByTimeAsync(5000);
    expect(list.times()).toBe(2);
  });

  it("is settled once the latest asking is published, whichever started it", async () => {
    const list = reading();
    stop = list.follow();
    void list.ask();
    let settled = false;
    void list.settled().then(() => (settled = true));
    await manifest();
    await list.answer(0, "older");
    expect([settled, list.seen]).toEqual([false, []]);
    await list.answer(1, "newer");
    expect([settled, list.seen]).toEqual([true, ["newer"]]);
  });
});
