import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { seenOf } from "@kb/model";
import { setPostAction, type ActionRequest, type ActionResponse } from "@/api/action";
import { tabSession } from "@/api/tab-session";
import { fixtureGraph } from "@/api/fixture-graph";
import { resetPushLaneForTests, waitForBrowserPushes } from "@/session/runtime";
import { useGraphStore } from "@/stores/graph.store";
import { mutations } from "./mutations";

/** The id of the one node `act` adds to the graph. */
async function added(act: () => Promise<unknown>): Promise<string> {
  const before = new Set(useGraphStore.getState().wireNodes.map((node) => node.id));
  await act();
  const fresh = useGraphStore.getState().wireNodes.filter((node) => !before.has(node.id));
  expect(fresh).toHaveLength(1);
  return fresh[0]?.id ?? "";
}

/** A node's text as the fixture graph holds it: what the server holds before any write. */
const textOf = (id: string) => fixtureGraph.nodes.find((node) => node.id === id)?.text;

/** What a write saw that replaced the text the fixture graph holds of `id`. */
const sawTexts = (id: string) => {
  const before = fixtureGraph.nodes.find((node) => node.id === id);
  const after = before && { ...before, text: "another" };
  return seenOf([{ before, after }]);
};

const succeeded = (invocation: ActionRequest): ActionResponse => ({
  status: "succeeded",
  id: invocation.id,
  output: {},
  rev: 2,
});

describe("debounced text invocation", () => {
  const post = vi.fn(async (invocation: ActionRequest) => succeeded(invocation));

  beforeEach(() => {
    vi.useFakeTimers();
    post.mockClear();
    setPostAction(post);
    resetPushLaneForTests();
    useGraphStore.getState().hydrateFromWire(structuredClone(fixtureGraph.nodes), 1, "api");
  });
  afterEach(() => {
    resetPushLaneForTests();
    setPostAction(null);
    vi.useRealTimers();
  });

  it("updates the index before pushing only the coalesced text", async () => {
    await mutations.updateNodeContent("n.root-a", "one");
    await mutations.updateNodeContent("n.root-a", "two");
    expect(useGraphStore.getState().index?.getNode("n.root-a")?.text).toBe("two");
    expect(post).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(280);
    await waitForBrowserPushes();
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith({
      id: "node.update",
      input: { id: "n.root-a", text: "two" },
      session: tabSession(),
      callId: expect.any(String),
      seen: sawTexts("n.root-a"),
    });
  });

  // GAP 01M7XMMFAMVHBRBHC9X8P68FJ9, closed: the typing a conversion sends
  // ahead of itself must not overwrite what another writer put there.
  it("sends the typing a later write flushes on the text its run began from", async () => {
    await mutations.updateNodeContent("n.root-a", "draft");
    await mutations.updateNodeContent("n.root-a", "draft::");
    await mutations.setNodeText("n.root-b", "next write", textOf("n.root-b"));
    await waitForBrowserPushes();
    expect(post.mock.calls.map(([{ input, seen }]) => ({ input, seen }))).toEqual([
      { input: { id: "n.root-a", text: "draft::" }, seen: sawTexts("n.root-a") },
      {
        input: { id: "n.root-b", text: "next write", expectedText: textOf("n.root-b") },
        seen: sawTexts("n.root-b"),
      },
    ]);
  });
});

/**
 * The server is handed this tab's writes in the order the tab committed them,
 * whichever writes they are. A write the server sees out of that order is
 * judged against a graph the person never saw: typed text pushed after the
 * undo that deleted its node is refused as `node not found: <id>`.
 */
describe("the push lane keeps local commit order", () => {
  const pushed: string[] = [];
  /** Each text push as the server got it: the node, then the text. */
  const texts: string[] = [];
  const refused: string[] = [];
  /** A server that, like the real one, refuses a write to a node it does not hold. */
  const held = new Set<string>(fixtureGraph.nodes.map((node) => node.id));
  /** One node write as the server takes it: the reason it refuses it, or null. */
  const take = (id: string, input: { id: string; text?: string }): string | null => {
    if (id === "node.update" && input.text !== undefined) texts.push(`${input.id} ${input.text}`);
    if (id === "node.add") held.add(input.id);
    else if (!held.has(input.id)) {
      refused.push(`${id} ${input.id}`);
      return `node not found: ${input.id}`;
    } else if (id === "node.delete") held.delete(input.id);
    return null;
  };
  type Call = { action: string; input: { id: string; text?: string } };
  const post = vi.fn(async (invocation: ActionRequest): Promise<ActionResponse> => {
    // A batch is its calls, taken in order (DESIGN.md → Batches of writes).
    const calls: Call[] =
      invocation.id === "node.batch"
        ? (invocation.input as { calls: Call[] }).calls
        : [{ action: invocation.id, input: invocation.input as Call["input"] }];
    const said = calls.map(({ action, input }) => `${action} ${input.id}`);
    pushed.push(invocation.id === "node.batch" ? `node.batch [${said.join(", ")}]` : said.join(""));
    const reason = calls.map(({ action, input }) => take(action, input)).find((r) => r !== null);
    if (reason !== undefined) {
      return { status: "failed", id: invocation.id, code: "not_found", message: reason };
    }
    return succeeded(invocation);
  });

  beforeEach(() => {
    vi.useFakeTimers();
    pushed.length = 0;
    texts.length = 0;
    refused.length = 0;
    post.mockClear();
    setPostAction(post);
    resetPushLaneForTests();
    useGraphStore.getState().hydrateFromWire(structuredClone(fixtureGraph.nodes), 1, "api");
  });
  afterEach(() => {
    resetPushLaneForTests();
    setPostAction(null);
    vi.useRealTimers();
  });

  it("pushes text typed into a new row before the undo that removes the row", async () => {
    const row = await added(() => mutations.splitNode("n.root-b", "end"));
    await mutations.updateNodeContent(row, "hello");
    // Its words, then the row.
    await mutations.undo();
    await mutations.undo();

    await vi.advanceTimersByTimeAsync(280);
    await waitForBrowserPushes();
    expect(pushed).toEqual([
      `node.add ${row}`,
      `node.update ${row}`,
      `node.update ${row}`,
      `node.delete ${row}`,
    ]);
    expect(refused).toEqual([]);
  });

  it("joins typed text only to the push right before it, never past a write that followed it", async () => {
    await mutations.updateNodeContent("n.root-a", "a1");
    await mutations.updateNodeContent("n.root-b", "b1");
    await mutations.updateNodeContent("n.root-a", "a2");
    await mutations.updateNodeContent("n.root-a", "a3");
    await mutations.deleteNode("n.root-b");

    await vi.advanceTimersByTimeAsync(280);
    await waitForBrowserPushes();
    expect(texts).toEqual(["n.root-a a1", "n.root-b b1", "n.root-a a3"]);
    expect(pushed.at(-1)).toBe("node.delete n.root-b");
    expect(refused).toEqual([]);
  });

  it("splits at once, without waiting for the server to answer the text before it", async () => {
    const answer = Promise.withResolvers<ActionResponse>();
    post.mockImplementationOnce((invocation) => {
      pushed.push(`${invocation.id} ${(invocation.input as { id: string }).id}`);
      return answer.promise;
    });
    await mutations.updateNodeContent("n.root-b", "abc");
    // The row the next keystroke goes to exists while the text push is still out.
    const row = await added(() => mutations.splitNode("n.root-b", 2));
    expect(useGraphStore.getState().index?.getNode("n.root-b")?.text).toBe("ab");

    answer.resolve(succeeded({ id: "node.update", input: {} }));
    await waitForBrowserPushes();
    expect(pushed).toEqual([
      "node.update n.root-b",
      `node.batch [node.update n.root-b, node.add ${row}]`,
    ]);
  });
});
