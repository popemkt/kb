/**
 * Undo of what a gesture put in Trash (DESIGN-UI.md → Undo/redo is
 * action-level): the row is back in its place and holds what it held, and a
 * redo puts it there again. Where a row was is the commit's to say, in the
 * page's own copy as in a store, so a step of the history never writes it.
 */
import fc from "fast-check";
import { beforeEach, describe, expect, it } from "vitest";
import { bundledSeed } from "@kb/bundled";
import { SYSTEM_IDS, TRASH_FIELDS, trashProvenanceOf, trashRootOf, type KbNode } from "@kb/model";
import { setToastSink } from "@kb/ui-sdk";
import { mutations } from "@/actions/mutations";
import { useGraphStore } from "@/stores/graph.store";
import { resetOutlineStore } from "@/test-support/outline-store";

const AT = "2026-01-01T00:00:00.000Z";
const { trash, trashFromField } = SYSTEM_IDS;
/** Trash and the fields a row there is written with, as kb ships them. */
const seed = bundledSeed(AT).filter(({ id }) => id === trash || TRASH_FIELDS.includes(id));

const row = (id: string, order: string, ...children: string[]): KbNode => ({
  id,
  text: id,
  order,
  props: { "sys.f.color": [{ t: "str", v: id }] },
  children,
  createdAt: AT,
  updatedAt: AT,
});
const ROWS = ["n.a", "n.b", "n.c", "n.c1", "n.c2", "n.d"] as const;
const rows = (): KbNode[] => [
  row("n.a", "x1"),
  row("n.b", "x2"),
  row("n.c", "x3", "n.c1", "n.c2"),
  row("n.c1", "a1"),
  row("n.c2", "a2"),
  row("n.d", "x4"),
];

const nodeOf = (id: string) => useGraphStore.getState().wireNodes.find((node) => node.id === id);
const parentOf = (id: string) =>
  useGraphStore.getState().wireNodes.find((node) => node.children.includes(id))?.id;
const rootOf = (id: string) => trashRootOf({ parentOf }, id);

/** The graph as a person reads it, with the order of the rows at the top: a node's rank and the stamp of its last write left out. */
const graph = () => ({
  nodes: useGraphStore
    .getState()
    .wireNodes.map(({ order: _order, updatedAt: _updatedAt, ...node }) => node)
    .toSorted((a, b) => (a.id < b.id ? -1 : 1)),
  top: ROWS.flatMap((id) => (parentOf(id) === undefined ? (nodeOf(id) ?? []) : []))
    .toSorted((a, b) => ((a.order ?? "") < (b.order ?? "") ? -1 : 1))
    .map((node) => node.id),
});

/** The graph less what a root in Trash says of where it was: a redo puts it there anew, from the rank it has now. */
const besidesPlaces = () => {
  const { nodes, top } = graph();
  return {
    top,
    nodes: nodes.map(({ props, ...node }) => ({
      ...node,
      props: Object.entries(props).filter(([field]) => !TRASH_FIELDS.includes(field)),
    })),
  };
};

const told: string[] = [];
beforeEach(() => {
  told.length = 0;
  setToastSink((message) => told.push(message));
});
function open() {
  resetOutlineStore();
  useGraphStore.getState().hydrateFromWire([...structuredClone(seed), ...rows()], 1, "fixtures");
}

const toTrash = (...ids: string[]) => mutations.moveNodes(ids, { parent: trash });

describe("undoing a move into Trash", () => {
  beforeEach(open);

  it("gives the row back its place, and a redo puts it in Trash with where it was", async () => {
    const before = graph();
    await toTrash("n.c1");
    const after = besidesPlaces();
    expect(rootOf("n.c1")).toBe("n.c1");
    expect(trashProvenanceOf(nodeOf("n.c1"))).toMatchObject({ from: "n.c", rank: "a1" });

    expect(await mutations.undo()).toBe(true);
    expect(graph()).toEqual(before);
    expect(await mutations.redo()).toBe(true);
    expect(besidesPlaces()).toEqual(after);
    expect(trashProvenanceOf(nodeOf("n.c1"))?.from).toBe("n.c");
    expect(told).toEqual([]);
  });

  it("gives several rows their places in one step", async () => {
    const before = graph();
    await toTrash("n.a", "n.c", "n.d");
    expect([rootOf("n.a"), rootOf("n.c2"), rootOf("n.d")]).toEqual(["n.a", "n.c", "n.d"]);
    expect(await mutations.undo()).toBe(true);
    expect(graph()).toEqual(before);
  });

  it("says where a row was that comes out and goes back in", async () => {
    await toTrash("n.b");
    await mutations.moveNodes(["n.b"], { parent: "n.a" });
    expect(nodeOf("n.b")?.props).toEqual(row("n.b", "").props);
    expect(await mutations.undo()).toBe(true);
    // It is in Trash again from where it stood last.
    expect(trashProvenanceOf(nodeOf("n.b"))?.from).toBe("n.a");
    expect(await mutations.undo()).toBe(true);
    expect(nodeOf("n.b")?.props[trashFromField]).toBeUndefined();
    expect(told).toEqual([]);
  });
});

/** Each gesture on a row, `to` naming another. */
const GESTURES = {
  trash: (id: string) => toTrash(id),
  under: (id: string, to: string) => mutations.moveNodes([id], { parent: to }),
  top: (id: string) => mutations.moveNodes([id], { parent: null }),
  text: (id: string, to: string) => mutations.updateNodeContent(id, `${id} ${to}`),
  delete: (id: string) => mutations.deleteNode(id),
} as const;
const gesture = fc.record({
  kind: fc.constantFrom<(keyof typeof GESTURES)[]>(
    "trash",
    "trash",
    "under",
    "top",
    "text",
    "delete",
  ),
  id: fc.constantFrom(...ROWS),
  to: fc.constantFrom(...ROWS),
});

it("takes back and makes again any run of gestures over Trash", async () => {
  let trashed = 0;
  await fc.assert(
    fc.asyncProperty(fc.array(gesture, { minLength: 1, maxLength: 8 }), async (run) => {
      open();
      const began = graph();
      for (const { kind, id, to } of run)
        if (nodeOf(id) !== undefined) await GESTURES[kind](id, to);
      const ended = besidesPlaces();
      trashed += ROWS.filter((id) => rootOf(id) !== undefined).length;
      told.length = 0;
      while (await mutations.undo());
      expect(told).toEqual([]);
      expect(graph()).toEqual(began);
      while (await mutations.redo());
      expect(told).toEqual([]);
      expect(besidesPlaces()).toEqual(ended);
      for (const id of ROWS)
        if (rootOf(id) === undefined) expect(trashProvenanceOf(nodeOf(id))).toBeUndefined();
    }),
    { numRuns: 50 },
  );
  expect(trashed).toBeGreaterThan(30);
}, 60_000);
