/**
 * Undo of what kb ships and a person may delete (DESIGN-UI.md → Undo/redo is
 * action-level): deleting a seeded node leaves a seed choice, a record of the
 * commit's own, and undo brings the node back whole and leaves the record.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { bundledSeed } from "@kb/bundled";
import { isSysPrefixed, SYSTEM_IDS, type KbNode } from "@kb/model";
import { isSeedChoiceId } from "@kb/seed";
import { setToastSink } from "@kb/ui-sdk";
import { mutations } from "@/actions/mutations";
import { useGraphStore } from "@/stores/graph.store";
import { resetOutlineStore } from "@/test-support/outline-store";

const seed = bundledSeed("2026-01-01T00:00:00.000Z");
const placed = new Set(seed.flatMap((node) => node.children));
/** Every seeded node at the top level that is the person's to delete: its id is not a `sys.*` one. */
const editable = seed.map((node) => node.id).filter((id) => !isSysPrefixed(id) && !placed.has(id));

/** The graph as a person reads it: every node but the commit's records, its rank and stamp left out. */
const graph = () =>
  useGraphStore
    .getState()
    .wireNodes.filter((node) => !isSeedChoiceId(node.id))
    .map(({ order: _order, updatedAt: _updatedAt, createdAt: _createdAt, ...node }) => node)
    .toSorted((a, b) => (a.id < b.id ? -1 : 1));

describe("undoing the delete of a seeded node", () => {
  const told: string[] = [];

  beforeEach(() => {
    resetOutlineStore();
    told.length = 0;
    setToastSink((message) => told.push(message));
    const nodes: KbNode[] = structuredClone(seed);
    useGraphStore.getState().hydrateFromWire(nodes, 1, "fixtures");
  });

  it("covers the lists kb files a person's nodes in", () => {
    expect(editable).toEqual(expect.arrayContaining([SYSTEM_IDS.pinnedRoot, SYSTEM_IDS.viewsList]));
  });

  it.each(editable)("brings %s back as it was, and a redo deletes it again", async (id) => {
    const before = graph();
    expect(await mutations.deleteNode(id)).toBe(true);
    const after = graph();
    expect(after.some((node) => node.id === id)).toBe(false);
    // The commit wrote down that the person removed it, or a reopen would plant it again.
    expect(useGraphStore.getState().wireNodes.some((node) => isSeedChoiceId(node.id))).toBe(true);

    expect(await mutations.undo()).toBe(true);
    expect(graph()).toEqual(before);
    expect(told).toEqual([]);

    expect(await mutations.redo()).toBe(true);
    expect(graph()).toEqual(after);
  });
});
