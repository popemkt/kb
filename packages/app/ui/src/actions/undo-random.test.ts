/**
 * The history over any run of gestures (DESIGN-UI.md → Undo/redo is
 * action-level): undoing all of them gives the graph the run began with,
 * and redoing all of them the graph it ended with, texts included.
 */
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setToastSink, syncUiPlugins, WORKSPACE_ROOT_ID } from "@kb/ui-sdk";
import { mergeWithPrevious, outlineNodes, useOutlineStore } from "@kb/outline-ui";
import { mutations } from "@/actions/mutations";
import { useGraphStore } from "@/stores/graph.store";
import { outlineUiPlugin } from "@/test-support/outline-plugin";
import { resetOutlineStore } from "@/test-support/outline-store";
import { syncPagePlugins } from "@/test-support/page-plugins";
import { rankedFixture } from "@/test-support/ranked-fixture";

beforeAll(() => syncPagePlugins([outlineUiPlugin]));
afterAll(() => syncUiPlugins([]));

/**
 * The rows the gestures are made on: every row the outline shows, all open,
 * the tag the rows carry and the lens included. Deleted while rows carry it,
 * the tag leaves values that name no node, and the lens holds values in the
 * form an older kb wrote: no write of today makes either.
 */
const rows = () => useOutlineStore.getState().getVisibleInstances();

/** The graph as a person reads it: its nodes and their order, their ranks and the stamp of a node's last write left out. */
const graph = () => ({
  top: outlineNodes().get(WORKSPACE_ROOT_ID)?.children,
  nodes: useGraphStore
    .getState()
    .wireNodes.map(({ order: _order, updatedAt: _updatedAt, ...node }) => node)
    .toSorted((a, b) => (a.id < b.id ? -1 : 1)),
});

type Row = ReturnType<typeof rows>[number];

/** Each gesture, made on a row; `n` picks a place in its text. */
const GESTURES: Readonly<Record<string, (row: Row, n: number) => Promise<unknown>>> = {
  type: async ({ nodeId, instanceKey }, n) => {
    const text = outlineNodes().get(nodeId)?.text ?? "";
    useOutlineStore.getState().activateNode(nodeId, "end", instanceKey);
    await mutations.updateNodeContent(nodeId, `${text}${n}`);
    await mutations.updateNodeContent(nodeId, `${text}${n}!`);
  },
  split: ({ nodeId, instanceKey }, n) =>
    mutations.splitNode(nodeId, n % 2 === 0 ? "end" : 2, instanceKey),
  merge: ({ nodeId, instanceKey }) => mergeWithPrevious(nodeId, instanceKey),
  delete: ({ nodeId }) => mutations.deleteNode(nodeId),
  indent: ({ nodeId }) => mutations.indentNodes([nodeId]),
  outdent: ({ nodeId }) => mutations.outdentNodes([nodeId]),
  up: ({ nodeId }) => mutations.moveNodesUp([nodeId]),
  down: ({ nodeId }) => mutations.moveNodesDown([nodeId]),
  tag: ({ nodeId }) => mutations.addTag(nodeId, "tag.todo"),
  paste: ({ nodeId }, n) =>
    mutations.addTree(`- pasted ${n}\n  - under it #todo`, "md", { parent: nodeId, position: 0 }),
  pick: ({ nodeId }, n) =>
    mutations.together(async (writes) => {
      await writes.setNodeText(nodeId, `picked ${n}`);
      await writes.addTag(nodeId, "tag.todo");
      return true;
    }),
};

const settled = () => new Promise((resolve) => setTimeout(resolve));

const gesture = fc.record({
  kind: fc.constantFrom(...Object.keys(GESTURES)),
  row: fc.nat(40),
  n: fc.nat(9),
});

const siblings = () => outlineNodes().get("n.root-a")?.children;
async function openFixture(nodes = rankedFixture()) {
  resetOutlineStore();
  useGraphStore.getState().hydrateFromWire(nodes, 1, "fixtures");
  await useOutlineStore.getState().expandAllInScope();
}

async function roundTrip(began: ReturnType<typeof graph>, told: string[]) {
  useOutlineStore.getState().selectNode(null);
  // The rows left empty go, which is a write.
  await settled();
  const ended = graph();
  told.length = 0;
  while (await mutations.undo());
  await settled();
  expect(told.join("\n")).toBe("");
  expect(graph()).toEqual(began);
  while (await mutations.redo());
  await settled();
  expect(told.join("\n")).toBe("");
  expect(graph()).toEqual(ended);
}

const blankMoves = ["up", "down", "indent", "outdent"] as const;

async function splitAndIndent() {
  const [a, b, c] = ["n.child-a1", "n.child-a2", "n.root-c"] as const;
  await openFixture(
    rankedFixture().map((node) =>
      node.id === "n.root-a" ? { ...node, children: [a, b, c] } : node,
    ),
  );
  const told: string[] = [];
  setToastSink((message) => told.push(message));
  expect(siblings()).toEqual([a, b, c]);
  const began = graph();
  const blank = await mutations.splitNode(a, "end");
  if (blank === null) throw new Error("split did not make a row");
  await mutations.indentNodes([b, c]);
  return { a, b, c, blank, began, told };
}

async function moveBlank(run: readonly (typeof blankMoves)[number][], deleteNeighbour = false) {
  const { a, b, c, blank, began, told } = await splitAndIndent();
  await mutations.outdentNodes([b]);
  expect(siblings()).toEqual([a, blank, b]);
  expect(outlineNodes().get(blank)?.children).toEqual([c]);
  const row = rows().find(({ nodeId }) => nodeId === blank);
  if (!row) throw new Error("the blank is missing");
  for (const move of run) await GESTURES[move]?.(row, 0);
  if (deleteNeighbour && outlineNodes().get(blank)?.parentId !== a) await mutations.deleteNode(a);
  await mutations.deleteNode(c);
  await roundTrip(began, told);
}

const runs = [
  { name: "random gestures", options: { numRuns: 40 } },
  {
    name: "outdent under a blank",
    options: { numRuns: 1, seed: 648204912, path: "31:1:0:4:5:5:12:12:17:17" },
  },
  {
    name: "delete a pasted branch",
    options: {
      numRuns: 1,
      seed: -1207972597,
      path: "31:3:2:1:5:4:7:6:14:22:31:36:36:8:24:29:29:29:36",
    },
  },
];

describe("the history over any run of gestures", () => {
  it.each(["outdent", "delete"])(
    "undoing %s puts the child where its empty parent stood",
    async (last) => {
      await openFixture();
      const [a, b] = ["n.child-a1", "n.child-a2"] as const;
      const blank = await mutations.splitNode(a, "end");
      await mutations.indentNodes([b]);
      expect(outlineNodes().get(b)?.parentId).toBe(blank);
      if (last === "outdent") await mutations.outdentNodes([b]);
      else await mutations.deleteNode(b);
      useOutlineStore.getState().selectNode(null);
      await settled();
      const after = last === "outdent" ? [a, b] : [a];
      expect(siblings()).toEqual(after);
      expect(await mutations.undo()).toBe(true);
      expect(siblings()).toEqual([a, b]);
      expect(outlineNodes().get(b)?.children).toEqual(["n.grandchild"]);
      await mutations.redo();
      expect(siblings()).toEqual(after);
    },
  );

  it.each([
    { place: "above A", moves: ["up"] },
    { place: "under B", moves: ["down", "indent"] },
  ] as const)("undoes and redoes moving the blank $place and deleting C", ({ moves }) =>
    moveBlank(moves),
  );

  it("moves two restored children back across a sibling in order", async () => {
    const { a, b, c, blank, began, told } = await splitAndIndent();
    await mutations.moveNodesUp([blank]);
    await mutations.deleteNode(b);
    await mutations.deleteNode(c);
    useOutlineStore.getState().selectNode(null);
    await settled();
    expect(siblings()).toEqual([a]);
    await mutations.undo();
    await mutations.undo();
    expect(siblings()).toEqual([b, c, a]);
    await mutations.undo();
    expect(siblings()).toEqual([a, b, c]);
    await mutations.redo();
    expect(siblings()).toEqual([b, c, a]);
    await mutations.redo();
    await mutations.redo();
    expect(siblings()).toEqual([a]);
    await roundTrip(began, told);
  });

  it("moves a blank at random and deletes a neighbour or its remaining child", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.constantFrom(...blankMoves), {
          minLength: 1,
          maxLength: 5,
        }),
        fc.boolean(),
        (run, remove) => moveBlank(run, remove),
      ),
      { numRuns: 40 },
    );
  }, 60_000);

  it.each(runs)(
    "undoes and redoes $name",
    async ({ options }) => {
      const told: string[] = [];
      setToastSink((message) => told.push(message));
      await fc.assert(
        fc.asyncProperty(fc.array(gesture, { minLength: 1, maxLength: 12 }), async (run) => {
          await openFixture();
          const began = graph();
          for (const { kind, row, n } of run) {
            const shown = rows();
            const on = shown[row % Math.max(shown.length, 1)];
            if (on !== undefined) await GESTURES[kind]?.(on, n);
          }
          await roundTrip(began, told);
        }),
        options,
      );
    },
    60_000,
  );
});
