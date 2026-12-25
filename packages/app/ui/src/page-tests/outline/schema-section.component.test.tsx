/**
 * A definition's page lists what it is on (DESIGN-UI.md → Node pages → A
 * definition's instances): rows that open the node here, as References'
 * rows do, the newest edit first, a bounded number at a time.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bundledSeed } from "@kb/bundled";
import type { WireNode } from "@kb/contracts";
import { isQueryNode, present, SYSTEM_IDS } from "@kb/model";
import { OutlineEditor } from "@kb/outline-ui";
import { getPath, syncUiPlugins } from "@kb/ui-sdk";
import { installDomGlobals, type InstalledDom } from "@kb/ui-test-kit";
import { useGraphStore } from "@/stores/graph.store";
import { useUiStore } from "@/stores/ui.store";
import { outlineUiPlugin } from "@/test-support/outline-plugin";
import { resetOutlineStore } from "@/test-support/outline-store";
import { syncPagePlugins } from "@/test-support/page-plugins";

const ISO = "2026-08-08T05:00:00.000Z";
const TAG = "t.task";
const OTHER = "t.urgent";
const FIELD = "f.owner";

function wire(id: string, over: Partial<WireNode> = {}): WireNode {
  return { id, text: id, props: {}, children: [], createdAt: ISO, updatedAt: ISO, ...over };
}

const typed = (...ids: string[]) => ({
  [SYSTEM_IDS.typeField]: ids.map((v) => ({ t: "ref" as const, v })),
});

/** `count` tasks, each edited a minute after the one before it, all under a project. */
function graph(count: number): WireNode[] {
  const tasks = Array.from({ length: count }, (_, i) =>
    wire(`n.task-${i}`, {
      props: {
        ...typed(TAG, ...(i === 0 ? [OTHER] : [])),
        [FIELD]: [{ t: "str", v: `person ${i}` }],
      },
      updatedAt: new Date(Date.parse(ISO) + i * 60_000).toISOString(),
      children: i === 0 ? ["n.step"] : [],
    }),
  );
  return [
    ...bundledSeed(ISO).filter((node) => !isQueryNode(node)),
    wire(TAG, { text: "task", props: typed(SYSTEM_IDS.tag) }),
    wire(OTHER, { text: "urgent", props: typed(SYSTEM_IDS.tag) }),
    wire(FIELD, { text: "owner", props: typed(SYSTEM_IDS.field) }),
    wire("n.project", { children: tasks.map(({ id }) => id) }),
    wire("n.step"),
    ...tasks,
  ];
}

/** Wait until what the page draws satisfies `assertion`. */
const drawn = (assertion: () => void) =>
  vi.waitFor(async () => {
    await act(async () => {});
    assertion();
  });

describe("a definition's instances", () => {
  let dom: InstalledDom;
  let container: HTMLDivElement;
  let root: Root;

  beforeAll(() => {
    syncPagePlugins([outlineUiPlugin]);
    dom = installDomGlobals();
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  });
  afterAll(() => {
    delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
    dom.restore();
    syncUiPlugins([]);
  });
  beforeEach(() => {
    resetOutlineStore();
    useUiStore.setState({ toasts: [] });
    container = dom.window.document.createElement("div") as unknown as HTMLDivElement;
    dom.window.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const list = () => container.querySelector<HTMLElement>("[data-instances-of]");
  const rows = () => [
    ...(list()?.querySelectorAll<HTMLElement>('[data-node-row="true"][data-node-id^="n."]') ?? []),
  ];
  const ids = () => rows().map((row) => row.dataset.nodeId);

  /** The page of definition `id` over `count` tasks, its list drawn. */
  async function draw(id: string, count: number) {
    await act(async () => {
      useGraphStore.getState().hydrateFromWire(graph(count), 1, "fixtures");
      useGraphStore.getState().zoomTo(id);
      root.render(<OutlineEditor />);
    });
    // The first page of a definition loads the section's own chunk.
    await vi.waitFor(
      async () => {
        await act(async () => {});
        expect(rows()).not.toHaveLength(0);
      },
      { timeout: 4000 },
    );
  }

  it("are the newest edit first, without the page's own chip on each", async () => {
    await draw(TAG, 3);
    expect(ids()).toEqual(["n.task-2", "n.task-1", "n.task-0"]);
    expect(rows().map((row) => row.textContent)).toEqual([
      "n.task-2",
      "n.task-1",
      expect.stringMatching(/^n\.task-0.*urgent/),
    ]);
    expect(list()?.querySelector("h2")?.parentElement?.textContent).not.toContain("#task");
  });

  it.each([
    ["a tag's page", TAG],
    ["a field's page", FIELD],
  ])("opens the one clicked, nested or not, from %s", async (_page, id) => {
    await draw(id, 3);
    const words = present(rows()[1]?.querySelector<HTMLElement>("[data-row-words]"), "the words");
    await act(async () => words.click());
    // An outline in no pane zooms to it; in a pane it is `/node/<id>`.
    expect(getPath()).toBe("/outline/n.task-1");
    expect(useUiStore.getState().toasts).toEqual([]);
    // Another node's page now, with nothing of the list left on it.
    await act(async () => useGraphStore.getState().zoomTo("n.task-1"));
    expect(list()).toBeNull();
  });

  it("fold what is under them open by the bullet, as a reference does", async () => {
    await draw(TAG, 3);
    const bullet = present(rows()[2]?.querySelector<HTMLElement>("[data-bullet-kind]"), "a bullet");
    expect(bullet.getAttribute("aria-expanded")).toBe("false");
    await act(async () => bullet.click());
    expect(ids()).toEqual(["n.task-2", "n.task-1", "n.task-0", "n.step"]);
    expect(getPath()).toBe(`/outline/${TAG}`);
  });

  it("say a query that did not finish in their place, and are back when it is asked again", async () => {
    await draw(TAG, 3);
    const index = present(useGraphStore.getState().index, "the replica");
    const run = vi
      .spyOn(index.transport, "run")
      .mockImplementation(() =>
        Promise.resolve({ kind: "over-budget", budgetMs: 3000, generation: index.generation }),
      );
    await act(async () => {
      const task = wire("n.task-3", { props: typed(TAG) });
      useGraphStore.getState().applyTx([task], [], { rev: 2 });
    });
    await drawn(() => expect(list()?.textContent).toContain("took longer than 3 s to run"));
    expect(rows()).toHaveLength(0);

    run.mockRestore();
    await act(async () => list()?.querySelector<HTMLElement>("[data-ask-again]")?.click());
    await drawn(() => expect(rows()).toHaveLength(4));
  });

  it("are drawn 50 at a time, and as many again on coming back", async () => {
    await draw(TAG, 481);
    const more = () => list()?.querySelector<HTMLElement>("[data-show-more]");
    expect(list()?.textContent).toContain("Tagged instances(481)");
    expect(rows()).toHaveLength(50);
    expect(more()?.textContent).toBe("Show 50 more · 431 hidden");
    await act(async () => more()?.click());
    expect(rows()).toHaveLength(100);
    expect(more()?.textContent).toBe("Show 50 more · 381 hidden");

    // Another definition's list starts at its own first step.
    await act(async () => useGraphStore.getState().zoomTo(FIELD));
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(list()?.textContent).toContain("Nodes with this field(481)");
    });
    expect(rows()).toHaveLength(50);

    await act(async () => useGraphStore.getState().zoomTo("n.task-1"));
    expect(list()).toBeNull();
    await act(async () => useGraphStore.getState().zoomTo(TAG));
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(rows()).toHaveLength(100);
    });
  });
});
