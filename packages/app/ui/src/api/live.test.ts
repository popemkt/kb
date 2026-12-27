import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GraphSnapshot } from "@kb/contracts";
import { setFetchGraphSnapshot } from "@/api/graph";
import { fixtureGraph } from "@/api/fixture-graph";
import { useGraphStore } from "@/stores/graph.store";
import { resetOutlineStore } from "@/test-support/outline-store";
import { setPostAction } from "@/api/action";
import { Unreached } from "@/api/reach";
import { loadManifest, servedManifest } from "@/lib/manifest";
import { invoke, pushes, resetPushLaneForTests } from "@/session/runtime";
import { onReachable } from "@/stores/reload";
import { useUiStore } from "@/stores/ui.store";
import { extensionRow } from "@kb/contracts";
import { createLiveClient } from "./live";
import { FakeWsSocket } from "@/test-support/ws";
import { outlineNodes, useOutlineStore } from "@kb/outline-ui";
import { watchForNewBuild } from "@kb/ui-sdk";

function resetStore(): void {
  resetOutlineStore();
}

/** Poll until pred holds (works under both vitest and bun test). */
async function until(pred: () => boolean, timeoutMs = 1000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error("timeout in until()");
    await new Promise((r) => setTimeout(r, 5));
  }
}

function stubFetch(handler: (input: RequestInfo | URL) => Promise<Response>): {
  calls: Array<string>;
} {
  const calls: string[] = [];
  globalThis.fetch = async (input: RequestInfo | URL) => {
    calls.push(input instanceof Request ? input.url : String(input));
    return handler(input);
  };
  return { calls };
}

const origFetch = globalThis.fetch;

/** The live client hands events to the replica once per frame; wait one out. */
async function nextFrame(): Promise<void> {
  await new Promise((r) => setTimeout(r, 0));
}

/** A node a burst frame brings. */
function burstNode(n: number) {
  return {
    id: `n.burst-${n}`,
    text: `burst ${n}`,
    props: {},
    children: [],
    createdAt: "2026-08-08T00:00:00.000Z",
    updatedAt: "2026-08-08T00:00:00.000Z",
  };
}

/** Deliver a server message and let the frame that carries it to the replica pass. */
async function deliver(socket: FakeWsSocket, msg: Parameters<FakeWsSocket["deliver"]>[0]) {
  socket.deliver(msg);
  await nextFrame();
}

describe("live wiring: a gap is caught up, a snapshot is the fallback", () => {
  beforeEach(() => {
    resetStore();
    setFetchGraphSnapshot(null);
    setPostAction(async () => ({
      status: "succeeded",
      id: "kb.manifest",
      rev: 0,
      output: { actions: [], views: [], extensions: [] },
    }));
  });
  afterEach(() => {
    globalThis.fetch = origFetch;
    setFetchGraphSnapshot(null);
    setPostAction(null);
  });

  it("reloads the page when a server that predates conditional text edits says hello", async () => {
    const idle = Promise.withResolvers<void>();
    const storage = new Map<string, string>();
    const announced: string[] = [];
    const reloaded = Promise.withResolvers<void>();
    const stopWatching = watchForNewBuild(new EventTarget(), {
      build: "/static/index-conditional-text.js",
      storage: {
        getItem: (key) => storage.get(key) ?? null,
        setItem: (key, value) => void storage.set(key, value),
      },
      announce: (state) => announced.push(state),
      idle: () => idle.promise,
      away: () => false,
      reachable: () => Promise.resolve(true),
      onReachable: () => () => {},
      carry: () => {},
      reload: () => reloaded.resolve(),
    });
    const socket = new FakeWsSocket();
    const client = createLiveClient({ url: "ws://test/ws", makeSocket: () => socket });
    try {
      client.connect();
      socket.accept();
      socket.deliver({ op: "hello", rev: 1, protocol: 11 });
      expect(announced).toEqual(["waiting"]);
      idle.resolve();
      await reloaded.promise;
      expect(announced).toEqual(["waiting", "reloading"]);
    } finally {
      client.disconnect();
      stopWatching();
    }
  });

  it("has what waits for kb to be back asked again behind the writes that waited, not refused", async () => {
    useGraphStore.getState().hydrateFromWire(structuredClone(fixtureGraph.nodes), 1, "api");
    useUiStore.getState().setWsStatus("closed");
    await loadManifest(
      Promise.resolve({
        manifest: {
          actions: [
            {
              id: "x.list",
              title: "List",
              description: "",
              mode: { kind: "read" },
              decision: "allow",
            },
          ],
          views: [],
          extensions: [],
        },
      }),
    );
    const asked: string[] = [];
    setPostAction(() => Promise.reject(new Unreached("away")));
    await invoke("node.update", { id: "n.root-a", text: "written while kb was away" });
    await until(() => pushes.state().pace === "parked");
    const back = Promise.withResolvers<unknown>();
    const stop = onReachable(() => back.resolve(invoke("x.list", {})));
    const socket = new FakeWsSocket();
    const client = createLiveClient({ url: "ws://test/ws", makeSocket: () => socket });
    try {
      setPostAction(async ({ id }) => {
        asked.push(id);
        return { status: "succeeded", id, output: {}, rev: 2 };
      });
      client.connect();
      socket.accept();
      expect(await back.promise).toMatchObject({ status: "succeeded" });
      expect(asked).toEqual(["node.update", "x.list"]);
    } finally {
      stop();
      client.disconnect();
      resetPushLaneForTests();
    }
  });

  it("catches up from the tx frames the server holds — no refetch", async () => {
    useGraphStore.getState().hydrateFromWire(fixtureGraph.nodes, 1, "api");
    const fetchStub = stubFetch(async () => new Response("{}"));

    const socket = new FakeWsSocket();
    const client = createLiveClient({ url: "ws://test/ws", makeSocket: () => socket });
    client.connect();
    socket.accept();
    await deliver(socket, { op: "hello", rev: 1 });

    // rev jumps 1 → 3: ask, do not refetch.
    await deliver(socket, { op: "tx", rev: 3, upserts: [], deletes: [] });
    expect(socket.sent.map((s) => JSON.parse(s) as { op: string })).toContainEqual({
      op: "since",
      rev: 1,
    });
    expect(fetchStub.calls).toEqual([]);

    const arrived = {
      id: "n.from-since",
      text: "arrived via since",
      props: {},
      children: [],
      createdAt: "2026-08-08T00:00:00.000Z",
      updatedAt: "2026-08-08T00:00:00.000Z",
    };
    await deliver(socket, { op: "tx", rev: 2, upserts: [arrived], deletes: [] });
    await deliver(socket, { op: "tx", rev: 3, upserts: [], deletes: [] });
    expect(useGraphStore.getState().rev).toBe(3);
    expect(outlineNodes().has("n.from-since")).toBe(true);
    expect(fetchStub.calls).toEqual([]);
    client.disconnect();
  });

  it("refetches the snapshot when the server answers snapshot-required", async () => {
    useGraphStore.getState().hydrateFromWire(fixtureGraph.nodes, 1, "api");

    const serverSnapshot: GraphSnapshot = {
      rev: 5,
      nodes: [
        ...fixtureGraph.nodes,
        {
          id: "n.from-resync",
          text: "arrived via resync",
          props: {},
          children: [],
          createdAt: "2026-08-08T00:00:00.000Z",
          updatedAt: "2026-08-08T00:00:00.000Z",
        },
      ],
    };
    const fetchStub = stubFetch(async () => {
      return new Response(JSON.stringify(serverSnapshot), {
        headers: { "content-type": "application/json" },
      });
    });

    const socket = new FakeWsSocket();
    const client = createLiveClient({
      url: "ws://test/ws",
      makeSocket: () => socket,
    });
    client.connect();
    socket.accept();
    await deliver(socket, { op: "hello", rev: 1 });
    expect(fetchStub.calls).toEqual([]); // revs agree — nothing to ask

    // rev jumps 1 → 5, and the server's log no longer covers rev 2.
    await deliver(socket, { op: "tx", rev: 5, upserts: [], deletes: [] });
    expect(fetchStub.calls).toEqual([]);
    await deliver(socket, { op: "snapshot-required", head: 5 });
    expect(fetchStub.calls).toEqual(["/api/graph"]);
    await until(() => useGraphStore.getState().rev === 5);
    expect(outlineNodes().has("n.from-resync")).toBe(true);
    client.disconnect();
  });

  it("refetches when a restarted server cannot serve the client's rev", async () => {
    useGraphStore.getState().hydrateFromWire(fixtureGraph.nodes, 3, "api");

    const fetchStub = stubFetch(
      async () =>
        new Response(JSON.stringify(fixtureGraph), {
          headers: { "content-type": "application/json" },
        }),
    );

    const socket = new FakeWsSocket();
    const client = createLiveClient({
      url: "ws://test/ws",
      makeSocket: () => socket,
    });
    client.connect();
    socket.accept();
    // A restart resets the per-server rev counter: the client's rev 3 is
    // ahead of head, so the log cannot express the difference as frames.
    await deliver(socket, { op: "hello", rev: 0 });
    expect(fetchStub.calls).toEqual([]);
    await deliver(socket, { op: "snapshot-required", head: 0 });
    expect(fetchStub.calls).toEqual(["/api/graph"]);
    await until(() => useGraphStore.getState().rev === fixtureGraph.rev);
    client.disconnect();
  });

  it("hands a burst that arrives within one frame to the replica as one store update", async () => {
    useGraphStore.getState().hydrateFromWire(fixtureGraph.nodes, 1, "api");
    stubFetch(async () => new Response("{}"));
    const socket = new FakeWsSocket();
    const client = createLiveClient({ url: "ws://test/ws", makeSocket: () => socket });
    client.connect();
    socket.accept();
    await deliver(socket, { op: "hello", rev: 1 });

    let updates = 0;
    let outlineUpdates = 0;
    const offGraph = useGraphStore.subscribe((s, prev) => {
      if (s.wireNodes !== prev.wireNodes) updates += 1;
    });
    // The outline follows each graph move once: the burst is one move to it too.
    const offOutline = useOutlineStore.subscribe(() => {
      outlineUpdates += 1;
    });
    socket.deliver({ op: "tx", rev: 2, upserts: [burstNode(2)], deletes: [] });
    socket.deliver({ op: "tx", rev: 3, upserts: [burstNode(3)], deletes: [] });
    socket.deliver({ op: "tx", rev: 4, upserts: [burstNode(4)], deletes: [] });
    expect(updates).toBe(0);
    expect(outlineUpdates).toBe(0);
    await nextFrame();
    expect(updates).toBe(1);
    expect(outlineUpdates).toBe(1);
    expect(useGraphStore.getState().rev).toBe(4);
    expect(outlineNodes().has("n.burst-4")).toBe(true);
    offGraph();
    offOutline();
    client.disconnect();
  });
});

describe("live wiring: a page that is given no frames", () => {
  const { requestAnimationFrame: frames, cancelAnimationFrame: unframe } = globalThis;
  let given: Map<number, FrameRequestCallback>;
  beforeEach(() => {
    vi.useFakeTimers();
    resetStore();
    given = new Map();
    let last = 0;
    globalThis.requestAnimationFrame = (run) => {
      last += 1;
      given.set(last, run);
      return last;
    };
    globalThis.cancelAnimationFrame = (id) => void given.delete(id);
    useGraphStore.getState().hydrateFromWire(fixtureGraph.nodes, 1, "api");
  });
  afterEach(() => {
    globalThis.requestAnimationFrame = frames;
    globalThis.cancelAnimationFrame = unframe;
    vi.useRealTimers();
  });

  it("takes a burst after 100 ms, once: a frame that hides its page never runs one", () => {
    const socket = new FakeWsSocket();
    const client = createLiveClient({ url: "ws://test/ws", makeSocket: () => socket });
    client.connect();
    socket.accept();
    socket.deliver({ op: "tx", rev: 2, upserts: [burstNode(2)], deletes: [] });
    vi.advanceTimersByTime(99);
    expect(outlineNodes().has("n.burst-2")).toBe(false);
    vi.advanceTimersByTime(1);
    expect(outlineNodes().has("n.burst-2")).toBe(true);
    expect(given.size).toBe(0);
    client.disconnect();
  });

  it("takes a burst with the frame when one comes, and nothing is left waiting", () => {
    const socket = new FakeWsSocket();
    const client = createLiveClient({ url: "ws://test/ws", makeSocket: () => socket });
    client.connect();
    socket.accept();
    socket.deliver({ op: "tx", rev: 2, upserts: [burstNode(2)], deletes: [] });
    for (const run of given.values()) run(0);
    expect(outlineNodes().has("n.burst-2")).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    client.disconnect();
  });
});

it("a server catalog notification refreshes the page manifest without a graph write", async () => {
  const before = globalThis.fetch;
  const row = extensionRow(
    { name: "live-update", label: "Live update" },
    { source: "fixture", origin: { kind: "own" } },
    false,
  );
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        status: "succeeded",
        id: "kb.manifest",
        rev: 0,
        output: { actions: [], views: [], extensions: [row] },
      }),
    );
  const socket = new FakeWsSocket();
  const client = createLiveClient({ url: "ws://test/ws", makeSocket: () => socket });
  try {
    client.connect();
    socket.accept();
    socket.deliver({ op: "manifest-changed" });
    await until(
      () => servedManifest()?.extensions.some((extension) => extension.name === row.name) === true,
    );
    expect(servedManifest()?.extensions).toEqual([row]);
  } finally {
    client.disconnect();
    globalThis.fetch = before;
  }
});
