/** The outline shows the permission provider’s explanation before writing. */
import { lockRecords } from "@kb/bundled";
import { extensionNodeId } from "@kb/model";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BrowserHostService,
  WriteHelp,
  schemaOfGraph,
  setToastSink,
  syncUiPlugins,
  type BrowserHost,
  type OutlineNode,
} from "@kb/ui-sdk";
import { definePlugin } from "@kb/plugin";
import { testBrowserHost, installDomGlobals, type InstalledDom } from "@kb/ui-test-kit";
import { useOutlineStore } from "./outline.store";
import { carryRow } from "./row-drag";
import { applySelectionAction } from "./selection-actions";

const AT = "2026-12-15T00:00:00.000Z";
const KITTY = extensionNodeId("kitty");

function mkNode(
  id: string,
  text: string,
  props: OutlineNode["props"] = {},
  children: string[] = [],
  parentId: string | null = null,
): OutlineNode {
  return {
    id,
    text,
    parentId,
    children,
    collapsed: false,
    props,
    createdAt: AT,
    updatedAt: AT,
    tags: [],
  };
}

function placedLock(edit?: string): OutlineNode["props"] {
  return {
    [lockRecords.ids.lockField]: [
      {
        t: "str",
        v: JSON.stringify({
          holder: KITTY,
          parts: ["node"],
          ...(edit === undefined ? {} : { edit }),
        }),
      },
    ],
  };
}

describe("outline-ui lock gestures", () => {
  let dom: InstalledDom;
  const open = vi.fn(() => true);
  let invoke: ReturnType<typeof vi.fn>;
  let toast: ReturnType<typeof vi.fn<(msg: string, kind: "error" | "info") => void>>;
  let deleteNode: ReturnType<typeof vi.fn>;
  let updateNodeContent: ReturnType<typeof vi.fn>;
  let indentNodes: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    dom = installDomGlobals();
    open.mockClear();
    invoke = vi.fn().mockResolvedValue({ status: "succeeded", id: "ext.kitty.edit", output: null });
    toast = vi.fn<(msg: string, kind: "error" | "info") => void>();
    setToastSink((msg, kind) => toast(msg, kind));
    deleteNode = vi.fn().mockResolvedValue(undefined);
    updateNodeContent = vi.fn().mockResolvedValue(undefined);
    indentNodes = vi.fn().mockResolvedValue(undefined);

    const nodes = new Map<string, OutlineNode>(
      [
        mkNode(KITTY, "Kitty"),
        mkNode("n.parent", "Parent", {}, ["n.exp", "n.plain"]),
        mkNode("n.exp", "Coffee 5 EUR", placedLock("ext.kitty.edit"), [], "n.parent"),
        mkNode("n.plain", "Plain locked", placedLock(), [], "n.parent"),
      ].map((n) => [n.id, n]),
    );
    const schema = schemaOfGraph(nodes);
    const host = {
      rules: testBrowserHost().rules,
      graph: {
        state: () => ({
          nodes,
          wireNodes: [...nodes.values()],
          index: null,
          pageScope: null,
          scopeMembers: null,
        }),
      },
      schema: () => schema,
      invoke,
      toast,
      writes: {
        deleteNode,
        updateNodeContent,
        indentNodes,
        outdentNodes: vi.fn(),
        moveNodesUp: vi.fn(),
        moveNodesDown: vi.fn(),
        together: async <T>(fn: (w: unknown) => Promise<T>) => fn(host.writes),
      },
    } as unknown as BrowserHost;

    syncUiPlugins([
      definePlugin({
        name: "help",
        apply: (ctx) => ctx.provide(WriteHelp, { open, mark: () => null, words: () => undefined }),
      }),
      definePlugin({
        name: "test-host",
        apply: (ctx) => ctx.provide(BrowserHostService, host),
      }),
    ]);
    useOutlineStore.getState().selectNode("n.exp", "tree/n.parent/n.exp");
  });

  afterEach(() => {
    setToastSink(() => {});
    syncUiPlugins([
      definePlugin({
        name: "help",
        apply: (ctx) => ctx.provide(WriteHelp, { open, mark: () => null, words: () => undefined }),
      }),
    ]);
    dom.restore();
    vi.restoreAllMocks();
  });

  it("opens the explanation on Enter or typing, even if the family declares an edit", () => {
    applySelectionAction({ type: "edit", nodeId: "n.exp", instanceKey: "tree/n.parent/n.exp" });
    expect(invoke).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledTimes(1);
    expect(updateNodeContent).not.toHaveBeenCalled();

    open.mockClear();
    applySelectionAction({
      type: "append",
      nodeId: "n.exp",
      instanceKey: "tree/n.parent/n.exp",
      char: "a",
    });
    expect(invoke).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledTimes(1);
    expect(updateNodeContent).not.toHaveBeenCalled();

    open.mockClear();
    useOutlineStore.getState().selectNode("n.plain", "tree/n.parent/n.plain");
    applySelectionAction({
      type: "append",
      nodeId: "n.plain",
      instanceKey: "tree/n.parent/n.plain",
      char: "z",
    });
    expect(invoke).not.toHaveBeenCalled();
    expect(updateNodeContent).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledTimes(1);
    expect(toast).not.toHaveBeenCalled();
  });

  it("disables delete, move and bullet drag on locked rows before the write", () => {
    applySelectionAction({ type: "delete", nodeId: "n.exp", instanceKey: "tree/n.parent/n.exp" });
    expect(deleteNode).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();

    applySelectionAction({ type: "indent", nodeId: "n.exp" });
    expect(indentNodes).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledTimes(2);

    const addListener = vi.spyOn(dom.window, "addEventListener");
    carryRow(
      { pointerId: 1, kind: "mouse", x: 10, y: 10, element: document.body },
      "n.exp",
      "tree/n.parent/n.exp",
    );
    expect(addListener).not.toHaveBeenCalledWith("pointermove", expect.any(Function));
  });
});
