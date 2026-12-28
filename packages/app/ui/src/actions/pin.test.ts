/**
 * Pin / unpin round-trip.
 *
 * Pinning is listing, so this asserts the whole gesture through the ordinary
 * mutation path: a contextual reference lands under the seeded `pinned` node,
 * the sidebar reads it in list order, and toggling again deletes that row.
 */
import { beforeEach, describe, expect, it } from "vitest";
import type { WireNode } from "@kb/contracts";
import { contextualTargetOf, pinnedRefIdsFor, present, SYSTEM_IDS } from "@kb/model";
import { mutations } from "@/actions/mutations";
import { REF_SEED_WIRES } from "@/fixtures/contextual-ref";
import { fixtureGraph } from "@/api/fixture-graph";
import { isPinned, listPinnedNavItems } from "@kb/ui-sdk";
import { useGraphStore } from "@/stores/graph.store";
import { resetOutlineStore } from "@/test-support/outline-store";
import { outlineNodes } from "@kb/outline-ui";

/** The seeded Pinned list, as the real graph carries it until a person deletes it. */
const PINNED_LIST: WireNode = {
  id: SYSTEM_IDS.pinnedRoot,
  text: "Pinned",
  props: {},
  children: [],
  createdAt: "2026-08-08T00:00:00.000Z",
  updatedAt: "2026-08-08T00:00:00.000Z",
};

function seed() {
  resetOutlineStore();
  useGraphStore
    .getState()
    .hydrateFromWire(
      [
        ...structuredClone(fixtureGraph.nodes),
        ...structuredClone(REF_SEED_WIRES),
        structuredClone(PINNED_LIST),
      ],
      fixtureGraph.rev,
      "fixtures",
    );
}

const nodes = () => outlineNodes();

describe("pin toggle", () => {
  beforeEach(seed);

  it("appends one reference row and lists the node", async () => {
    expect(listPinnedNavItems(nodes())).toEqual([]);

    await mutations.togglePins(["n.root-a"]);

    const refId = present(pinnedRefIdsFor(nodes(), "n.root-a")[0], "pin row");
    expect(contextualTargetOf(nodes().get(refId))).toBe("n.root-a");
    expect(isPinned(nodes(), "n.root-a")).toBe(true);
    expect(listPinnedNavItems(nodes()).map((i) => i.id)).toEqual(["n.root-a"]);
  });

  it("round-trips, and keeps pin order rather than label order", async () => {
    await mutations.togglePins(["n.root-b"]);
    await mutations.togglePins(["n.root-a"]);
    expect(listPinnedNavItems(nodes()).map((i) => i.id)).toEqual(["n.root-b", "n.root-a"]);

    await mutations.togglePins(["n.root-b"]);
    expect(isPinned(nodes(), "n.root-b")).toBe(false);
    expect(listPinnedNavItems(nodes()).map((i) => i.id)).toEqual(["n.root-a"]);
    expect(nodes().get(SYSTEM_IDS.pinnedRoot)?.children).toHaveLength(1);
  });

  it("writes nothing to the pinned node itself", async () => {
    await mutations.togglePins(["n.root-a"]);
    const wire = present(
      useGraphStore.getState().wireNodes.find((n) => n.id === "n.root-a"),
      "n.root-a",
    );
    const before = present(
      fixtureGraph.nodes.find((n) => n.id === "n.root-a"),
      "fixture n.root-a",
    );
    expect(wire.props).toEqual(before.props);
  });

  it("pins a sys.* node — pointing at one is not writing to one", async () => {
    // The old toggle refused, because tagging edited the node's kind slot.
    // A reference writes only the Pinned list, and `sys.*` browse is open.
    expect(await mutations.togglePins([SYSTEM_IDS.queryField])).toBe(true);
    expect(isPinned(nodes(), SYSTEM_IDS.queryField)).toBe(true);
  });

  it("pins several rows as one write, and unpins them as one once every one is pinned", async () => {
    await mutations.togglePins(["n.root-a"]);
    await mutations.togglePins(["n.root-a", "n.root-b"]);
    expect(listPinnedNavItems(nodes()).map((i) => i.id)).toEqual(["n.root-a", "n.root-b"]);
    await mutations.togglePins(["n.root-a", "n.root-b"]);
    expect(listPinnedNavItems(nodes())).toEqual([]);
    await mutations.undo();
    expect(listPinnedNavItems(nodes()).map((i) => i.id)).toEqual(["n.root-a", "n.root-b"]);
  });

  it("goes with its node where a delete is final, and undo brings both back", async () => {
    await mutations.togglePins(["n.root-a", "n.root-b"]);
    await mutations.deleteNode("n.root-a");
    expect(nodes().get(SYSTEM_IDS.pinnedRoot)?.children).toHaveLength(1);
    expect(listPinnedNavItems(nodes()).map((i) => i.id)).toEqual(["n.root-b"]);
    await mutations.undo();
    expect(listPinnedNavItems(nodes()).map((i) => i.id)).toEqual(["n.root-a", "n.root-b"]);
  });

  it("makes the list again when the person deleted it for good, in the pin's own write", async () => {
    await mutations.togglePins(["n.root-a"]);
    // This graph has no Trash, so a delete is for good.
    await mutations.deleteNode(SYSTEM_IDS.pinnedRoot);
    expect(nodes().has(SYSTEM_IDS.pinnedRoot)).toBe(false);
    expect(listPinnedNavItems(nodes())).toEqual([]);
    expect(await mutations.togglePins(["n.root-a", "n.root-b"])).toBe(true);
    expect(nodes().get(SYSTEM_IDS.pinnedRoot)?.text).toBe("Pinned");
    expect(listPinnedNavItems(nodes()).map((i) => i.id)).toEqual(["n.root-a", "n.root-b"]);
    // One gesture, so one undo takes the pins and the list back.
    await mutations.undo();
    expect(nodes().has(SYSTEM_IDS.pinnedRoot)).toBe(false);
  });
});
