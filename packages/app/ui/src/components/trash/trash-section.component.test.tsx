/**
 * Trash's row in the sidebar (DESIGN-UI.md → Trash): there while deletes go to
 * it, or while something is in it, named as the node is and open at its page.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { WireNode } from "@kb/contracts";
import { SYSTEM_IDS } from "@kb/model";
import { getPath, navigate, syncUiPlugins } from "@kb/ui-sdk";
import { installDomGlobals, type InstalledDom } from "@kb/ui-test-kit";
import { nodePath } from "@kb/views";
import { mutations } from "@/actions/mutations";
import { Sidebar } from "@/components/sidebar/sidebar";
import { declinedCommands } from "@/lib/commands";
import { useGraphStore } from "@/stores/graph.store";
import { pageCommandContext, runKeyCommand } from "@/stores/page-commands";
import { resetOutlineStore } from "@/test-support/outline-store";
import { outlineUiPlugin } from "@/test-support/outline-plugin";
import { syncPagePlugins } from "@/test-support/page-plugins";
import { withTrash } from "@/test-support/trash-graph";
import { CORE_UI_PLUGINS } from "@/ui-plugins";

const MEMO: WireNode = {
  id: "n.memo",
  text: "Memo",
  order: "x1",
  props: {},
  children: [],
  createdAt: "2026-12-27T00:00:00.000Z",
  updatedAt: "2026-12-27T00:00:00.000Z",
};

/** ⌘K's command to go there, as it stands with the row: offered while there is one. */
const offersCommand = () => {
  const context = pageCommandContext(
    { nodeId: null, nodeIds: [], frameId: null },
    { close: () => {}, openStep: () => {} },
  );
  return !declinedCommands(context).has(SYSTEM_IDS.cmdGoTrash);
};

describe("Trash in the sidebar", () => {
  let dom: InstalledDom;
  let container: HTMLDivElement;
  let root: Root;
  beforeAll(() => {
    dom = installDomGlobals();
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    syncPagePlugins([...CORE_UI_PLUGINS, outlineUiPlugin]);
  });
  afterAll(async () => {
    await act(async () => syncUiPlugins([]));
    dom.restore();
  });
  beforeEach(() => {
    resetOutlineStore();
    act(() => navigate("/"));
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  const open = (on: boolean) => {
    act(() => useGraphStore.getState().hydrateFromWire(withTrash([MEMO], on), 1, "fixtures"));
    act(() => root.render(<Sidebar />));
  };
  const row = () => container.querySelector<HTMLElement>(`[data-drop-node="${SYSTEM_IDS.trash}"]`);

  it("is there where deletes go to it, and opens it", () => {
    open(true);
    expect(row()?.textContent).toBe("Trash");
    expect(row()?.getAttribute("aria-current")).toBeNull();
    act(() => row()?.click());
    expect(getPath()).toBe(nodePath(SYSTEM_IDS.trash));
    expect(row()?.getAttribute("aria-current")).toBe("true");
  });

  it("is where the command goes, as the row does", async () => {
    open(true);
    expect(offersCommand()).toBe(true);
    await act(() => runKeyCommand(SYSTEM_IDS.cmdGoTrash, null));
    expect(getPath()).toBe(nodePath(SYSTEM_IDS.trash));
  });

  it("is there only while something is in it where deletes are final", async () => {
    open(false);
    expect(row()).toBeNull();
    expect(offersCommand()).toBe(false);
    await act(async () => void (await mutations.moveNodes(["n.memo"], { parent: "sys.trash" })));
    expect(row()).not.toBeNull();
    expect(offersCommand()).toBe(true);
    await act(async () => void (await mutations.restoreNode("n.memo")));
    expect(row()).toBeNull();
  });
});
