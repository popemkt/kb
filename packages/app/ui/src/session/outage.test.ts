// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WireNode } from "@kb/contracts";
import { seenOf } from "@kb/model";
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
import { browserHost, type DocumentWrite } from "@kb/ui-sdk";
import { syncPagePlugins } from "@/test-support/page-plugins";
import { otherKb } from "@/test-support/other-kb";
import { rankedFixture } from "@/test-support/ranked-fixture";

const ROW = "n.root-a";
const OTHER = "n.root-b";
/** A field rows hold a value in, standing for one that holds a document too. */
const STATUS = "field.status";
const held = fixtureGraph.nodes.find((node) => node.id === ROW)?.text ?? "";
const page = () => useGraphStore.getState().index;
const text = () => page()?.getNode(ROW)?.text;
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

const str = (v: string) => ({ t: "str", v }) as const;
const draws = (from: string, to: string, also?: DocumentWrite["also"]) =>
  mutations.writeDocument({
    nodeId: ROW,
    fieldId: STATUS,
    from: [str(from)],
    to: str(to),
    also,
    rebase,
  });
/** What an edit added at the end of a document, at the end of theirs. */
const rebase: DocumentWrite["rebase"] = ([from], to, [theirs]) =>
  str(`${String(theirs?.v)}${String(to.v).slice(String(from?.v).length)}`);

/** What a write saw that replaced the text `was` of the row `id`. */
const replaced = (id: string, was: string) => {
  const before = { id, text: was, props: {}, children: [], createdAt: "", updatedAt: "" };
  return seenOf([{ before, after: { ...before, text: `${was}, replaced` } }]);
};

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
        { id: ROW, text: "typed on" },
        { id: ROW, text: "typed on and on" },
      ]);
      // Each says the text it was typed over, so another writer's is never replaced.
      expect([...server.committed.values()].map(({ seen }) => seen)).toEqual([
        replaced(ROW, held),
        replaced(ROW, "typed on"),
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

describe("a tab that comes back to what another writer made meanwhile", () => {
  let server: ReturnType<typeof otherKb>;
  let away = false;
  /** The calls the server took, in order. */
  let taken: ActionRequest[] = [];
  /** What the other writer does once this page has read a node. */
  let raced: (() => Promise<void>) | null = null;
  const said = () => toasts().map((toast) => [toast.text, toast.action?.label]);
  /** The server is back: what waited is sent, and the page is told what it missed. */
  const back = async () => {
    away = false;
    resumePushes();
    await vi.advanceTimersByTimeAsync(300);
    server.tell();
    await vi.advanceTimersByTimeAsync(300);
  };

  beforeEach(async () => {
    vi.useFakeTimers();
    setPostAction(null);
    resetPushLaneForTests();
    syncPagePlugins([]);
    useUiStore.setState({ wsStatus: "open", toasts: [] });
    const nodes = rankedFixture();
    server = otherKb(nodes);
    vi.stubGlobal("fetch", async (_url: string, init: { readonly body: string }) => {
      if (away) throw new TypeError("Failed to fetch");
      const call = JSON.parse(init.body) as ActionRequest;
      const answered = await server.run(call);
      if (answered.status === "succeeded" && call.id !== "node.get") taken.push(call);
      if (call.id === "node.get") {
        const once = raced;
        raced = null;
        await once?.();
      }
      return answer(answered);
    });
    useGraphStore.getState().hydrateFromWire(nodes, 1, "api");
    await mutations.setNodeText(ROW, "buy milk and eggs");
    await mutations.addChildNode(OTHER, "", "n.empty");
    await mutations.addChildNode(ROW, "under it", "n.under");
    await vi.advanceTimersByTimeAsync(300);
    server.tell();
    taken = [];
    away = true;
  });
  afterEach(() => {
    resetPushLaneForTests();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    useUiStore.setState({ wsStatus: "idle", toasts: [] });
  });

  it("leaves the empty row it cleaned up, without a word, once another wrote in it or under it", async () => {
    browserHost().graph.drop("n.empty", []);
    await settle();
    expect(page()?.getNode("n.empty")).toBeUndefined();
    await server.write("node.update", { id: "n.empty", text: "theirs" });
    await back();
    expect([server.text("n.empty"), page()?.getNode("n.empty")?.text]).toEqual([
      "theirs",
      "theirs",
    ]);
    expect(said()).toEqual([]);

    // Not empty any more, so it is not cleaned up at all.
    browserHost().graph.drop("n.empty", []);
    await back();
    expect(server.text("n.empty")).toBe("theirs");
  });

  it.each(["leave", "redo"])(
    "a stale %s keeps the other writer’s words and the rest of the step",
    async (what) => {
      browserHost().graph.drop("n.empty", []);
      await settle();
      if (what === "redo") {
        await back();
        expect(server.text("n.empty")).toBeUndefined();
        expect(await mutations.undo()).toBe(true);
        await back();
        expect(server.text("n.empty")).toBe("");
        away = true;
        expect(await mutations.redo()).toBe(true);
      }
      expect(page()?.getNode("n.empty")).toBeUndefined();
      await server.write("node.update", { id: "n.empty", text: "PEER" });
      await back();
      expect([server.text("n.empty"), server.text("n.under")]).toEqual(["PEER", "under it"]);
      expect(page()?.getNode("n.empty")?.text).toBe("PEER");
      expect(await mutations.undo()).toBe(true);
      await back();
      expect([server.text("n.empty"), server.text("n.under")]).toEqual(["PEER", undefined]);
      expect(said()).toEqual([]);
    },
  );

  it("takes the empty row it cleaned up when nobody wrote in it", async () => {
    browserHost().graph.drop("n.empty", []);
    await server.write("node.update", { id: OTHER, text: "renamed" });
    await back();
    expect(server.text("n.empty")).toBeUndefined();
    expect([page()?.getNode("n.empty"), said()]).toEqual([undefined, []]);
  });

  it.each([
    ["a split", () => mutations.splitNode(ROW, 8), "buy milk\n and eggs"],
    ["a pick", () => mutations.setNodeText(ROW, "buy milk and #eggs"), "buy milk and #eggs"],
    ["a merge", () => mutations.mergeNextIntoThis(ROW, "n.under"), null],
  ])("%s does not replace another's words, and holds its own", async (_, write, own) => {
    await write();
    await settle();
    expect(text()).not.toBe("buy milk and eggs");
    await server.write("node.update", { id: ROW, text: "buy milk and eggs and bread" });
    await back();
    expect([server.text(ROW), text()]).toEqual(Array(2).fill("buy milk and eggs and bread"));
    expect(server.children(ROW)).toEqual(page()?.getNode(ROW)?.children);
    expect(server.children(ROW)).toContain("n.under");
    const why = "The node’s text changed. Read the new text before editing it.";
    expect(said()).toEqual([
      own === null
        ? [`Not saved: ${why}`, undefined]
        : [`Not saved: “${own}”. ${why}`, "Copy text"],
    ]);
    // Refused, it is no step of the page's history.
    expect(useGraphStore.getState().undoStack).toHaveLength(3);
  });

  it("a field's value does not replace another's, and is held", async () => {
    const [mine, theirs] = [str("mine"), str("theirs")];
    await mutations.replaceField(ROW, STATUS, [str("draft")]);
    await back();
    away = true;
    await mutations.replaceField(ROW, STATUS, [mine]);
    expect(page()?.getNode(ROW)?.props[STATUS]).toEqual([mine]);
    // One nobody else gave a value takes it, whatever became of its row's text.
    await mutations.replaceField(OTHER, STATUS, [mine]);
    await server.write("node.update", { id: OTHER, text: "renamed" });
    const setProps = [{ field: STATUS, value: theirs }];
    await server.write("node.update", { id: ROW, unsetProps: [{ field: STATUS }], setProps });
    await back();
    expect(server.values(ROW, STATUS)).toEqual([theirs]);
    expect(page()?.getNode(ROW)?.props[STATUS]).toEqual([theirs]);
    expect([server.values(OTHER, STATUS), server.text(OTHER)]).toEqual([[mine], "renamed"]);
    const why = "The value of “status” was changed after you last saw it, so it stays.";
    expect(said()).toEqual([[`Not saved: ${why}`, "Copy value"]]);
    expect(toasts().map(({ action }) => action?.holds?.text)).toEqual(["mine"]);
  });

  it("a value is added beside the ones another added, and taken away from among them", async () => {
    const setProps = [{ field: "sys.f.type", value: { t: "ref", v: STATUS } }];
    await mutations.removeTag(OTHER, "tag.todo");
    await mutations.addTag(ROW, "sys.tag");
    for (const id of [ROW, OTHER]) await server.write("node.update", { id, setProps });
    await back();
    const tags = (id: string) => server.values(id, "sys.f.type")?.map(({ v }) => v);
    expect(tags(ROW)).toEqual(["tag.todo", STATUS, "sys.tag"]);
    expect(tags(OTHER)).toEqual([STATUS]);
    expect(said()).toEqual([]);
  });

  describe("a document its editor writes whole", () => {
    /** Another writer's, or its first. */
    const draw = (to: string) =>
      server.write("node.update", {
        id: ROW,
        unsetProps: [{ field: STATUS }],
        setProps: [{ field: STATUS, value: str(to) }],
      });
    /** The document as the server and the page hold it, which is the same. */
    const drawn = () => {
      expect(page()?.getNode(ROW)?.props[STATUS]).toEqual(server.values(ROW, STATUS));
      return server.values(ROW, STATUS)?.map(({ v }) => v);
    };
    beforeEach(async () => {
      await draw("doing");
      server.tell();
    });

    it("is kept as typing is, and the last of each run is saved", async () => {
      expect(await draws("doing", "doing+one")).toBe(true);
      expect(await draws("doing+one", "doing+one+two")).toBe(true);
      await vi.advanceTimersByTimeAsync(300);
      expect(words()).toBe("offline · 1 edit waiting");
      expect(asks()).toBe(false);
      await draws("doing+one+two", "doing+one+two+three");
      await back();
      expect(words()).toBe("live");
      expect(taken.map(({ input }) => input)).toEqual(
        ["doing+one+two", "doing+one+two+three"].map((v) => ({
          id: ROW,
          unsetProps: [{ field: STATUS }],
          setProps: [{ field: STATUS, value: str(v) }],
        })),
      );
      expect(drawn()).toEqual(["doing+one+two+three"]);
      // The page's undo has none of it: a document's editor keeps its own.
      expect(useGraphStore.getState().undoStack).toHaveLength(3);
    });

    it("is made again on another writer's, in its place, and nothing is said of it", async () => {
      await draws("doing", "doing+one");
      await vi.advanceTimersByTimeAsync(300);
      await draws("doing+one", "doing+one+two", {
        nodeId: OTHER,
        set: [{ field: STATUS, value: str("beside") }],
      });
      await draw("theirs");
      // The other writer is at it again just after this page read it.
      raced = () => draw("theirs+again");
      await back();
      expect(drawn()).toEqual(["theirs+again+one+two"]);
      expect(server.values(OTHER, STATUS)).toEqual([str("todo"), str("beside")]);
      expect(taken.map(({ id }) => id)).toEqual(["node.update", "node.batch"]);
      expect(said()).toEqual([]);
    });

    it("is not written over one the page came to hold since it was edited", async () => {
      await back();
      await draw("theirs");
      server.tell();
      expect(await draws("doing", "doing+one")).toBe(false);
      expect(drawn()).toEqual(["theirs"]);
    });

    it("is held once the node is gone, the last of it alone, until it is copied", async () => {
      await draws("doing", "nobody else has this");
      await vi.advanceTimersByTimeAsync(300);
      await draws("nobody else has this", "nor this");
      await server.write("node.delete", { id: ROW });
      await back();
      expect(said()).toEqual([["The document you were editing was deleted.", "Copy document"]]);
      const writeText = vi.fn(async () => undefined);
      vi.stubGlobal("navigator", { clipboard: { writeText } });
      toasts()[0]?.action?.run();
      await settle();
      expect(writeText.mock.calls).toEqual([["nor this"]]);
    });
  });

  it("a write refused once it was taken back leaves the history as it found it, and says so once", async () => {
    const steps = useGraphStore.getState().undoStack;
    await mutations.setNodeText(ROW, "mine");
    expect(await mutations.undo()).toBe(true);
    await server.write("node.update", { id: ROW, text: "theirs" });
    await back();
    expect([server.text(ROW), text()]).toEqual(["theirs", "theirs"]);
    expect(said()).toHaveLength(1);
    expect(useGraphStore.getState()).toMatchObject({ undoStack: steps, redoStack: [] });
  });

  it("a text written as it was, as Escape in a name does, does not replace another's words", async () => {
    await mutations.updateNodeContent(ROW, "buy milk and eggs");
    await server.write("node.update", { id: ROW, text: "theirs" });
    await back();
    expect([server.text(ROW), text()]).toEqual(["theirs", "theirs"]);
  });

  it.each([
    ["changed", "“theirs” was changed", { id: "node.update", input: { id: ROW, text: "theirs" } }],
    [
      "added under it",
      "“theirs” was added",
      { id: "node.add", input: { id: "n.theirs", text: "theirs", parent: "n.under" } },
    ],
  ])(
    "a delete leaves the row, and says so, when something was %s",
    async (_, why, { id, input }) => {
      await mutations.deleteNode(ROW);
      await settle();
      expect(page()?.getNode(ROW)).toBeUndefined();
      await server.write(id, input);
      await back();
      expect(said()).toEqual([
        [`Not saved: ${why} after you last saw it, so it was not deleted.`, undefined],
      ]);
      expect([server.text(ROW), page()?.getNode(ROW)?.text]).toEqual(Array(2).fill(text()));
      expect(server.children(ROW)).toContain("n.under");
      expect(server.text("n.theirs")).toBe(id === "node.add" ? "theirs" : undefined);
    },
  );

  it.each([
    ["a delete", () => mutations.deleteNode(ROW)],
    ["a text", () => mutations.setNodeText(ROW, "mine")],
    ["a merge", () => mutations.mergeNextIntoThis(ROW, "n.under")],
  ])("%s, taken back and made again while away, leaves another's words", async (_, write) => {
    await write();
    expect(await mutations.undo()).toBe(true);
    expect(await mutations.redo()).toBe(true);
    await server.write("node.update", { id: ROW, text: "theirs" });
    await back();
    expect([server.text(ROW), text()]).toEqual(["theirs", "theirs"]);
    expect([server.text("n.under"), page()?.getNode("n.under")?.text]).toEqual(
      Array(2).fill("under it"),
    );
  });

  it("keeps the words typed in a row that is deleted by then", async () => {
    await mutations.updateNodeContent(ROW, "buy milk and eggs, and much more");
    await vi.advanceTimersByTimeAsync(300);
    await server.write("node.delete", { id: ROW });
    await back();
    expect(page()?.getNode(ROW)).toBeUndefined();
    expect(toasts().map((toast) => [toast.text, toast.action?.holds?.text])).toEqual([
      ["The row you were writing in was deleted.", "buy milk and eggs, and much more"],
    ]);
  });

  it("holds a refused number and a refused text, whoever refused it", async () => {
    const size = "n.size";
    const at = "2026-12-25T00:00:00.000Z";
    const nodeOf = (id: string, props: WireNode["props"]) =>
      ({ id, text: id, props, children: [], createdAt: at, updatedAt: at }) satisfies WireNode;
    const nodes = [
      ...rankedFixture(),
      nodeOf("sys.ft.number", {}),
      nodeOf("sys.cardinality.one", {}),
      nodeOf(size, {
        "sys.f.type": [{ t: "ref", v: "sys.field" }],
        "sys.f.fieldType": [{ t: "ref", v: "sys.ft.number" }],
        "sys.f.cardinality": [{ t: "ref", v: "sys.cardinality.one" }],
      }),
    ];
    server = otherKb(nodes);
    useGraphStore.getState().hydrateFromWire(nodes, 1, "api");
    // Another writer sets it first: the server refuses the page's.
    await mutations.updateProp(ROW, size, { t: "num", v: 4217 });
    const theirs = { field: size, value: { t: "num", v: 3 } };
    await server.write("node.update", { id: ROW, setProps: [theirs] });
    await back();
    // The page refuses what a field of nodes can't hold.
    await mutations.updateProp(OTHER, "sys.f.show", { t: "str", v: "a lot" });
    expect(toasts().map(({ action }) => [action?.label, action?.holds?.text])).toEqual([
      ["Copy value", "4217"],
      ["Copy value", "a lot"],
    ]);
  });

  it("a delete of what is as it was lands, is undone and made again, while others write elsewhere", async () => {
    await mutations.deleteNode(ROW);
    await server.write("node.update", { id: OTHER, text: "theirs" });
    await server.write("node.update", { id: ROW, position: 0 });
    await back();
    expect([server.text(ROW), server.text("n.under")]).toEqual([undefined, undefined]);
    expect(await mutations.undo()).toBe(true);
    await back();
    expect([server.text(ROW), server.text("n.under")]).toEqual(["buy milk and eggs", "under it"]);
    expect(await mutations.redo()).toBe(true);
    await back();
    expect([server.text(ROW), server.text(OTHER), said()]).toEqual([undefined, "theirs", []]);
  });
});
