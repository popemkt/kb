import { afterEach, describe, expect, it, vi } from "vitest";
import { setPostAction, type ActionResponse } from "@/api/action";
import { tabSession } from "@/api/tab-session";
import { fixtureGraph } from "@/api/fixture-graph";
import { BUNDLED_CARRIERS } from "@kb/bundled";
import { inThreadPort } from "@kb/query"; // GAP [[01M1RXNP3EMV1ES85BVE9CXMYE]]
import { provideEngine } from "@/session/engine";
import { outlineUiPlugin } from "@/test-support/outline-plugin";
import { syncPagePlugins } from "@/test-support/page-plugins";
import { Effect } from "effect";
import { declarationPlugin, failed, type ActionRequest, type ScreensPort } from "@kb/contracts";
import { coreExtension } from "@kb/operations";
import { syncUiPlugins } from "@kb/ui-sdk";
import {
  browserReplica,
  invoke,
  invokeLocal,
  invokeSettled,
  resetPushLaneForTests,
  setBrowserLink,
  setLocalScreens,
  waitForBrowserPushes,
} from "@/session/runtime";
import { loadManifest } from "@/lib/manifest";
import { useGraphStore } from "@/stores/graph.store";
import { useUiStore } from "@/stores/ui.store";
import { mutations } from "@/actions/mutations";

/** What the toasts say, and the words each holds. */
const said = () =>
  useUiStore.getState().toasts.map(({ text, action }) => [text, action?.holds?.text]);

/** The page's index as the graph store holds it now. */
const index = () => useGraphStore.getState().index;

/** The server's manifest, listing `actions` by what each does. */
const lists = (actions: Readonly<Record<string, "read" | "write">>) =>
  loadManifest(
    Promise.resolve({
      manifest: {
        actions: Object.entries(actions).map(([id, kind]) => ({
          id,
          title: id,
          description: "",
          mode: { kind },
          decision: "allow" as const,
        })),
        views: [],
        extensions: [],
      },
    }),
  );

describe("browser action runtime", () => {
  afterEach(() => {
    setPostAction(null);
    setBrowserLink(null);
    setLocalScreens(null);
    syncUiPlugins([]);
  });

  it("fills a local write from this tab's own screen, and pushes what it filled as given", async () => {
    useGraphStore.getState().hydrateFromWire(structuredClone(fixtureGraph.nodes), 1, "api");
    syncUiPlugins([declarationPlugin(coreExtension)]);
    const none = Effect.die(new Error("no screen command here"));
    const ownTab: ScreensPort = {
      screen: () =>
        Effect.succeed({
          tabs: [
            {
              tab: tabSession(),
              person: { id: "local:a", name: "A", provider: "local" },
              route: "/",
              active: true,
              activePane: "main",
              panes: [{ id: "main", route: "/", view: null, focused: "n.root-a", selection: [] }],
            },
          ],
        }),
      navigate: () => none,
      select: () => none,
      capture: () => none,
    };
    setLocalScreens(ownTab);
    const post = vi.fn(async (invocation) => ({
      status: "succeeded" as const,
      id: invocation.id,
      output: {},
      rev: 2,
    }));
    setPostAction(post);

    const invoked = await invokeSettled({ id: "node.update", input: { text: "renamed here" } });
    const filled = { id: { from: "focused", value: "n.root-a" } };
    expect(invoked.receipt).toMatchObject({ status: "succeeded", context: filled });
    expect(useGraphStore.getState().index?.getNode("n.root-a")?.text).toBe("renamed here");
    // The server is given what the replica committed, so it fills nothing itself.
    await waitForBrowserPushes();
    expect(post).toHaveBeenCalledWith({
      id: "node.update",
      input: { text: "renamed here", id: "n.root-a" },
      session: tabSession(),
      callId: expect.any(String),
      seen: { texts: { "n.root-a": expect.any(String) }, values: {}, gone: {} },
    });
    expect(await invoked.settled).toMatchObject({ status: "succeeded", context: filled });
  });

  it("changes the local index before the network push starts", async () => {
    useGraphStore.getState().hydrateFromWire(structuredClone(fixtureGraph.nodes), 1, "api");
    const post = vi.fn(async (invocation) => ({
      status: "succeeded" as const,
      id: invocation.id,
      output: {},
      rev: 2,
    }));
    setPostAction(post);

    const invoked = invoke("node.update", { id: "n.root-a", text: "local first" });
    expect(post).not.toHaveBeenCalled();

    await invoked;
    expect(useGraphStore.getState().index?.getNode("n.root-a")?.text).toBe("local first");
    await waitForBrowserPushes();
    // The page states no actor, since the server says who calls; it states its tab session.
    expect(post).toHaveBeenCalledWith({
      id: "node.update",
      input: { id: "n.root-a", text: "local first" },
      session: tabSession(),
      callId: expect.any(String),
      seen: { texts: { "n.root-a": expect.any(String) }, values: {}, gone: {} },
    });
  });

  it("answers a local read from the replica and pushes nothing", async () => {
    useGraphStore.getState().hydrateFromWire(structuredClone(fixtureGraph.nodes), 1, "api");
    const post = vi.fn();
    setPostAction(post);

    const projected = useGraphStore.getState().wireNodes;
    const receipt = await invoke("node.get", { id: "n.root-a", depth: 0 });
    expect(receipt).toMatchObject({ status: "succeeded", output: { node: { id: "n.root-a" } } });
    // A read commits nothing, so the outline is not re-projected.
    expect(useGraphStore.getState().wireNodes).toBe(projected);
    await waitForBrowserPushes();
    expect(post).not.toHaveBeenCalled();
  });

  it("pushes the same outline ids the local commit minted for its rows", async () => {
    useGraphStore.getState().hydrateFromWire(structuredClone(fixtureGraph.nodes), 1, "api");
    const since = vi.fn();
    setBrowserLink({ since, fetchSnapshot: vi.fn(), retryAfter: vi.fn() });
    const post = vi.fn(async (invocation: ActionRequest) => ({
      status: "succeeded" as const,
      id: invocation.id,
      output: structuredClone(invocation.input),
      rev: 2,
    }));
    setPostAction(post);

    const input = { outline: "- First\n  - Nested\n- Last", parent: "n.root-a" };
    const { receipt, settled } = await invokeSettled({ id: "node.addTree", input });
    if (receipt.status !== "succeeded") throw new Error(receipt.message);
    const { ids } = receipt.output as { ids: string[] };
    expect(ids.map((id) => index()?.getNode(id)?.text)).toEqual(["First", "Nested", "Last"]);
    expect(index()?.getNode(ids[0] ?? "")?.children).toEqual([ids[1]]);
    expect(await settled).toMatchObject({ status: "succeeded", output: { ids } });
    expect(since).not.toHaveBeenCalled();
    expect(post).toHaveBeenCalledExactlyOnceWith({
      id: "node.addTree",
      input: { ...input, ids },
      session: tabSession(),
      callId: expect.any(String),
    });
  });

  it("answers a paste the server refused with none, and says so once, holding what was pasted", async () => {
    useGraphStore.getState().hydrateFromWire(structuredClone(fixtureGraph.nodes), 1, "api");
    setBrowserLink({ since: vi.fn(), fetchSnapshot: vi.fn(), retryAfter: vi.fn() });
    setPostAction(async (invocation) => failed(invocation.id, "conflict", "refused by the server"));
    useUiStore.setState({ toasts: [] });
    expect(await mutations.addTree("- Pasted row", "md", { parent: "n.root-a" })).toBeNull();
    const gone = { id: "n.root-a" };
    setPostAction(async ({ id }) => failed(id, "not_found", "node not found: n.root-a", gone));
    expect(await mutations.addTree("- Another", "md", { parent: "n.root-a" })).toBeNull();
    // The empty row a list is pasted in says nothing of its own.
    const empty = { id: "n.empty", text: "", parent: "n.root-a" };
    await (
      await invokeSettled({ id: "node.add", input: empty })
    ).settled;
    expect(said()).toEqual([
      ["Not saved: “- Pasted row”. refused by the server", "- Pasted row"],
      ["The row you were writing in was deleted.", "- Another"],
    ]);
  });

  it("pushes the ids a batch's local commit minted for adds that named none", async () => {
    useGraphStore.getState().hydrateFromWire(structuredClone(fixtureGraph.nodes), 1, "api");
    const since = vi.fn();
    setBrowserLink({ since, fetchSnapshot: vi.fn(), retryAfter: vi.fn() });
    const post = vi.fn(async (invocation: ActionRequest) => ({
      status: "succeeded" as const,
      id: invocation.id,
      output: { ids: (invocation.input as { ids: string[] }).ids },
      rev: 2,
    }));
    setPostAction(post);

    const input = {
      calls: [
        { action: "node.update", input: { id: "n.root-a", text: "Renamed" } },
        { action: "node.add", input: { text: "Batched row", parent: "n.root-a" } },
      ],
    };
    const { receipt, settled } = await invokeSettled({ id: "node.batch", input });
    if (receipt.status !== "succeeded") throw new Error(receipt.message);
    const { ids } = receipt.output as { ids: string[] };
    expect(index()?.getNode(ids[1] ?? "")?.text).toBe("Batched row");
    expect(await settled).toMatchObject({ status: "succeeded", output: { ids } });
    expect(since).not.toHaveBeenCalled();
    expect(post).toHaveBeenCalledExactlyOnceWith({
      id: "node.batch",
      input: { ...input, ids },
      session: tabSession(),
      callId: expect.any(String),
      seen: { texts: { "n.root-a": expect.any(String) }, values: {}, gone: {} },
    });
  });

  it("drops optimistic outline ids and catches up when the server minted different ones", async () => {
    useGraphStore.getState().hydrateFromWire(structuredClone(fixtureGraph.nodes), 1, "api");
    const response = Promise.withResolvers<ActionResponse>();
    setPostAction(() => response.promise);
    const since = vi.fn();
    setBrowserLink({ since, fetchSnapshot: vi.fn(), retryAfter: vi.fn() });

    const { receipt, settled } = await invokeSettled({
      id: "node.addTree",
      input: { outline: "- Pasted row", parent: null },
    });
    if (receipt.status !== "succeeded") throw new Error(receipt.message);
    const { lines } = receipt.output as { lines: Record<string, string> };
    const local = index()?.getNode(lines["1"] ?? "");
    if (local === undefined) throw new Error("the replica did not show the pasted row");

    const serverNode = { ...local, id: "n.legacy-paste" };
    const output = { ids: [serverNode.id], lines: { 1: serverNode.id } };
    response.resolve({ id: "node.addTree", status: "succeeded", rev: 2, output });

    expect(await settled).toMatchObject({ status: "succeeded", output });
    expect(index()?.getNode(local.id)).toBeUndefined();
    expect(since).toHaveBeenCalledExactlyOnceWith(1);
    browserReplica()?.receive({ op: "tx", rev: 2, upserts: [serverNode], deletes: [] });
    expect(index()?.getNode(serverNode.id)?.text).toBe("Pasted row");
    expect(index()?.getNode(local.id)).toBeUndefined();
  });

  it.each([
    { id: "field.define", input: { name: "Review date" }, text: "Review date" },
    { id: "tag.define", input: { name: "Review item" }, text: "Review item" },
    {
      id: "view.propose",
      input: { view: "outline.main", text: "Review outline" },
      text: "Review outline",
    },
  ])("$id pushes the id it minted on the page", async ({ id, input, text }) => {
    useGraphStore.getState().hydrateFromWire(structuredClone(fixtureGraph.nodes), 1, "api");
    syncPagePlugins([outlineUiPlugin]);
    const post = vi.fn(async (invocation: ActionRequest) => ({
      status: "succeeded" as const,
      id: invocation.id,
      output: invocation.input,
      rev: 2,
    }));
    setPostAction(post);

    const { receipt, settled } = await invokeSettled({ id, input });
    if (receipt.status !== "succeeded") throw new Error(receipt.message);
    const { id: minted } = receipt.output as { id: string };
    expect(index()?.getNode(minted)?.text).toBe(text);
    expect(await settled).toMatchObject({ status: "succeeded", output: { id: minted } });
    expect(post).toHaveBeenCalledExactlyOnceWith({
      id,
      input: { ...input, id: minted },
      session: tabSession(),
      callId: expect.any(String),
    });
  });

  it("refuses a local write its field cannot hold, before anything is pushed", async () => {
    useGraphStore.getState().hydrateFromWire(structuredClone(fixtureGraph.nodes), 1, "api");
    const post = vi.fn();
    setPostAction(post);

    // `sys.f.show` is a ref field; the local replica commits through
    // the same integrity check the server does.
    const receipt = await invoke("node.update", {
      id: "n.root-a",
      setProps: [{ field: "sys.f.show", value: { t: "str", v: "yes" } }],
    });
    expect(receipt).toMatchObject({ status: "failed", code: "invalid_input" });
    expect(useGraphStore.getState().index?.getNode("n.root-a")?.props["sys.f.show"]).toBe(
      undefined,
    );
    await waitForBrowserPushes();
    expect(post).not.toHaveBeenCalled();
  });

  it("keeps fifty local node updates incremental", async () => {
    // Each update reaches the engine as one transaction, never as a reload
    // of the graph; the engine's index takes a transaction incrementally
    // (`GraphIndex`, its own suite).
    const sent: string[] = [];
    provideEngine(() => {
      const port = inThreadPort(
        { carriers: BUNDLED_CARRIERS },
        () => performance.now(),
        queueMicrotask,
      );
      return {
        ...port,
        send: (message) => {
          sent.push(message.op);
          port.send(message);
        },
      };
    });
    useGraphStore.getState().hydrateFromWire(structuredClone(fixtureGraph.nodes), 1, "fixtures");

    await Array.from({ length: 50 }, (_, i) => i).reduce(
      (tail, i) =>
        tail.then(async () => {
          const receipt = await invokeLocal({
            id: "node.update",
            input: { id: "n.root-a", text: `local ${i}` },
          });
          expect(receipt.status).toBe("succeeded");
          return undefined;
        }),
      Promise.resolve(),
    );

    expect(sent.filter((op) => op !== "query")).toEqual(["load", ...Array(50).fill("tx")]);
    provideEngine(() =>
      inThreadPort({ carriers: BUNDLED_CARRIERS }, () => performance.now(), queueMicrotask),
    );
  });

  it("an equal confirming echo converges without duplicating the node", async () => {
    useGraphStore.getState().hydrateFromWire(structuredClone(fixtureGraph.nodes), 1, "fixtures");
    await invokeLocal({ id: "node.update", input: { id: "n.root-a", text: "confirmed" } });
    const local = useGraphStore.getState().index?.getNode("n.root-a");
    expect(local?.text).toBe("confirmed");

    useGraphStore.getState().applyTx(local ? [local] : [], [], { rev: 2 });
    const matches = useGraphStore
      .getState()
      .index?.storedNodes()
      .filter((node) => node.id === "n.root-a");
    expect(matches).toHaveLength(1);
    expect(matches?.[0]).toEqual(local);
  });

  it("requests reconciliation when the remote confirmation fails", async () => {
    useGraphStore.getState().hydrateFromWire(structuredClone(fixtureGraph.nodes), 7, "api");
    const since = vi.fn();
    setBrowserLink({ since, fetchSnapshot: vi.fn(), retryAfter: vi.fn() });
    setPostAction(async (invocation) => ({
      status: "failed",
      id: invocation.id,
      code: "internal",
      message: "rejected",
    }));

    const receipt = await invoke("node.update", { id: "n.root-a", text: "optimistic" });
    expect(receipt.status).toBe("succeeded");
    await waitForBrowserPushes();
    expect(since).toHaveBeenCalledExactlyOnceWith(7);
  });

  it("holds a snapshot's virtual nodes as virtual through frames and a reinstall, and refuses a local write to one", async () => {
    const probe = {
      id: "sys.query.probe",
      text: "probe",
      props: {},
      children: [],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const nodes = [...structuredClone(fixtureGraph.nodes), probe];
    useGraphStore.getState().hydrateFromWire(nodes, 1, "api", [probe.id]);
    const post = vi.fn();
    setPostAction(post);

    // The page shows it, its index answers over it, and holds it as the server does.
    expect(useGraphStore.getState().wireNodes.some((n) => n.id === probe.id)).toBe(true);
    expect(index()?.isVirtual(probe.id)).toBe(true);
    expect(
      index()
        ?.storedNodes()
        .some((n) => n.id === probe.id),
    ).toBe(false);
    const refused = await invoke("node.update", { id: probe.id, text: "mine" });
    expect(refused).toMatchObject({ status: "failed", code: "forbidden" });
    expect(index()?.getNode(probe.id)?.text).toBe("probe");
    await waitForBrowserPushes();
    expect(post).not.toHaveBeenCalled();

    // A frame of the virtual set keeps it virtual; a stored write of the id takes it out.
    const replica = browserReplica();
    replica?.receive({
      op: "tx",
      rev: 2,
      upserts: [{ ...probe, text: "renamed in its file" }],
      deletes: [],
      virtual: true,
    });
    expect(index()?.getNode(probe.id)?.text).toBe("renamed in its file");
    expect(index()?.isVirtual(probe.id)).toBe(true);
    replica?.receive({ op: "tx", rev: 3, upserts: [{ ...probe, text: "stored" }], deletes: [] });
    expect(index()?.isVirtual(probe.id)).toBe(false);
    expect(
      index()
        ?.storedNodes()
        .some((n) => n.id === probe.id),
    ).toBe(true);

    // A snapshot installed after a reconnect says again which nodes are virtual.
    replica?.receive({ op: "snapshot-required", head: 9 });
    replica?.receive({ op: "snapshot", snapshot: { rev: 9, nodes, virtual: [probe.id] } });
    expect(index()?.isVirtual(probe.id)).toBe(true);
    expect(index()?.getNode(probe.id)?.text).toBe("probe");
    expect(useGraphStore.getState().wireNodes.some((n) => n.id === probe.id)).toBe(true);
  });
  it("resyncs a divergent local graph and reports the refusal before allowing the next edit", async () => {
    const nodes = structuredClone(fixtureGraph.nodes);
    useGraphStore.getState().hydrateFromWire(nodes, 1, "api");
    const fetchSnapshot = vi.fn();
    setBrowserLink({ since: vi.fn(), fetchSnapshot, retryAfter: vi.fn() });
    const fetch = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetch);
    try {
      // Reproduce a damaged replica whose parent still names a locally removed child.
      const parent = nodes.find((node) => node.children.length > 0);
      const child = parent?.children[0];
      if (child === undefined) throw new Error("missing fixture child");
      useGraphStore.getState().applyTx([], [child]);
      const receipt = await invokeLocal({
        id: "node.update",
        input: { id: "n.root-a", text: "blocked" },
      });
      expect(receipt).toMatchObject({ status: "failed", code: "invalid_input" });
      expect(fetchSnapshot).toHaveBeenCalledOnce();
      expect(fetch).toHaveBeenCalledWith(
        "/api/client-failure",
        expect.objectContaining({ method: "POST" }),
      );
      browserReplica()?.receive({ op: "snapshot", snapshot: { rev: 1, nodes, virtual: [] } });
      expect(
        await invokeLocal({ id: "node.update", input: { id: "n.root-a", text: "recovered" } }),
      ).toMatchObject({ status: "succeeded" });
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("preserves schema refusals when rejected input cannot be serialized", async () => {
    useGraphStore.getState().hydrateFromWire(structuredClone(fixtureGraph.nodes), 1, "api");
    const fetch = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetch);
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    try {
      for (const text of [1n, cyclic]) {
        await expect(
          invokeLocal({ id: "node.update", input: { id: "n.root-a", text } }),
        ).resolves.toMatchObject({ status: "failed", code: "invalid_input" });
      }
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(["throw", "reject"])(
    "preserves the refusal and snapshot recovery when reporting fails: %s",
    async (mode) => {
      const nodes = structuredClone(fixtureGraph.nodes);
      useGraphStore.getState().hydrateFromWire(nodes, 1, "api");
      const fetchSnapshot = vi.fn();
      setBrowserLink({ since: vi.fn(), fetchSnapshot, retryAfter: vi.fn() });
      vi.stubGlobal(
        "fetch",
        vi.fn(() => {
          if (mode === "throw") throw new Error("report setup failed");
          return Promise.reject(new Error("report transport failed"));
        }),
      );
      try {
        const child = nodes.find((node) => node.children.length > 0)?.children[0];
        if (child === undefined) throw new Error("missing fixture child");
        useGraphStore.getState().applyTx([], [child]);
        await expect(
          invokeLocal({ id: "node.update", input: { id: "n.root-a", text: "blocked" } }),
        ).resolves.toMatchObject({ status: "failed", code: "invalid_input" });
        expect(fetchSnapshot).toHaveBeenCalledOnce();
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it.each([
    ["the server lists as a read holds no write behind it", { "x.slow": "read" }, 1],
    ["it lists as a write is a write's turn", { "x.slow": "write" }, 0],
    ["it does not list is taken for a write", {}, 0],
  ] as const)("a call only the server can answer that %s", async (_, actions, passed) => {
    resetPushLaneForTests();
    useGraphStore.getState().hydrateFromWire(structuredClone(fixtureGraph.nodes), 1, "api");
    await lists(actions);
    const slow = Promise.withResolvers<ActionResponse>();
    const written: ActionRequest[] = [];
    setPostAction((call) => {
      if (call.id === "x.slow") return slow.promise;
      written.push(call);
      return Promise.resolve({ status: "succeeded", id: call.id, output: {}, rev: 2 });
    });
    const asked = invoke("x.slow", {});
    const { settled } = await invokeSettled({
      id: "node.update",
      input: { id: "n.root-a", text: "behind it" },
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    expect(written).toHaveLength(passed);
    slow.resolve({ status: "succeeded", id: "x.slow", output: "late", rev: 2 });
    expect(await asked).toMatchObject({ output: "late" });
    expect(await settled).toMatchObject({ status: "succeeded" });
    expect(written).toHaveLength(1);
  });
});
