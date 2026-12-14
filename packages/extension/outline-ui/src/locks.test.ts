/**
 * Outline-ui lock gestures:
 * - Enter (`edit`) and typing (`append`) on a selected locked row invoke
 *   `lock.edit` with `{ id }` when declared, else toast the reason without
 *   mutating the node;
 * - Backspace/Delete (`delete`) and move actions (`indent`, `moveUp`) are
 *   disabled ahead of the write (no mutation, no toast);
 * - dragging a locked row's bullet (`pressRowBullet`) starts no drag.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LOCK_KEEPS_OPTION_IDS,
  SYSTEM_IDS,
  extensionNodeId,
  lockNodeId,
  type LockAspect,
} from "@kb/model";
import {
  BrowserHostService,
  schemaOfGraph,
  setToastSink,
  syncUiPlugins,
  type BrowserHost,
  type OutlineNode,
} from "@kb/ui-sdk";
import { definePlugin } from "@kb/plugin";
import { installDomGlobals, type InstalledDom } from "@kb/ui-test-kit";
import { useOutlineStore } from "./outline.store";
import { pressRowBullet } from "./row-drag";
import { applySelectionAction } from "./selection-actions";

const AT = "2026-12-15T00:00:00.000Z";
const KITTY = extensionNodeId("kitty");
const LOCK_WITH_EDIT = lockNodeId("kitty", "expense");
const LOCK_NO_EDIT = lockNodeId("kitty", "plain");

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

function mkLock(id: string, keeps: readonly LockAspect[], edit?: string): OutlineNode {
  return mkNode(id, id, {
    [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.lockTag }],
    [SYSTEM_IDS.lockHolderField]: [{ t: "ref", v: KITTY }],
    [SYSTEM_IDS.lockKeepsField]: keeps.map((a) => ({ t: "ref", v: LOCK_KEEPS_OPTION_IDS[a] })),
    ...(edit === undefined ? {} : { [SYSTEM_IDS.lockEditField]: [{ t: "str", v: edit }] }),
  });
}

describe("outline-ui lock gestures", () => {
  let dom: InstalledDom;
  let invoke: ReturnType<typeof vi.fn>;
  let toast: ReturnType<typeof vi.fn<(msg: string, kind: "error" | "info") => void>>;
  let deleteNode: ReturnType<typeof vi.fn>;
  let updateNodeContent: ReturnType<typeof vi.fn>;
  let indentNodes: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    dom = installDomGlobals();
    invoke = vi.fn().mockResolvedValue({ status: "succeeded", id: "ext.kitty.edit", output: null });
    toast = vi.fn<(msg: string, kind: "error" | "info") => void>();
    setToastSink((msg, kind) => toast(msg, kind));
    deleteNode = vi.fn().mockResolvedValue(undefined);
    updateNodeContent = vi.fn().mockResolvedValue(undefined);
    indentNodes = vi.fn().mockResolvedValue(undefined);

    const nodes = new Map<string, OutlineNode>(
      [
        mkNode(KITTY, "Kitty"),
        mkLock(LOCK_WITH_EDIT, ["node"], "ext.kitty.edit"),
        mkLock(LOCK_NO_EDIT, ["node"]),
        mkNode("n.parent", "Parent", {}, ["n.exp", "n.plain"]),
        mkNode(
          "n.exp",
          "Coffee 5 EUR",
          { [SYSTEM_IDS.locksField]: [{ t: "ref", v: LOCK_WITH_EDIT }] },
          [],
          "n.parent",
        ),
        mkNode(
          "n.plain",
          "Plain locked",
          { [SYSTEM_IDS.locksField]: [{ t: "ref", v: LOCK_NO_EDIT }] },
          [],
          "n.parent",
        ),
      ].map((n) => [n.id, n]),
    );
    const schema = schemaOfGraph(nodes);
    const host = {
      graph: {
        state: () => ({
          nodes,
          wireNodes: [...nodes.values()],
          index: null,
          ontologyId: null,
          ontologyMembers: null,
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
        name: "test-host",
        apply: (ctx) => ctx.provide(BrowserHostService, host),
      }),
    ]);
    useOutlineStore.getState().selectNode("n.exp", "tree/n.parent/n.exp");
  });

  afterEach(() => {
    setToastSink(() => {});
    syncUiPlugins([]);
    dom.restore();
    vi.restoreAllMocks();
  });

  it("invokes lock.edit on Enter or typing when declared, else shows reason without writing", () => {
    applySelectionAction({ type: "edit", nodeId: "n.exp", instanceKey: "tree/n.parent/n.exp" });
    expect(invoke).toHaveBeenCalledWith("ext.kitty.edit", { id: "n.exp" });
    expect(updateNodeContent).not.toHaveBeenCalled();

    invoke.mockClear();
    applySelectionAction({
      type: "append",
      nodeId: "n.exp",
      instanceKey: "tree/n.parent/n.exp",
      char: "a",
    });
    expect(invoke).toHaveBeenCalledWith("ext.kitty.edit", { id: "n.exp" });
    expect(updateNodeContent).not.toHaveBeenCalled();

    invoke.mockClear();
    useOutlineStore.getState().selectNode("n.plain", "tree/n.parent/n.plain");
    applySelectionAction({
      type: "append",
      nodeId: "n.plain",
      instanceKey: "tree/n.parent/n.plain",
      char: "z",
    });
    expect(invoke).not.toHaveBeenCalled();
    expect(updateNodeContent).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith("Kept by Kitty — change it in Kitty.", "info");
  });

  it("disables delete, move and bullet drag on locked rows before the write", () => {
    applySelectionAction({ type: "delete", nodeId: "n.exp", instanceKey: "tree/n.parent/n.exp" });
    expect(deleteNode).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();

    applySelectionAction({ type: "indent", nodeId: "n.exp" });
    expect(indentNodes).not.toHaveBeenCalled();

    const addListener = vi.spyOn(dom.window, "addEventListener");
    pressRowBullet(
      {
        button: 0,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        clientX: 10,
        clientY: 10,
        pointerType: "mouse",
      } as React.PointerEvent<HTMLElement>,
      "n.exp",
      "tree/n.parent/n.exp",
    );
    expect(addListener).not.toHaveBeenCalledWith("pointermove", expect.any(Function));
  });
});
