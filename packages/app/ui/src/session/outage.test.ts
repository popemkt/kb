// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setPostAction, type ActionRequest, type ActionResponse } from "@/api/action";
import { fixtureGraph } from "@/api/fixture-graph";
import { mutations } from "@/actions/mutations";
import {
  browserReplica,
  invokeSettled,
  pushes,
  resetPushLaneForTests,
  resumePushes,
} from "@/session/runtime";
import { connectionOf, guardWaitingWrites } from "@/stores/connection";
import { useGraphStore } from "@/stores/graph.store";
import { idleNow } from "@/stores/reload";
import { useUiStore } from "@/stores/ui.store";

const ROW = "n.root-a";
const OTHER = "n.root-b";
const held = fixtureGraph.nodes.find((node) => node.id === ROW)?.text ?? "";
const text = () => useGraphStore.getState().index?.getNode(ROW)?.text;
const toasts = () => useUiStore.getState().toasts;
const words = () => connectionOf(useUiStore.getState().wsStatus, pushes.state()).words;
/** Whether a tab closing now would be asked about. */
const tab = new EventTarget() as Window;
const asks = () => !tab.dispatchEvent(new Event("beforeunload", { cancelable: true }));

const answer = (receipt: ActionResponse) => new Response(JSON.stringify(receipt));

/** A kb behind `fetch`: up, away, behind a gateway, or cutting its answers short. */
function kb() {
  const server = {
    mode: "up" as "up" | "away" | "gateway" | "cut",
    committed: new Map<string, ActionRequest>(),
    refuse: false,
  };
  vi.stubGlobal("fetch", async (_url: string, init: { readonly body: string }) => {
    if (server.mode === "away") throw new TypeError("Failed to fetch");
    if (server.mode === "gateway") return new Response("Bad gateway", { status: 502 });
    const call = JSON.parse(init.body) as ActionRequest;
    if (server.refuse) {
      const message = "The text changed.";
      return answer({ status: "failed", id: call.id, code: "conflict", message });
    }
    const again = server.committed.has(call.callId ?? "");
    server.committed.set(call.callId ?? "", call);
    if (server.mode === "cut") return new Response('{"status":"succ');
    const output = again ? null : { fresh: true };
    return answer({ status: "succeeded", id: call.id, output, rev: 2 });
  });
  return server;
}

const settle = () => vi.advanceTimersByTimeAsync(1);

describe("a tab whose server goes away", () => {
  let unguard: () => void;
  beforeEach(() => {
    vi.useFakeTimers();
    setPostAction(null);
    resetPushLaneForTests();
    useUiStore.setState({ wsStatus: "open", toasts: [] });
    useGraphStore.getState().hydrateFromWire(structuredClone(fixtureGraph.nodes), 1, "api");
    unguard = guardWaitingWrites(tab);
  });
  afterEach(() => {
    unguard();
    resetPushLaneForTests();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    useUiStore.setState({ wsStatus: "idle", toasts: [] });
  });

  it.each(["away", "gateway"] as const)(
    "keeps what is typed while it is %s, says so, and saves it on return",
    async (mode) => {
      const server = kb();
      server.mode = mode;
      await mutations.updateNodeContent(ROW, "typed on");
      await vi.advanceTimersByTimeAsync(300);
      expect(text()).toBe("typed on");
      expect(words()).toBe("offline · 1 edit waiting");
      await mutations.updateNodeContent(ROW, "typed on and on");
      expect(words()).toBe("offline · 2 edits waiting");
      expect(asks()).toBe(true);
      expect(toasts()).toEqual([]);

      server.mode = "up";
      resumePushes();
      expect(words()).toBe("saving…");
      await vi.advanceTimersByTimeAsync(300);
      expect(words()).toBe("live");
      expect(asks()).toBe(false);
      expect([...server.committed.values()].map(({ input }) => input)).toEqual([
        { id: ROW, text: "typed on", expectedText: held },
        { id: ROW, text: "typed on and on", expectedText: "typed on" },
      ]);
      expect(text()).toBe("typed on and on");
      expect(toasts()).toEqual([]);
    },
  );

  it("settles a write whose answer was cut by the answer to its repeat, with the tab's own output", async () => {
    const server = kb();
    server.mode = "cut";
    const { receipt, settled } = await invokeSettled({
      id: "node.update",
      input: { id: ROW, text: "cut" },
    });
    await settle();
    expect(browserReplica()?.state.holds).toBe(1);
    server.mode = "up";
    resumePushes();
    await settle();
    expect(server.committed.size).toBe(1);
    expect(receipt).toMatchObject({ output: { node: { text: "cut" } } });
    expect(await settled).toEqual({ ...receipt, rev: 2 });
  });

  it("holds each refused row's text until it is copied, once the rows show the server's again", async () => {
    const server = kb();
    server.mode = "away";
    await mutations.updateNodeContent(ROW, "nobody else has this");
    await mutations.updateNodeContent(OTHER, "nor this");
    await vi.advanceTimersByTimeAsync(300);
    server.mode = "up";
    server.refuse = true;
    resumePushes();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(text()).toBe(held);
    expect(toasts().map((toast) => [toast.text, toast.action?.label])).toEqual([
      ["Not saved: “nobody else has this”. The text changed.", "Copy text"],
      ["Not saved: “nor this”. The text changed.", "Copy text"],
    ]);
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    // Only this tab still has them, so it neither goes by itself nor closes without asking.
    expect([idleNow(Number.POSITIVE_INFINITY), asks()]).toEqual([false, true]);
    for (const { id, action } of toasts()) {
      useUiStore.getState().dismissToast(id);
      action?.run();
    }
    await settle();
    expect(writeText.mock.calls).toEqual([["nobody else has this"], ["nor this"]]);
    expect([idleNow(Number.POSITIVE_INFINITY), asks()]).toEqual([true, false]);
  });

  it("shows a refused text whole where the browser allows no copy", async () => {
    const server = kb();
    server.refuse = true;
    const long = "a line longer than what a toast says of it to tell it from another";
    await mutations.updateNodeContent(ROW, long);
    await vi.advanceTimersByTimeAsync(300);
    expect(toasts()[0]?.text).toBe(`Not saved: “${long.slice(0, 40)}…”. The text changed.`);
    vi.stubGlobal("navigator", {});
    toasts()[0]?.action?.run();
    await settle();
    expect(toasts().at(-1)?.text).toBe(`Not saved: ${long}`);
  });

  it("answers what only the server can run at once, as a failure that says why", async () => {
    kb().mode = "away";
    const { receipt } = await invokeSettled({ id: "extension.list", input: {} });
    expect(receipt).toMatchObject({
      status: "failed",
      message: "kb is not reachable. Try again when it is back.",
    });
    expect(asks()).toBe(false);
  });

  it.each([
    ["came too late", () => new Response("Request exceeded the deadline", { status: 504 })],
    ["was cut on its way", () => new Response('{"status":"succ', { status: 200 })],
  ])(
    "does not say to try again what may have been done: an answer that %s",
    async (_, answered) => {
      vi.stubGlobal("fetch", async () => answered());
      const { receipt } = await invokeSettled({ id: "extension.list", input: {} });
      expect(receipt).toMatchObject({
        status: "failed",
        message:
          "kb did not finish answering, so this may have been done. Look before you do it again.",
      });
    },
  );

  it("says what the socket says while no write waits", () => {
    const idle = pushes.state();
    expect(connectionOf("open", idle)).toEqual({ tone: "live", words: "live" });
    expect(connectionOf("connecting", idle)).toEqual({ tone: "busy", words: "connecting" });
    expect(connectionOf("closed", idle)).toEqual({ tone: "away", words: "offline" });
  });
});
