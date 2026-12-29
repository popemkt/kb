// @vitest-environment happy-dom
/**
 * A place kb chooses is never in Trash (DESIGN.md → Removal), for what the
 * page files by itself: with the place itself in Trash, and with what holds
 * it there, what is filed is out of Trash, the place is back where it was, the
 * person is told what came out, once, and the server holds the same.
 *
 * A place joins by a row of {@link PLACES}. What the server files is held over
 * every store (`@kb/runtime`'s `standing-places.test.ts`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bundledSeed } from "@kb/bundled";
import { CollectionTableView } from "@kb/collections";
import { collectionsUiPlugin } from "@kb/collections-ui";
import type { WireNode } from "@kb/contracts";
import { extensionNodeId, present, SYSTEM_IDS, trashRootOf } from "@kb/model";
import { mutations } from "@/actions/mutations";
import { type ActionRequest, setPostAction } from "@/api/action";
import { invokeSettled, resetPushLaneForTests } from "@/session/runtime";
import { useGraphStore } from "@/stores/graph.store";
import { useUiStore } from "@/stores/ui.store";
import { resetGraphStore } from "@/test-support/graph-store";
import { otherKb } from "@/test-support/other-kb";
import { syncPagePlugins } from "@/test-support/page-plugins";

const AT = "2026-01-01T00:00:00.000Z";
const { pinnedRoot, trash, trashEnabledField, viewsList } = SYSTEM_IDS;
const [BOX, LIBRARY] = ["n.box", "n.library"];
const ROWS = ["n.a", "n.b"] as const;
const [ROW, OTHER] = ROWS;

const node = (id: string, order: string, children: string[] = []): WireNode => ({
  id,
  text: id,
  order,
  props: {},
  children,
  createdAt: AT,
  updatedAt: AT,
});
/** A kb whose Trash is on, with two rows, and a box that holds every list a place is one of. */
const graph = (): WireNode[] => [
  ...bundledSeed(AT).map((each) =>
    each.id === extensionNodeId("core")
      ? {
          ...each,
          props: { ...each.props, [trashEnabledField]: [{ t: "bool" as const, v: true }] },
        }
      : each,
  ),
  ...ROWS.map((id, at) => node(id, `x${at}`)),
  node(LIBRARY, "a0"),
  node(BOX, "x9", [LIBRARY, pinnedRoot, viewsList]),
];

let server: ReturnType<typeof otherKb>;
const page = () => present(useGraphStore.getState().index, "the page's graph").stored;
const childrenOf = (id: string) => present(page().get(id), id).children;
const said = () => useUiStore.getState().toasts.map(({ text }) => text);
/** What was sent has landed, and the page has heard what the server did. */
const told = async () => {
  await vi.advanceTimersByTimeAsync(300);
  server.tell();
  await vi.advanceTimersByTimeAsync(300);
};

interface Place {
  readonly name: string;
  readonly place: string;
  /** File something there, `row` of it where a row of the person's is what is filed. */
  readonly file: (row: string) => Promise<unknown>;
  /** Whether what came out goes back with what was filed: one write, so one step. */
  readonly oneStep: boolean;
}

const TABLE = { filters: [], sort: [], display: [], colwidth: {}, pagesize: 50, calc: {} };

const PLACES: readonly Place[] = [
  {
    name: "a pin",
    place: pinnedRoot,
    file: (row) => mutations.togglePins([row]),
    oneStep: true,
  },
  {
    name: "how a row is viewed",
    place: viewsList,
    file: (row) => mutations.setFrameView(row, CollectionTableView),
    oneStep: true,
  },
  {
    name: "a view proposed",
    place: viewsList,
    file: () => mutations.proposeView({ view: CollectionTableView, params: TABLE }),
    oneStep: true,
  },
  {
    name: "what a family files in a list of its own",
    place: LIBRARY,
    file: async () => {
      expect(await mutations.readyPlace(LIBRARY)).toBe(true);
      await mutations.addTree("- A picture", "md", { parent: LIBRARY, position: 0 });
    },
    oneStep: false,
  },
];

beforeEach(() => {
  vi.useFakeTimers();
  setPostAction(null);
  syncPagePlugins([collectionsUiPlugin]);
  vi.stubGlobal("fetch", async (_url: string, init: { readonly body: string }) => {
    const call = JSON.parse(init.body) as ActionRequest;
    return new Response(JSON.stringify(await server.run(call)));
  });
  resetPushLaneForTests();
  resetGraphStore();
  useUiStore.setState({ wsStatus: "open", toasts: [] });
  server = otherKb(graph());
  useGraphStore.getState().hydrateFromWire(graph(), 1, "api");
});
afterEach(() => {
  resetPushLaneForTests();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  useUiStore.setState({ wsStatus: "idle", toasts: [] });
});

describe("a place the page files into is never in Trash", () => {
  for (const { name, place, file, oneStep } of PLACES)
    describe(name, () => {
      it.each([
        ["itself", place],
        ["what holds it", BOX],
      ])("with %s in Trash", async (_, goes) => {
        await mutations.deleteNode(goes);
        await told();
        expect(trashRootOf(page(), place)).toBe(goes);
        const above = goes === BOX ? undefined : BOX;
        const before = childrenOf(place).length;

        await file(ROW);
        await told();
        const text = present(page().get(goes), goes).text;
        expect(said()).toEqual([`Restored ${text} from Trash`]);
        expect(childrenOf(place)).toHaveLength(before + 1);
        expect(server.children(place)).toEqual(childrenOf(place));
        expect(trashRootOf(page(), place)).toBeUndefined();
        expect(page().parentOf(goes)).toBe(above);
        expect(server.children(trash)).toEqual([]);

        // It is out of Trash now, so the next one has nothing to say.
        await file(OTHER);
        await told();
        expect(said()).toHaveLength(1);
        expect(childrenOf(place)).toHaveLength(before + 2);

        await mutations.undo();
        await mutations.undo();
        await told();
        expect(childrenOf(place)).toHaveLength(before);
        expect(trashRootOf(page(), place)).toBe(oneStep ? goes : undefined);
        expect(server.children(trash)).toEqual(oneStep ? [goes] : []);
      });
    });

  it("two rows viewed anew in one gesture bring Views back once", async () => {
    await mutations.deleteNode(viewsList);
    await mutations.together(async (writes) => {
      await writes.setFrameView(ROW, CollectionTableView);
      await writes.setFrameView(OTHER, CollectionTableView);
    });
    await told();
    expect(said()).toEqual(["Restored Views from Trash"]);
    expect(childrenOf(viewsList).length).toBeGreaterThanOrEqual(2);
    expect(server.children(viewsList)).toEqual(childrenOf(viewsList));
    await mutations.undo();
    expect(trashRootOf(page(), viewsList)).toBe(viewsList);
  });

  it("what the server brings out for an action of its own is said too", async () => {
    vi.stubGlobal("fetch", () =>
      Promise.resolve(
        Response.json({
          status: "succeeded",
          id: "ext.probe.file",
          output: { restored: [{ id: LIBRARY, text: "Library" }] },
          rev: 1,
        }),
      ),
    );
    await invokeSettled({ id: "ext.probe.file", input: {} });
    expect(said()).toEqual(["Restored Library from Trash"]);
  });

  it("a pin the list in Trash already holds is that pin again, not a second one", async () => {
    await mutations.togglePins([ROW]);
    const pins = childrenOf(pinnedRoot);
    await mutations.deleteNode(pinnedRoot);
    await mutations.togglePins([ROW]);
    await told();
    expect(childrenOf(pinnedRoot)).toEqual(pins);
    expect(server.children(pinnedRoot)).toEqual(pins);
    expect(said()).toEqual(["Restored Pinned from Trash"]);
  });
});
