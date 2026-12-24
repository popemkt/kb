/**
 * What a delete or a move says once it is made (DESIGN-UI.md → Outline
 * editor, "A delete or a move can be taken back without a key"): with a
 * mouse, only what the page does not show; where nothing hovers, always,
 * with an Undo that only ever takes back that write.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { aboutToWrite, deleteNodes, syncUiPlugins } from "@kb/ui-sdk";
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

const toasts = (): Toast[] => useUiStore.getState().toasts;
const offers = () => toasts().map(({ action }) => action?.stands() === true);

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
    useGraphStore.getState().hydrateFromWire(rankedFixture(), fixtureGraph.rev, "fixtures");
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
});
