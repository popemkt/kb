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

describe("the history over any run of gestures", () => {
  it("undoes all of it to where it began, and redoes all of it to where it ended", async () => {
    const told: string[] = [];
    setToastSink((message) => told.push(message));
    await fc.assert(
      fc.asyncProperty(fc.array(gesture, { minLength: 1, maxLength: 12 }), async (run) => {
        resetOutlineStore();
        useGraphStore.getState().hydrateFromWire(rankedFixture(), 1, "fixtures");
        await useOutlineStore.getState().expandAllInScope();
        const began = graph();
        for (const { kind, row, n } of run) {
          const shown = rows();
          const on = shown[row % Math.max(shown.length, 1)];
          if (on !== undefined) await GESTURES[kind]?.(on, n);
        }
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
      }),
      { numRuns: 40 },
    );
  }, 60_000);
});
