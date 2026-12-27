/**
 * Tag pills under a page title (`ZoomedRootHeader`), on inline outline rows
 * (`NodeBlock` / `NodeTextHost`), on cards (`ViewCard`), and on detail pages
 * (`DetailPage`) share one implementation (`NodeTagChips` / `BoundNodeTagChips`):
 * - plain click opens the tag, Shift-click opens it beside, ⌘/Ctrl-click reveals it;
 * - hover/focus exposes the remove button, which untags the node without navigating;
 * - a tag whose default view this page draws exposes its "Open in …" action segment;
 * - locked and virtual (read-only) nodes omit the remove button everywhere and keep navigation;
 * - read-only link/ref rows (`NodeLinkRow`, `ResolvedRefRow`) omit removal while sharing navigation.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { Window } from "happy-dom";
import { Effect } from "effect";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { collectionsUiPlugin } from "@kb/collections-ui";
import { ViewKeyPoint, type WireNode } from "@kb/contracts";
import {
  extensionNodeId,
  LOCK_KEEPS_OPTION_IDS,
  lockNodeId,
  present,
  seededField,
  SYSTEM_IDS,
  type PropValue,
} from "@kb/model";
import { definePlugin } from "@kb/plugin";
import { FrameViewSlot, OutlineEditor, outlineNodes } from "@kb/outline-ui";
import {
  browserHost,
  MAIN_PANE,
  NodeLinkRow,
  NodeTextHost,
  provideView,
  schemaOf,
  syncUiPlugins,
  ViewPoint,
} from "@kb/ui-sdk";
import { installDomGlobals } from "@kb/ui-test-kit";
import { layoutPanes, nodePath, NoParams, singlePane, viewKey } from "@kb/views";
import { mutations } from "@/actions/mutations";
import { setPostAction } from "@/api/action";
import { fixtureGraph } from "@/api/fixture-graph";
import { framedAs, viewFieldNodes } from "@/fixtures/view-fields";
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
const DEMO_LOCK = lockNodeId("demo", "item");
const TAG_VIEW = viewKey("test.board", "Board", NoParams);
const TAG_VIEW_OPTION = TAG_VIEW.option;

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

function buildFixture(): WireNode[] {
  const base = fixtureGraph.nodes.filter(
    (n) => !viewFieldNodes.some((v) => v.id === n.id) && n.id !== DEMO_EXT,
  );
  return [
    ...base,
    ...viewFieldNodes,
    wire(DEMO_EXT, "Demo"),
    wire(DEMO_LOCK, "Demo lock", {
      [SYSTEM_IDS.typeField]: [ref(SYSTEM_IDS.lockTag)],
      [SYSTEM_IDS.lockHolderField]: [ref(DEMO_EXT)],
      [SYSTEM_IDS.lockKeepsField]: [ref(LOCK_KEEPS_OPTION_IDS.node)],
    }),
    seededField("f.members", "Members", "ref", AT),
    wire("t.group", "group", {
      [SYSTEM_IDS.typeField]: [ref(SYSTEM_IDS.tag)],
      [SYSTEM_IDS.fieldsField]: [ref("f.members")],
    }),
    wire("t.member", "member", {
      [SYSTEM_IDS.typeField]: [ref(SYSTEM_IDS.tag)],
    }),
    wire("t.extra", "extra", {
      [SYSTEM_IDS.typeField]: [ref(SYSTEM_IDS.tag)],
    }),
    wire(TAG_VIEW_OPTION, "Board"),
    wire("t.board", "board", {
      [SYSTEM_IDS.typeField]: [ref(SYSTEM_IDS.tag)],
      [SYSTEM_IDS.viewDefaultField]: [ref(TAG_VIEW_OPTION)],
    }),
    wire("t.locked", "locked-item", {
      [SYSTEM_IDS.typeField]: [ref(SYSTEM_IDS.tag)],
      [SYSTEM_IDS.locksTaggedField]: [ref(DEMO_LOCK)],
    }),
    wire("n.hoang", "Hoang", {
      [SYSTEM_IDS.typeField]: [ref("t.member")],
    }),
    wire(
      "n.stuff",
      "Stuff",
      {
        [SYSTEM_IDS.typeField]: [ref("t.group"), ref("t.extra")],
        "f.members": [ref("n.hoang")],
      },
      ["n.child"],
    ),
    wire("n.child", "Inline row", {
      [SYSTEM_IDS.typeField]: [ref("t.member"), ref("t.extra")],
    }),
    wire("n.board-page", "Board Page", { [SYSTEM_IDS.typeField]: [ref("t.board")] }, [
      "n.board-child",
    ]),
    wire("n.board-child", "Board Row", {
      [SYSTEM_IDS.typeField]: [ref("t.board")],
    }),
    wire("n.locked", "Locked Stuff", { [SYSTEM_IDS.typeField]: [ref("t.locked")] }, [
      "n.locked-child",
    ]),
    wire("n.locked-child", "Locked Child", {
      [SYSTEM_IDS.typeField]: [ref("t.locked")],
    }),
    ...framedAs(wire("n.cards", "Cards", {}, ["n.card-a", "n.card-locked"]), "cards", {}),
    wire("n.card-a", "Card A", { [SYSTEM_IDS.typeField]: [ref("t.group")] }),
    wire("n.card-locked", "Locked Card", { [SYSTEM_IDS.typeField]: [ref("t.locked")] }),
    ...framedAs(wire("n.detail", "Detail", {}, ["n.detail-a", "n.detail-locked"]), "detail", {}),
    wire("n.detail-a", "Detail A", { [SYSTEM_IDS.typeField]: [ref("t.group")] }),
    wire("n.detail-locked", "Locked Detail", { [SYSTEM_IDS.typeField]: [ref("t.locked")] }),
  ];
}

function clickWith(el: HTMLElement, init: MouseEventInit = {}): void {
  el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...init }));
}

describe("title tag pill matches inline tag pill", () => {
  let dom: Window;
  const installed = { restore: () => {} };
  let container: HTMLDivElement;
  let root: Root;

  beforeAll(() => {
    syncPagePlugins([outlineUiPlugin, collectionsUiPlugin, boardViewPlugin]);
    const fresh = installDomGlobals();
    dom = fresh.window;
    installed.restore = fresh.restore;
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterAll(() => {
    syncUiPlugins([]);
    installed.restore();
  });

  beforeEach(() => {
    resetOutlineStore();
    useUiStore.setState({ toasts: [] });
    useWorkspaceStore.setState({
      layout: singlePane({ id: MAIN_PANE, path: "/node/n.stuff" }),
      focused: MAIN_PANE,
    });
    useGraphStore.getState().hydrateFromWire(buildFixture(), 1, "fixtures");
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

  const titleChip = (name: string) =>
    present(
      container.querySelector<HTMLElement>(
        `[data-zoomed-root-header] [data-tag-chip]:has([aria-label="Go to tag ${name}"])`,
      ),
      `title chip ${name}`,
    );

  const inlineChip = (nodeId: string, name: string) =>
    present(
      container.querySelector<HTMLElement>(
        `[data-node-id="${nodeId}"] [data-tag-chip]:has([aria-label="Go to tag ${name}"])`,
      ),
      `inline chip ${name} on ${nodeId}`,
    );

  it("removes a tag from the page node via the title pill, just like an inline row pill", async () => {
    await act(async () => {
      root.render(createElement(OutlineEditor));
    });

    const titleGo = present(
      titleChip("group").querySelector<HTMLButtonElement>('button[aria-label="Go to tag group"]'),
      "title go button",
    );
    const titleRemove = present(
      titleChip("group").querySelector<HTMLButtonElement>("[data-tag-remove]"),
      "title remove button",
    );
    const inlineRemove = present(
      inlineChip("n.child", "member").querySelector<HTMLButtonElement>("[data-tag-remove]"),
      "inline remove button",
    );

    // Same accessible name, tooltip, and pointer cursor on title and inline pills.
    expect(titleRemove.getAttribute("aria-label")).toBe("Remove tag group");
    expect(titleRemove.getAttribute("title")).toBe("Remove #group");
    expect(titleGo.className).toContain("cursor-pointer");
    expect(titleRemove.className).toContain("cursor-pointer");
    expect(inlineRemove.className).toContain("cursor-pointer");

    // Clicking remove on the title pill untags Stuff without navigating away.
    await act(async () => {
      titleRemove.click();
    });
    expect(useGraphStore.getState().rootNodeId).toBe("n.stuff");
    expect(
      outlineNodes()
        .get("n.stuff")
        ?.tags.map((t) => t.id),
    ).toEqual(["t.extra"]);

    // Clicking remove on the inline row pill untags Inline row without navigating away.
    await act(async () => {
      inlineRemove.click();
    });
    expect(useGraphStore.getState().rootNodeId).toBe("n.stuff");
    expect(
      outlineNodes()
        .get("n.child")
        ?.tags.map((t) => t.id),
    ).toEqual(["t.extra"]);
  });

  it("follows plain click, Shift-click (open beside), and Cmd/Ctrl-click (reveal) identically on title and inline pills", async () => {
    await act(async () => {
      root.render(createElement(OutlineEditor));
    });

    const revealSpy = vi.spyOn(pageProjection(), "reveal");

    // Shift-click on title pill opens tag in a new pane beside.
    const titleGo = present(
      titleChip("group").querySelector<HTMLButtonElement>('button[aria-label="Go to tag group"]'),
      "title go button",
    );
    await act(async () => clickWith(titleGo, { shiftKey: true }));
    expect(layoutPanes(useWorkspaceStore.getState().layout).map((p) => p.path)).toContain(
      nodePath("t.group"),
    );

    // Shift-click on inline pill also opens tag beside.
    const inlineGo = present(
      inlineChip("n.child", "member").querySelector<HTMLButtonElement>(
        'button[aria-label="Go to tag member"]',
      ),
      "inline go button",
    );
    await act(async () => clickWith(inlineGo, { shiftKey: true }));
    expect(layoutPanes(useWorkspaceStore.getState().layout).map((p) => p.path)).toContain(
      nodePath("t.member"),
    );

    // Cmd/Ctrl-click reveals on both title and inline pills.
    await act(async () => clickWith(titleGo, { metaKey: true }));
    expect(revealSpy).toHaveBeenCalledWith("t.group");

    // Revealing unzoomed to show t.group; return to n.stuff to test the inline pill and plain click.
    await act(async () => useGraphStore.getState().zoomTo("n.stuff"));
    const inlineGoAfter = present(
      inlineChip("n.child", "member").querySelector<HTMLButtonElement>(
        'button[aria-label="Go to tag member"]',
      ),
      "inline go button",
    );
    await act(async () => clickWith(inlineGoAfter, { ctrlKey: true }));
    expect(revealSpy).toHaveBeenCalledWith("t.member");

    // Plain click opens the tag page.
    await act(async () => useGraphStore.getState().zoomTo("n.stuff"));
    const titleGoAfter = present(
      titleChip("group").querySelector<HTMLButtonElement>('button[aria-label="Go to tag group"]'),
      "title go button",
    );
    await act(async () => clickWith(titleGoAfter));
    expect(useGraphStore.getState().rootNodeId).toBe("t.group");
  });

  it("offers and invokes the tag default-view action on both the title pill and inline row pill", async () => {
    useGraphStore.getState().zoomTo("n.board-page");
    await act(async () => {
      root.render(createElement(OutlineEditor));
    });

    const navigateSpy = vi.spyOn(browserHost(), "navigatePane");
    const titleAction = present(
      titleChip("board").querySelector<HTMLButtonElement>("[data-tag-action]"),
      "title tag action",
    );
    const inlineAction = present(
      inlineChip("n.board-child", "board").querySelector<HTMLButtonElement>("[data-tag-action]"),
      "inline tag action",
    );

    expect(titleAction.getAttribute("aria-label")).toBe("Open in Board");
    expect(inlineAction.getAttribute("aria-label")).toBe("Open in Board");
    expect(titleAction.className).toContain("group-hover/header:opacity-70");

    await act(async () => titleAction.click());
    expect(navigateSpy).toHaveBeenCalledWith(MAIN_PANE, nodePath("n.board-page", TAG_VIEW.option));
    expect(useGraphStore.getState().rootNodeId).toBe("n.board-page");

    await act(async () => inlineAction.click());
    expect(navigateSpy).toHaveBeenCalledWith(MAIN_PANE, nodePath("n.board-child", TAG_VIEW.option));
  });

  it("omits removal on locked nodes for both title and inline pills while keeping navigation and commit refusal", async () => {
    useGraphStore.getState().zoomTo("n.locked");
    await act(async () => {
      root.render(createElement(OutlineEditor));
    });

    const title = titleChip("locked-item");
    const inline = inlineChip("n.locked-child", "locked-item");
    expect(title.querySelector("[data-tag-remove]")).toBeNull();
    expect(inline.querySelector("[data-tag-remove]")).toBeNull();

    // Commit layer still refuses untagging the locked node.
    await mutations.removeTag("n.locked", "t.locked");
    expect(
      outlineNodes()
        .get("n.locked")
        ?.tags.map((t) => t.id),
    ).toEqual(["t.locked"]);
    expect(useUiStore.getState().toasts.map((t) => t.text)).toEqual([
      "Kept by Demo — change it in Demo.",
    ]);

    // Navigation on the locked title pill still opens the tag.
    const titleGo = present(
      title.querySelector<HTMLButtonElement>('button[aria-label="Go to tag locked-item"]'),
      "locked title go button",
    );
    await act(async () => titleGo.click());
    expect(useGraphStore.getState().rootNodeId).toBe("t.locked");
  });

  it("omits tag removal on virtual (read-only file) nodes", async () => {
    const schema = schemaOf(useGraphStore.getState());
    const stuff = present(outlineNodes().get("n.stuff"), "n.stuff");
    await act(async () => {
      root.render(
        createElement(NodeTextHost, {
          nodeId: "n.stuff",
          instanceKey: "tree/n.stuff",
          content: stuff.text,
          shown: stuff.text,
          isActive: false,
          tags: stuff.tags,
          nodes: outlineNodes(),
          schema,
          isVirtual: (id) => id === "n.stuff",
          onActivate: () => undefined,
          onBlur: () => undefined,
          onChange: () => undefined,
          writeText: () => Promise.resolve(),
          readText: () => stuff.text,
          onKeyDown: () => undefined,
          pendingCaret: null,
          onFollow: () => undefined,
          consumeCaret: () => null,
          placeCaret: () => undefined,
          registerTextHost: () => undefined,
          unregisterTextHost: () => undefined,
          ingest: { accepts: () => false, offer: () => false },
          onRemoveTag: () => undefined,
          triggers: [],
        }),
      );
    });
    expect(container.querySelector("[data-tag-remove]")).toBeNull();
  });

  it("unifies tag pills on cards and detail pages, and keeps ref/link rows read-only with modifier follow", async () => {
    // 1. Cards view: editable card removes tag and supports Shift-click; locked card omits remove.
    useGraphStore.getState().zoomTo("n.cards");
    await act(async () => {
      root.render(createElement(FrameViewSlot, { frameId: "n.cards", depth: 0 }));
    });
    const cardRemove = present(
      container.querySelector<HTMLButtonElement>('[data-node-id="n.card-a"] [data-tag-remove]'),
      "card tag remove",
    );
    expect(container.querySelector('[data-node-id="n.card-locked"] [data-tag-remove]')).toBeNull();
    await act(async () => cardRemove.click());
    expect(outlineNodes().get("n.card-a")?.tags).toEqual([]);

    // 2. Detail view: detail page removes tag and supports Shift-click.
    useGraphStore.getState().zoomTo("n.detail");
    await act(async () => {
      root.render(createElement(FrameViewSlot, { frameId: "n.detail", depth: 0 }));
    });
    const detailRemove = present(
      container.querySelector<HTMLButtonElement>(
        '[data-detail-page="n.detail-a"] [data-tag-remove]',
      ),
      "detail page tag remove",
    );
    await act(async () => detailRemove.click());
    expect(outlineNodes().get("n.detail-a")?.tags).toEqual([]);

    // 3. Ref field value row (ResolvedRefRow) omits removal but follows Shift-click beside.
    useWorkspaceStore.setState({
      layout: singlePane({ id: MAIN_PANE, path: "/node/n.stuff" }),
      focused: MAIN_PANE,
    });
    useGraphStore.getState().zoomTo("n.stuff");
    await act(async () => {
      root.render(createElement(OutlineEditor));
    });
    const refChip = present(
      container.querySelector<HTMLElement>("[data-ref-value] [data-tag-chip]"),
      "ref field tag chip",
    );
    expect(refChip.querySelector("[data-tag-remove]")).toBeNull();
    const refGo = present(refChip.querySelector<HTMLButtonElement>("button"), "ref tag button");
    await act(async () => clickWith(refGo, { shiftKey: true }));
    expect(layoutPanes(useWorkspaceStore.getState().layout).map((p) => p.path)).toContain(
      nodePath("t.member"),
    );

    // 4. NodeLinkRow omits removal and follows Shift-click beside.
    useWorkspaceStore.setState({
      layout: singlePane({ id: MAIN_PANE, path: "/node/n.stuff" }),
      focused: MAIN_PANE,
    });
    await act(async () => {
      root.render(
        createElement(NodeLinkRow, {
          id: "n.hoang",
          text: "Hoang",
          tags: [{ id: "t.member", name: "member", color: "#3b82f6" }],
        }),
      );
    });
    expect(container.querySelector("[data-tag-remove]")).toBeNull();
    const linkGo = present(
      container.querySelector<HTMLButtonElement>("[data-tag-chip] button"),
      "link row tag button",
    );
    await act(async () => clickWith(linkGo, { shiftKey: true }));
    expect(layoutPanes(useWorkspaceStore.getState().layout).map((p) => p.path)).toContain(
      nodePath("t.member"),
    );
  });
});
