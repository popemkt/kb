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
afterAll(() => {
  resetOutlineStore();
  syncUiPlugins([]);
});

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

const edits = {
  delete: ({ nodeId }: Pick<Row, "nodeId">) => mutations.deleteNode(nodeId),
  indent: ({ nodeId }: Pick<Row, "nodeId">) => mutations.indentNodes([nodeId]),
  outdent: ({ nodeId }: Pick<Row, "nodeId">) => mutations.outdentNodes([nodeId]),
  up: ({ nodeId }: Pick<Row, "nodeId">) => mutations.moveNodesUp([nodeId]),
  down: ({ nodeId }: Pick<Row, "nodeId">) => mutations.moveNodesDown([nodeId]),
};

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
  ...edits,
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

const move = fc.record({
  kind: fc.constantFrom("up", "down", "indent", "outdent", "delete", "leave"),
  row: fc.constantFrom("a", "b", "c", "blank"),
});
type Move = typeof move extends fc.Arbitrary<infer T> ? T : never;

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
  const states = [graph()];
  const blank = await mutations.splitNode(a, "end");
  if (blank === null) throw new Error("split did not make a row");
  states.push(graph());
  await mutations.indentNodes([b, c]);
  states.push(graph());
  return { a, b, c, blank, states, told };
}

/** A leave completes the last edit. A move that went nowhere made no edit. */
async function replay(run: readonly Move[]) {
  const fixture = await splitAndIndent();
  const { states, told } = fixture;
  for (const { kind, row } of run) {
    if (kind === "leave") {
      useOutlineStore.getState().selectNode(null);
      await settled();
      states[states.length - 1] = graph();
    } else {
      const nodeId = fixture[row];
      if (!outlineNodes().has(nodeId)) continue;
      await edits[kind]({ nodeId });
      await settled();
      const after = graph();
      if (JSON.stringify(after) !== JSON.stringify(states.at(-1))) states.push(after);
    }
  }
  told.length = 0;
  for (const direction of ["undo", "redo"] as const) {
    const history = direction === "undo" ? states.toReversed() : states;
    for (const expected of history.slice(1)) {
      expect(await mutations[direction]()).toBe(true);
      expect(told).toEqual([]);
      expect(graph()).toEqual(expected);
    }
    expect(await mutations[direction]()).toBe(false);
    expect(told).toEqual([]);
  }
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
    "undoing %s brings the blank back with its child",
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
      expect(siblings()).toEqual([a, blank]);
      expect(outlineNodes().get(blank ?? "")?.children).toEqual([b]);
      expect(outlineNodes().get(b)?.children).toEqual(["n.grandchild"]);
      await mutations.redo();
      expect(siblings()).toEqual(after);
    },
  );

  it.each([
    { place: "above A", moves: [{ kind: "up", row: "blank" }] },
    {
      place: "under B",
      moves: [
        { kind: "down", row: "blank" },
        { kind: "indent", row: "blank" },
      ],
    },
    {
      place: "above A, then moving B above A",
      moves: [
        { kind: "up", row: "blank" },
        { kind: "up", row: "b" },
      ],
    },
  ] as const)("undoes and redoes moving the blank $place and deleting C", ({ moves }) =>
    replay([
      { kind: "outdent", row: "b" },
      ...moves,
      { kind: "delete", row: "c" },
      { kind: "leave", row: "blank" },
    ]),
  );

  it("moves two restored children back across a sibling in order", () =>
    replay([
      { kind: "up", row: "blank" },
      { kind: "delete", row: "b" },
      { kind: "delete", row: "c" },
      { kind: "leave", row: "blank" },
    ]));

  it("keeps older steps when a blank brought back by undo is left again", async () => {
    const { blank, states, told } = await splitAndIndent();
    await mutations.undo();
    expect(graph()).toEqual(states[1]);
    await mutations.moveNodesUp([blank]);
    await mutations.setNodeText(blank, "words");
    await mutations.undo();
    expect(outlineNodes().get(blank)?.text).toBe("");
    useOutlineStore.getState().selectNode(null);
    await settled();
    expect(outlineNodes().has(blank)).toBe(false);
    expect(await mutations.undo()).toBe(true);
    expect(graph()).toEqual(states[1]);
    expect(await mutations.undo()).toBe(true);
    expect(graph()).toEqual(states[0]);
    expect(told).toEqual([]);
  });

  it("takes an undo pressed as the blank is left, and can redo it", async () => {
    const { blank, b, c, told } = await splitAndIndent();
    await mutations.outdentNodes([b]);
    const before = graph();
    await mutations.deleteNode(c);
    useOutlineStore.getState().selectNode(null);
    expect(await mutations.undo()).toBe(true);
    expect(graph()).toEqual(before);
    expect(await mutations.redo()).toBe(true);
    expect(outlineNodes().has(blank)).toBe(false);
    expect(outlineNodes().has(c)).toBe(false);
    expect(told).toEqual([]);
  });

  it("checks the whole outline at each undo and redo of moves, deletes and leaves", async () => {
    await fc.assert(fc.asyncProperty(fc.array(move, { minLength: 1, maxLength: 12 }), replay), {
      numRuns: 60,
    });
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
