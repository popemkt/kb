/**
 * Shared tag-pill wiring across title (`ZoomedRootHeader`), inline rows
 * (`NodeTextHost`), Cards, Detail, ref fields, and link rows. Real browser
 * hit-testing, quick-press safety, Tab order, undo, touch, and protected server
 * writes live in `packages/test-support/render-tests/tests-render/tag-pill.e2e.ts`.
 */
import { ViewKeyPoint, type WireNode } from "@kb/contracts";
import { encodeLockDeclaration, LOCK_IDS } from "@kb/locks";
import { extensionNodeId, present, seededField, SYSTEM_IDS, type PropValue } from "@kb/model";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { Window } from "happy-dom";
import { Effect } from "effect";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bundledSeed } from "@kb/bundled";
import { collectionsUiPlugin } from "@kb/collections-ui";
import { definePlugin } from "@kb/plugin";
import { FrameViewSlot, OutlineEditor, outlineNodes } from "@kb/outline-ui";
import {
  browserHost,
  MAIN_PANE,
  NodeLinkRow,
  provideView,
  syncUiPlugins,
  ViewPoint,
} from "@kb/ui-sdk";
import { installDomGlobals } from "@kb/ui-test-kit";
import { layoutPanes, nodePath, NoParams, singlePane, viewKey } from "@kb/views";
import { mutations } from "@/actions/mutations";
import { setPostAction } from "@/api/action";
import { framedAs } from "@/fixtures/view-fields";
import { resetPushLaneForTests } from "@/session/runtime";
import { pageProjection, useGraphStore } from "@/stores/graph.store";
import { useUiStore } from "@/stores/ui.store";
import { useWorkspaceStore } from "@/stores/workspace.store";
import { outlineUiPlugin } from "@/test-support/outline-plugin";
import { resetOutlineStore } from "@/test-support/outline-store";
import { syncPagePlugins } from "@/test-support/page-plugins";

const AT = "2026-12-27T00:00:00.000Z";
const ref = (v: string): PropValue => ({ t: "ref", v });
const wire = (
  id: string,
  text: string,
  props: WireNode["props"] = {},
  children: string[] = [],
): WireNode => ({ id, text, props, children, createdAt: AT, updatedAt: AT });

const DEMO_EXT = extensionNodeId("demo");
const LOCKED_TAG = "sys.tag.demo.locked";
const TAG_VIEW = viewKey("test.board", "Board", NoParams);

const boardViewPlugin = definePlugin({
  name: "test-board-view",
  apply: (ctx) =>
    Effect.all(
      [
        ctx.contribute(ViewKeyPoint, { id: "board", value: { key: TAG_VIEW } }),
        ctx.contribute(
          ViewPoint,
          provideView(TAG_VIEW, {
            placements: ["page"],
            sample: {},
            Component: () => createElement("div", { "data-test-board": true }),
          }),
        ),
      ],
      { discard: true },
    ),
});

function fixture(): WireNode[] {
  const seeded = bundledSeed(AT).map((node) =>
    node.id === SYSTEM_IDS.extensionsRoot
      ? { ...node, children: [...node.children, DEMO_EXT] }
      : node,
  );
  return [
    ...seeded,
    wire(DEMO_EXT, "Demo", {
      [LOCK_IDS.extensionLocksField]: [
        {
          t: "str",
          v: encodeLockDeclaration({ tags: { [LOCKED_TAG]: { parts: ["node"] } } }),
        },
      ],
    }),
    seededField("f.members", "Members", "ref", AT),
    wire("t.group", "group", {
      [SYSTEM_IDS.typeField]: [ref(SYSTEM_IDS.tag)],
      [SYSTEM_IDS.fieldsField]: [ref("f.members")],
    }),
    wire("t.member", "member", { [SYSTEM_IDS.typeField]: [ref(SYSTEM_IDS.tag)] }),
    wire(TAG_VIEW.option, "Board"),
    wire("t.board", "board", {
      [SYSTEM_IDS.typeField]: [ref(SYSTEM_IDS.tag)],
      [SYSTEM_IDS.viewDefaultField]: [ref(TAG_VIEW.option)],
    }),
    wire(LOCKED_TAG, "locked-item", {
      [SYSTEM_IDS.typeField]: [ref(SYSTEM_IDS.tag)],
    }),
    wire("n.hoang", "Hoang", { [SYSTEM_IDS.typeField]: [ref("t.member")] }),
    wire(
      "n.stuff",
      "Stuff",
      {
        [SYSTEM_IDS.typeField]: [ref("t.group"), ref("t.board")],
        "f.members": [ref("n.hoang")],
      },
      ["n.child"],
    ),
    wire("n.child", "Inline row", { [SYSTEM_IDS.typeField]: [ref("t.member"), ref("t.board")] }),
    wire("n.locked", "Locked Stuff", { [SYSTEM_IDS.typeField]: [ref(LOCKED_TAG)] }, [
      "n.locked-child",
    ]),
    wire("n.locked-child", "Locked Child", { [SYSTEM_IDS.typeField]: [ref(LOCKED_TAG)] }),
    ...framedAs(wire("n.cards", "Cards", {}, ["n.card-a", "n.card-locked"]), "cards"),
    wire("n.card-a", "Card A", { [SYSTEM_IDS.typeField]: [ref("t.group")] }),
    wire("n.card-locked", "Locked Card", { [SYSTEM_IDS.typeField]: [ref(LOCKED_TAG)] }),
    ...framedAs(wire("n.detail", "Detail", {}, ["n.detail-a", "n.detail-locked"]), "detail"),
    wire("n.detail-a", "Detail A", { [SYSTEM_IDS.typeField]: [ref("t.group")] }),
    wire("n.detail-locked", "Locked Detail", { [SYSTEM_IDS.typeField]: [ref(LOCKED_TAG)] }),
  ];
}

const click = (el: HTMLElement, init: MouseEventInit = {}) =>
  el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...init }));

const panePaths = () => layoutPanes(useWorkspaceStore.getState().layout).map((p) => p.path);

const noop = () => {};

describe("shared tag pills across surfaces", () => {
  let dom: Window;
  let restore = noop;
  let container: HTMLDivElement;
  let root: Root;

  beforeAll(() => {
    syncPagePlugins([outlineUiPlugin, collectionsUiPlugin, boardViewPlugin]);
    const installed = installDomGlobals();
    dom = installed.window;
    restore = installed.restore;
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterAll(() => {
    syncUiPlugins([]);
    restore();
  });

  beforeEach(() => {
    resetOutlineStore();
    useUiStore.setState({ toasts: [] });
    useWorkspaceStore.setState({
      layout: singlePane({ id: MAIN_PANE, path: "/node/n.stuff" }),
      focused: MAIN_PANE,
    });
    useGraphStore.getState().hydrateFromWire(fixture(), 1, "fixtures");
    useGraphStore.getState().zoomTo("n.stuff");
    resetPushLaneForTests();
    setPostAction(null);
    container = dom.document.createElement("div") as unknown as HTMLDivElement;
    dom.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  const q = (sel: string) => present(container.querySelector<HTMLElement>(sel), sel);

  it("matches follow modifiers, tag-view action, and removal across title and inline pills", async () => {
    await act(async () => root.render(createElement(OutlineEditor)));
    const revealSpy = vi.spyOn(pageProjection(), "reveal");
    const navigateSpy = vi.spyOn(browserHost(), "navigatePane");

    // Shift opens beside and Meta/Ctrl reveals on both title and inline pills.
    await act(async () =>
      click(q('[data-zoomed-root-header] [aria-label="Go to tag group"]'), { shiftKey: true }),
    );
    await act(async () =>
      click(q('[data-node-id="n.child"] [aria-label="Go to tag member"]'), { shiftKey: true }),
    );
    expect(panePaths()).toEqual(
      expect.arrayContaining([nodePath("t.group"), nodePath("t.member")]),
    );

    await act(async () =>
      click(q('[data-zoomed-root-header] [aria-label="Go to tag group"]'), { metaKey: true }),
    );
    expect(revealSpy).toHaveBeenCalledWith("t.group");
    await act(async () => useGraphStore.getState().zoomTo("n.stuff"));
    await act(async () =>
      click(q('[data-node-id="n.child"] [aria-label="Go to tag member"]'), { ctrlKey: true }),
    );
    expect(revealSpy).toHaveBeenCalledWith("t.member");

    // Default-view action segment works on both title and inline pills.
    await act(async () => useGraphStore.getState().zoomTo("n.stuff"));
    await act(async () => q("[data-zoomed-root-header] [data-tag-action]").click());
    expect(navigateSpy).toHaveBeenCalledWith(MAIN_PANE, nodePath("n.stuff", TAG_VIEW.option));
    await act(async () => q('[data-node-id="n.child"] [data-tag-action]').click());
    expect(navigateSpy).toHaveBeenCalledWith(MAIN_PANE, nodePath("n.child", TAG_VIEW.option));

    // Remove untags without navigating away; plain click opens the tag.
    await act(async () => q('[data-zoomed-root-header] [aria-label="Remove tag group"]').click());
    await act(async () => q('[data-node-id="n.child"] [aria-label="Remove tag member"]').click());
    expect(
      outlineNodes()
        .get("n.stuff")
        ?.tags.map((t) => t.id),
    ).toEqual(["t.board"]);
    expect(
      outlineNodes()
        .get("n.child")
        ?.tags.map((t) => t.id),
    ).toEqual(["t.board"]);
    expect(useGraphStore.getState().rootNodeId).toBe("n.stuff");

    await act(async () => click(q('[data-zoomed-root-header] [aria-label="Go to tag board"]')));
    expect(useGraphStore.getState().rootNodeId).toBe("t.board");
  });

  it("omits removal on locked, system-field protected, and virtual nodes while keeping navigation", async () => {
    // 1. Locked node (title + inline) omits Remove, keeps commit refusal and navigation.
    useGraphStore.getState().zoomTo("n.locked");
    await act(async () => root.render(createElement(OutlineEditor)));
    expect(container.querySelector("[data-zoomed-root-header] [data-tag-remove]")).toBeNull();
    expect(container.querySelector('[data-node-id="n.locked-child"] [data-tag-remove]')).toBeNull();
    await mutations.removeTag("n.locked", LOCKED_TAG);
    expect(
      outlineNodes()
        .get("n.locked")
        ?.tags.map((t) => t.id),
    ).toEqual([LOCKED_TAG]);
    expect(useUiStore.getState().toasts.map((t) => t.text)).toEqual(["Demo keeps this row."]);

    // 2. System-field protected node (`isWritableField` closed on `sys.f.type`) omits Remove.
    await act(async () => useGraphStore.getState().zoomTo("sys.gallery.source.openverse"));
    expect(container.querySelector("[data-zoomed-root-header] [data-tag-chip]")).not.toBeNull();
    expect(container.querySelector("[data-zoomed-root-header] [data-tag-remove]")).toBeNull();
    await act(async () => click(q("[data-zoomed-root-header] [data-tag-chip] button")));
    expect(useGraphStore.getState().rootNodeId).not.toBe("sys.gallery.source.openverse");

    // 3. Virtual node omits Remove on both title and inline surfaces.
    const index = present(useGraphStore.getState().index, "graph index");
    vi.spyOn(index, "isVirtual").mockImplementation((id) => id === "n.stuff" || id === "n.child");
    await act(async () => useGraphStore.getState().zoomTo("n.stuff"));
    expect(container.querySelector("[data-zoomed-root-header] [data-tag-remove]")).toBeNull();
    expect(container.querySelector('[data-node-id="n.child"] [data-tag-remove]')).toBeNull();
    for (const at of ["[data-zoomed-root-header]", '[data-node-id="n.child"]'])
      expect(q(at + " [data-read-only]").getAttribute("aria-label")).toContain(
        "Read from its source file",
      );
  });

  it("wires cards pills for Shift-click navigation, removal, and lock gating", async () => {
    useGraphStore.getState().zoomTo("n.cards");
    await act(async () =>
      root.render(createElement(FrameViewSlot, { frameId: "n.cards", depth: 0 })),
    );
    expect(container.querySelector('[data-node-id="n.card-locked"] [data-tag-remove]')).toBeNull();
    await act(async () =>
      click(q('[data-node-id="n.card-a"] [aria-label="Go to tag group"]'), { shiftKey: true }),
    );
    expect(panePaths()).toContain(nodePath("t.group"));
    await act(async () => q('[data-node-id="n.card-a"] [data-tag-remove]').click());
    expect(outlineNodes().get("n.card-a")?.tags).toEqual([]);
  });

  it("wires detail page pills for Shift-click navigation, removal, and lock gating", async () => {
    useGraphStore.getState().zoomTo("n.detail");
    await act(async () =>
      root.render(createElement(FrameViewSlot, { frameId: "n.detail", depth: 0 })),
    );
    await act(async () =>
      click(q('[data-detail-page="n.detail-a"] [aria-label="Go to tag group"]'), {
        shiftKey: true,
      }),
    );
    expect(panePaths()).toContain(nodePath("t.group"));
    await act(async () => q('[data-detail-page="n.detail-a"] [data-tag-remove]').click());
    expect(outlineNodes().get("n.detail-a")?.tags).toEqual([]);
  });

  it("keeps reference field value pills read-only with modifier follow", async () => {
    await act(async () => root.render(createElement(OutlineEditor)));
    const refChip = q("[data-ref-value] [data-tag-chip]");
    expect(refChip.querySelector("[data-tag-remove]")).toBeNull();
    await act(async () => click(q("[data-ref-value] [data-tag-chip] button"), { shiftKey: true }));
    expect(panePaths()).toContain(nodePath("t.member"));
  });

  it("keeps NodeLinkRow pills read-only with modifier follow", async () => {
    await act(async () =>
      root.render(
        createElement(NodeLinkRow, {
          id: "n.hoang",
          text: "Hoang",
          tags: [{ id: "t.member", name: "member", state: "live", color: "#3b82f6" }],
        }),
      ),
    );
    expect(container.querySelector("[data-tag-remove]")).toBeNull();
    await act(async () => click(q("[data-tag-chip] button"), { shiftKey: true }));
    expect(panePaths()).toContain(nodePath("t.member"));
  });
});
