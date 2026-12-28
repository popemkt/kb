/**
 * What a delete or a move says once it is made (DESIGN-UI.md → Outline
 * editor, "A delete or a move can be taken back without a key"): with a
 * mouse, only what the page does not show; where nothing hovers, always,
 * with an Undo that only ever takes back that write.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { bundledPlugin } from "@kb/contracts";
import { daysExtension } from "@kb/days";
import { excerptOf, SYSTEM_IDS } from "@kb/model";
import { definePlugin } from "@kb/plugin";
import {
  aboutToWrite,
  browserHost,
  CaptureTargetService,
  deleteNodes,
  deleteOf,
  type PageCaptureTarget,
  restoreNodes,
  restoreOf,
  syncUiPlugins,
} from "@kb/ui-sdk";
import { outlineNodes } from "@kb/outline-ui";
import { installDomGlobals, type InstalledDom } from "@kb/ui-test-kit";
import { mutations } from "@/actions/mutations";
import { fixtureGraph } from "@/api/fixture-graph";
import { useGraphStore } from "@/stores/graph.store";
import { type Toast, useUiStore } from "@/stores/ui.store";
import { outlineUiPlugin } from "@/test-support/outline-plugin";
import { resetOutlineStore } from "@/test-support/outline-store";
import { syncPagePlugins } from "@/test-support/page-plugins";
import { rankedFixture } from "@/test-support/ranked-fixture";
import { inTrash, withTrash } from "@/test-support/trash-graph";

const toasts = (): Toast[] => useUiStore.getState().toasts;
const offers = () => toasts().map(({ action }) => action?.stands() === true);

/** `id` goes to Trash, and what it was under is gone for good after it. */
async function losePlaceOf(id: string): Promise<void> {
  const place = (await mutations.createEmptyNode("n.root-a", null)) ?? "";
  await mutations.updateNodeContent(place, "Place");
  await mutations.moveNodes([id], { parent: place });
  await deleteNodes(mutations, [id]);
  const nodes = useGraphStore
    .getState()
    .wireNodes.filter((node) => node.id !== place)
    .map((node) => ({ ...node, children: node.children.filter((child) => child !== place) }));
  useGraphStore.getState().hydrateFromWire(nodes, fixtureGraph.rev, "fixtures");
}

/** What the controls that delete and restore `ids` are called; null for one not offered. */
const labels = (...ids: string[]) =>
  [deleteOf, restoreOf].map((of) => of(ids, browserHost().schema())?.label ?? null);

/** A page where a new node goes to `target`. */
const capturingTo = (target: PageCaptureTarget) => {
  const answers = definePlugin({
    name: daysExtension.name,
    apply: (ctx) => ctx.provide(CaptureTargetService, target),
  });
  syncPagePlugins([outlineUiPlugin, bundledPlugin(daysExtension, answers)]);
  onTestFinished(() => syncPagePlugins([outlineUiPlugin]));
};

describe("what a delete or a move says", () => {
  let dom: InstalledDom;
  beforeAll(() => {
    dom = installDomGlobals();
    syncPagePlugins([outlineUiPlugin]);
  });
  afterAll(() => {
    syncUiPlugins([]);
    dom.restore();
  });
  beforeEach(() => {
    vi.useFakeTimers();
    resetOutlineStore();
    useUiStore.setState({ toasts: [] });
    const nodes = withTrash(rankedFixture(), false);
    useGraphStore.getState().hydrateFromWire(nodes, fixtureGraph.rev, "fixtures");
  });
  afterEach(() => vi.useRealTimers());

  /** A device whose pointer hovers, or does not. */
  const pointing = (hovers: boolean) =>
    vi.spyOn(dom.window, "matchMedia").mockImplementation(
      (media: string) =>
        ({
          matches: media === "(hover: none)" && !hovers,
          addEventListener: () => {},
          removeEventListener: () => {},
        }) as never,
    );

  it("is nothing with a mouse, when the page shows it", async () => {
    pointing(true);
    expect(await deleteNodes(mutations, ["n.root-b"])).toBe(true);
    expect(toasts()).toEqual([]);
    aboutToWrite()("Moved to a closed row", false);
    expect(toasts()).toMatchObject([{ text: "Moved to a closed row", action: undefined }]);
  });

  it("offers Undo where nothing hovers, which puts the row and its fields back", async () => {
    pointing(false);
    const before = structuredClone(useGraphStore.getState().index?.getNode("n.root-b"));
    expect(await deleteNodes(mutations, ["n.root-b"])).toBe(true);
    expect(outlineNodes().has("n.root-b")).toBe(false);
    expect(toasts()).toMatchObject([
      { text: `Deleted ${before?.text}`, kind: "info", action: { label: "Undo" } },
    ]);
    expect(offers()).toEqual([true]);

    toasts()[0]?.action?.run();
    await vi.waitFor(() => expect(outlineNodes().has("n.root-b")).toBe(true));
    const after = useGraphStore.getState().index?.getNode("n.root-b");
    expect(after?.props).toEqual(before?.props);
    expect(after?.text).toBe(before?.text);
    // Taken back, it is not offered again: the next undo would be another write's.
    expect(offers()).toEqual([false]);
  });

  it("stops offering Undo once anything newer is written", async () => {
    pointing(false);
    await deleteNodes(mutations, ["n.root-b"]);
    const [said] = toasts();
    const heard = vi.fn();
    const stop = said?.action?.subscribe(heard);
    await mutations.setNodeText("n.root-a", "Written since");
    expect(heard).toHaveBeenCalled();
    expect(offers()).toEqual([false]);
    stop?.();
  });

  it("offers no Undo for a write still part of a gesture, or for one refused", async () => {
    pointing(false);
    await mutations.together(async (writes) => {
      expect(await deleteNodes(writes, ["n.root-b", "n.root-c"])).toBe(true);
      expect(toasts()).toEqual([]);
    });
    expect(outlineNodes().has("n.root-b")).toBe(false);
    expect(await deleteNodes(mutations, ["sys.tag"])).toBe(false);
    expect(toasts().every(({ action }) => action === undefined)).toBe(true);
  });

  describe("where deletes go to Trash", () => {
    const B = "n.root-b";
    const said = () => toasts().map(({ text }) => text);
    beforeEach(() => {
      pointing(false);
      useUiStore.setState({ purgeAsked: null });
      const nodes = withTrash(rankedFixture(), true);
      useGraphStore.getState().hydrateFromWire(nodes, fixtureGraph.rev, "fixtures");
    });

    it("says they went there, and its Undo takes them out again", async () => {
      expect(await deleteNodes(mutations, [B])).toBe(true);
      expect(inTrash()).toEqual([B]);
      expect(said()).toEqual(["Moved to Trash"]);
      toasts()[0]?.action?.run();
      await vi.waitFor(() => expect(inTrash()).toEqual([]));
      expect(await deleteNodes(mutations, [B, "n.root-c"])).toBe(true);
      expect(said().at(-1)).toBe("Moved 2 nodes to Trash");
    });

    it("says an empty row is deleted, which no Trash keeps", async () => {
      const empty = (await mutations.createEmptyNode("n.root-a", null)) ?? "";
      expect(await deleteNodes(mutations, [empty])).toBe(true);
      expect(inTrash()).toEqual([]);
      expect(said()).toEqual(["Deleted an empty node"]);
    });

    it("names what a delete and a restore of rows would do, and neither where it is not done", async () => {
      const empty = (await mutations.createEmptyNode("n.root-a", null)) ?? "";
      expect(labels(B)).toEqual(["Move to Trash", null]);
      expect(labels(empty)).toEqual(["Delete node", null]);
      expect(labels()).toEqual([null, null]);
      await deleteNodes(mutations, [B]);
      expect(labels(B)).toEqual(["Delete for good", "Restore"]);
      // One of them is not there, and what is done to both is a move.
      expect(labels(B, "n.root-c")).toEqual(["Move to Trash", null]);
    });

    it("asks before one in Trash goes for good, and writes nothing", async () => {
      await deleteNodes(mutations, [B]);
      const before = useGraphStore.getState().wireNodes;
      expect(await deleteNodes(mutations, [B])).toBe(false);
      expect(useUiStore.getState().purgeAsked).toEqual([B]);
      expect(useGraphStore.getState().wireNodes).toBe(before);
      expect(said()).toEqual(["Moved to Trash"]);
    });

    it("leaves what is in Trash alone when it is deleted with a row that is not", async () => {
      await deleteNodes(mutations, [B]);
      expect(await deleteNodes(mutations, [B, "n.root-c"])).toBe(true);
      expect(new Set(inTrash())).toEqual(new Set([B, "n.root-c"]));
      expect(useUiStore.getState().purgeAsked).toBeNull();
      expect(said().at(-1)).toBe("Moved to Trash");
    });

    it("offers what one was under with it, where that is in Trash too", async () => {
      await mutations.moveNodes([B], { parent: "n.root-c" });
      await deleteNodes(mutations, [B]);
      await deleteNodes(mutations, ["n.root-c"]);
      const [under, over] = [B, "n.root-c"].map((id) =>
        excerptOf(outlineNodes().get(id)?.text ?? ""),
      );
      expect(await restoreNodes(mutations, [B])).toBe(false);
      expect(toasts().at(-1)).toMatchObject({
        text: `${under} was under ${over}, which is in Trash`,
        kind: "error",
        action: { label: `Restore ${over} too` },
      });
      expect(offers().at(-1)).toBe(true);
      const offer = toasts().at(-1)?.action;
      offer?.run();
      await vi.waitFor(() => expect(inTrash()).toEqual([]));
      expect(outlineNodes().get(B)?.parentId).toBe("n.root-c");
      expect(said().at(-1)).toBe("Restored 2 nodes");
      expect(offer?.stands()).toBe(false);
    });

    it("restores rows as one write and says where they went", async () => {
      await deleteNodes(mutations, [B, "n.root-c"]);
      expect(await restoreNodes(mutations, [B, "n.root-c"])).toBe(true);
      expect(inTrash()).toEqual([]);
      expect(said().at(-1)).toBe("Restored 2 nodes to Home");
      expect(await mutations.undo()).toBe(true);
      expect(new Set(inTrash())).toEqual(new Set([B, "n.root-c"]));
    });

    it("restores several in one step, one of them with no place left to go back to", async () => {
      await losePlaceOf(B);
      await deleteNodes(mutations, ["n.root-c"]);
      expect(await restoreNodes(mutations, [B, "n.root-c"])).toBe(true);
      expect(inTrash()).toEqual([]);
      expect(said().at(-1)).toMatch(/^Restored 2 nodes/);
      expect(offers().at(-1)).toBe(true);
      toasts().at(-1)?.action?.run();
      await vi.waitFor(() => expect(new Set(inTrash())).toEqual(new Set([B, "n.root-c"])));
    });

    it("restores one whose place is gone where a new node goes", async () => {
      await losePlaceOf(B);
      capturingTo(() => Promise.resolve("n.root-c"));
      expect(await restoreNodes(mutations, [B])).toBe(true);
      expect(inTrash()).not.toContain(B);
      expect(outlineNodes().get(B)?.parentId).toBe("n.root-c");
      expect(said().at(-1)).toMatch(/^Restored to /);
      expect(said().at(-1)).not.toContain(SYSTEM_IDS.trash);
    });

    it("is done with one that comes out by asking where a new node goes", async () => {
      await losePlaceOf(B);
      // As today does, when it is inside the week a person restores.
      capturingTo(async () => ((await mutations.restoreNode(B, null)) ? B : null));
      const written = vi.spyOn(mutations, "restoreNode");
      expect(await restoreNodes(mutations, [B])).toBe(true);
      expect(written).toHaveBeenCalledTimes(1);
      expect(inTrash()).not.toContain(B);
      expect(said().at(-1)).toBe("Restored to Home");
    });
  });
});
