/**
 * Bullet paint, and what a reference row's bullet does when you click it.
 *
 * Two owner-reported defects live here:
 *
 *  - **A node's tag colors are a list, not a scalar.** Every call site used to
 *    reduce them with `tags[0]?.color`, so a node carrying three tags painted
 *    one. Tana divides the bullet equally from the center instead; the filled
 *    surfaces now carry every tag color as equal conic wedges, and the one-tag
 *    and zero-tag renders are pinned below so the common case cannot drift.
 *
 *  - **A reference row's bullet must behave like any other row's.** Plain click
 *    toggles, modifier click focuses. It used to force a zoom, which made a
 *    query result impossible to expand in place.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { Window } from "happy-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { present, SYSTEM_IDS } from "@kb/model";
import { stubOutlineNode } from "@/catalog/fixtures";
import { fixtureGraph } from "@/api/fixture-graph";
import {
  Bullet,
  BULLET_GEOMETRY,
  BULLET_QUERY_ICON,
  bulletRingDash,
  queryIconPath,
  outlineInstanceKey,
  projectedRowKey,
  WORKSPACE_ROOT_ID,
  type OutlineNode,
  type TagBadge,
  commandKey,
} from "@kb/ui-sdk";
import { useGraphStore } from "@/stores/graph.store";
import { useUiStore } from "@/stores/ui.store";
import { resetOutlineStore, rowClosed } from "@/test-support/outline-store";
import { NodeBlock, outlineNodes, useOutlineStore } from "@kb/outline-ui";

const RED = "#ef4444";
const GREEN = "#22c55e";
const BLUE = "#3b82f6";

function tag(id: string, color: string): TagBadge {
  return { id, name: id, state: "live", color };
}

function bulletHtml(node: OutlineNode, isRef = false): string {
  return renderToStaticMarkup(createElement(Bullet, { node, isRef, onClick: () => undefined }));
}

describe("bullet paint (a node's tag colors)", () => {
  it("divides the filled surfaces into equal wedges for three tags", () => {
    const node = stubOutlineNode({
      id: "n.multi",
      text: "Three supertags",
      tags: [tag("t.a", RED), tag("t.b", GREEN), tag("t.c", BLUE)],
    });

    const html = bulletHtml(node);
    // The dot is the surface that always carries the color.
    expect(html).toContain(
      `background:conic-gradient(from 0deg, ${RED} 0% 33.333%,` +
        ` ${GREEN} 33.333% 66.667%, ${BLUE} 66.667% 100%)`,
    );
    // Every tag color reaches the bullet — not just the first.
    for (const color of [RED, GREEN, BLUE]) expect(html).toContain(color);
  });

  it("divides the collapsed halo too, at the halo's own tint", () => {
    const node = stubOutlineNode({
      id: "n.multi",
      text: "Three supertags",
      children: ["c1", "c2"],
      collapsed: true,
      tags: [tag("t.a", RED), tag("t.b", GREEN), tag("t.c", BLUE)],
    });

    const html = bulletHtml(node);
    expect(html).toContain("data-bullet-halo");
    expect(html).toContain(
      "background:conic-gradient(from 0deg," +
        ` color-mix(in oklab, ${RED} 12.5%, transparent) 0% 33.333%,` +
        ` color-mix(in oklab, ${GREEN} 12.5%, transparent) 33.333% 66.667%,` +
        ` color-mix(in oklab, ${BLUE} 12.5%, transparent) 66.667% 100%)`,
    );
  });

  it("a reference row's dot divides inside the dashed ring", () => {
    const node = stubOutlineNode({
      id: "n.multi",
      text: "Three supertags",
      tags: [tag("t.a", RED), tag("t.b", GREEN), tag("t.c", BLUE)],
    });

    const html = bulletHtml(node, true);
    expect(html).toContain("data-bullet-ref-ring");
    expect(html).toContain("conic-gradient");
    for (const color of [RED, GREEN, BLUE]) expect(html).toContain(color);
  });

  it("two tags that resolve to one color stay a single solid fill", () => {
    const node = stubOutlineNode({
      id: "n.dup",
      text: "Same color twice",
      tags: [tag("t.a", RED), tag("t.b", RED)],
    });

    expect(bulletHtml(node)).not.toContain("conic-gradient");
  });

  // --- the common cases, pinned unchanged -------------------------------

  it("one tag paints exactly the solid color it always has", () => {
    const html = bulletHtml(
      stubOutlineNode({
        id: "n.one",
        text: "One supertag",
        tags: [tag("t.a", RED)],
      }),
    );
    expect(html).not.toContain("conic-gradient");
    expect(html).toContain(`background:${RED}`);
    expect(html).not.toContain("var(--foreground) 40%");
  });

  it("one tag still tints the collapsed halo at 12.5%, nothing more", () => {
    const html = bulletHtml(
      stubOutlineNode({
        id: "n.one",
        text: "One supertag",
        children: ["c1"],
        collapsed: true,
        tags: [tag("t.a", RED)],
      }),
    );
    expect(html).not.toContain("conic-gradient");
    expect(html).toContain(`color-mix(in oklab, ${RED} 12.5%, transparent)`);
  });

  it("no tags keeps the foreground fallback, and no tag colour", () => {
    const html = bulletHtml(stubOutlineNode({ id: "n.bare", text: "Bare" }));
    expect(html).toContain("background:color-mix(in oklab, var(--foreground) 40%, transparent)");
    expect(html).not.toContain("conic-gradient");
  });

  // --- the hex-alpha assumption ----------------------------------------

  it("tints a named tag color instead of concatenating hex digits", () => {
    // tagColorOf returns an explicit sys.f.color prop verbatim, so the
    // value reaching the bullet need not be a 6-digit hex. `"red" + "20"` is
    // not a color.
    const html = bulletHtml(
      stubOutlineNode({
        id: "n.named",
        text: "Named color",
        children: ["c1"],
        collapsed: true,
        tags: [tag("t.a", "red")],
      }),
    );
    expect(html).toContain("data-bullet-halo");
    expect(html).not.toContain("red20");
    expect(html).toContain("color-mix(in oklab, red 12.5%, transparent)");
  });

  it("tints the dashed ref ring stroke the same way", () => {
    const html = bulletHtml(
      stubOutlineNode({
        id: "n.named",
        text: "Named color",
        tags: [tag("t.a", "red")],
      }),
      true,
    );
    expect(html).toContain("data-bullet-ref-ring");
    expect(html).not.toContain("red40");
    expect(html).toContain("color:color-mix(in oklab, red 25%, transparent)");
  });

  // --- surfaces that cannot be divided ----------------------------------

  it("a glyph bullet takes the first tag color — a # cannot be a pie", () => {
    const html = bulletHtml(
      stubOutlineNode({
        id: "tag.x",
        text: "x",
        props: { [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }] },
        tags: [tag("t.a", RED), tag("t.b", GREEN)],
      }),
    );
    expect(html).toContain('data-bullet-kind="tag"');
    expect(html).toContain(`color:${RED}`);
    expect(html).not.toContain("conic-gradient");
  });
});

/** The bullet's markup, read back as a document. */
function bulletDoc(node: OutlineNode, isRef = false): Document {
  const doc = new Window().document;
  doc.body.innerHTML = bulletHtml(node, isRef);
  return doc as unknown as Document;
}

const px = (value: number) => `${value}px`;

// The graph's bullet shaders take the same numbers (`@kb/graph-ui`\'s `bullet-gpu`), so the
// outline and the graph draw one bullet.
describe("the outline's bullet draws the one description (lib/bullet-mode)", () => {
  it("a collapsed parent: the halo at the stated inset, the parent dot at its size", () => {
    const doc = bulletDoc(
      stubOutlineNode({ id: "n.p", text: "p", children: ["c1"], collapsed: true }),
    );
    const halo = doc.querySelector<HTMLElement>("[data-bullet-halo]");
    expect(halo?.style.inset).toBe(px(BULLET_GEOMETRY.haloInset));
    const dot = doc.querySelector<HTMLElement>("[data-bullet-dot]");
    expect(dot?.style.width).toBe(px(BULLET_GEOMETRY.dot.parent));
  });

  it("a reference ring: its circle, stroke and dashes are the description's", () => {
    const doc = bulletDoc(stubOutlineNode({ id: "n.r", text: "r" }), true);
    const ring = doc.querySelector("[data-bullet-ref-ring] circle");
    const dash = bulletRingDash();
    expect(Number(ring?.getAttribute("r"))).toBe(dash.radius);
    expect(Number(ring?.getAttribute("stroke-width"))).toBe(BULLET_GEOMETRY.ring.stroke);
    expect(ring?.getAttribute("stroke-dasharray")).toBe(`${dash.dash} ${dash.gap}`);
    const box = doc.querySelector<HTMLElement>("[data-bullet-ref-ring]");
    expect(box?.style.width).toBe(px(BULLET_GEOMETRY.ring.size));
    const dot = doc.querySelector<HTMLElement>("[data-bullet-dot]");
    expect(dot?.style.width).toBe(px(BULLET_GEOMETRY.dot.leaf));
  });

  it("a query node: the magnifier's path and stroke, in the icon's box", () => {
    const doc = bulletDoc(
      stubOutlineNode({
        id: "n.q",
        text: "q",
        props: { [SYSTEM_IDS.queryField]: [{ t: "str", v: "[]" }] },
      }),
    );
    const svg = doc.querySelector("[data-bullet-query]");
    expect(Number(svg?.getAttribute("width"))).toBe(BULLET_GEOMETRY.icon);
    expect(svg?.getAttribute("viewBox")).toBe(
      `0 0 ${BULLET_QUERY_ICON.viewBox} ${BULLET_QUERY_ICON.viewBox}`,
    );
    const path = svg?.querySelector("path");
    expect(path?.getAttribute("d")).toBe(queryIconPath());
    expect(Number(path?.getAttribute("stroke-width"))).toBe(BULLET_QUERY_ICON.stroke);
    expect(path?.getAttribute("stroke-linecap")).toBe("round");
  });
});

function seedRefRow() {
  resetOutlineStore();
  useGraphStore.getState().hydrateFromWire(fixtureGraph.nodes, fixtureGraph.rev, "fixtures");
}

/** Dispatch `event` on `bullet`, inside `act`. */
const fire = (bullet: HTMLElement, event: Event) => act(() => void bullet.dispatchEvent(event));

/** n.root-a drawn as a row of the outline's tree, which has a place a drag can leave. */
const treeKey = () => outlineInstanceKey("n.root-a", outlineNodes());

/** Whether the node menu is open on the reference row's node. */
const isOpenOnRow = () =>
  useUiStore.getState().nodePaletteOpen && useOutlineStore.getState().selectedNodeId === "n.root-a";

describe("reference-row bullet click parity", () => {
  let dom: Window;
  let container: HTMLDivElement;
  let root: Root;

  const refKey = projectedRowKey("n.q1", "n.root-a");

  beforeAll(() => {
    dom = new Window();
    const g = globalThis as Record<string, unknown>;
    g.window = dom;
    g.document = dom.document;
    g.HTMLElement = dom.HTMLElement;
    g.KeyboardEvent = dom.KeyboardEvent;
    g.MouseEvent = dom.MouseEvent;
    g.Node = dom.Node;
    g.CSS = { escape: (s: string) => s };
  });

  beforeEach(() => {
    seedRefRow();
    container = dom.document.createElement("div") as unknown as HTMLDivElement;
    dom.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function renderRefRow(key = refKey): Promise<HTMLElement> {
    await act(async () => {
      root.render(<NodeBlock nodeId="n.root-a" instanceKey={key} depth={1} />);
    });
    const bullet = container.querySelector(
      `[data-instance-key="${key}"] [data-bullet-kind]`,
    ) as HTMLElement | null;
    return present(bullet, "bullet");
  }

  function clickBullet(bullet: HTMLElement, modifier = false): void {
    act(() => {
      bullet.dispatchEvent(
        new dom.MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          metaKey: modifier,
        }) as unknown as Event,
      );
    });
  }

  it("promises a toggle on a collapsible reference row", async () => {
    const bullet = await renderRefRow();
    expect(bullet.getAttribute("title")).toBe(`Click to toggle, ${commandKey("click")} to focus`);
  });

  it("a plain click expands the reference row in place, never zooms", async () => {
    // n.root-a has children and hydrates collapsed.
    expect(rowClosed("n.root-a", refKey)).toBe(true);
    const bullet = await renderRefRow();

    clickBullet(bullet);

    const graph = useGraphStore.getState();
    expect(rowClosed("n.root-a", refKey)).toBe(false);
    // The node's row in the tree is another place: it stays as it was.
    expect(rowClosed("n.root-a")).toBe(true);
    expect(graph.rootNodeId).toBe(WORKSPACE_ROOT_ID);
  });

  it("a modifier click focuses the reference target without toggling", async () => {
    const bullet = await renderRefRow();

    clickBullet(bullet, true);

    const graph = useGraphStore.getState();
    expect(graph.rootNodeId).toBe("n.root-a");
    expect(rowClosed("n.root-a", refKey)).toBe(true);
  });

  describe("the bullet's menu gesture opens the node menu on its row", () => {
    const ghost = () => dom.document.querySelector('[data-row-drag-ghost="true"]');

    afterEach(() => {
      vi.useRealTimers();
      useUiStore.getState().setNodePaletteOpen(false);
    });

    it("a right click opens it, and toggles nothing", async () => {
      const bullet = await renderRefRow();
      fire(bullet, new dom.MouseEvent("contextmenu", { bubbles: true, cancelable: true }) as never);
      expect(isOpenOnRow()).toBe(true);
      expect(rowClosed("n.root-a", refKey)).toBe(true);
    });

    it("a finger held still opens it, and the click it lifts with lands nowhere", async () => {
      const bullet = await renderRefRow();
      vi.useFakeTimers();
      const press = {
        bubbles: true,
        cancelable: true,
        pointerType: "touch",
        clientX: 4,
        clientY: 4,
      };
      fire(bullet, new dom.PointerEvent("pointerdown", press) as never);
      act(() => void vi.advanceTimersByTime(500));
      expect(isOpenOnRow()).toBe(true);
      fire(bullet, new dom.PointerEvent("pointerup", press) as never);
      // The lift's click, on the bullet or on the menu opened over it, is the menu's.
      clickBullet(bullet);
      const elsewhere = new dom.MouseEvent("click", { bubbles: true, cancelable: true });
      container.dispatchEvent(elsewhere as unknown as Event);
      expect(elsewhere.defaultPrevented).toBe(true);
      expect(rowClosed("n.root-a", refKey)).toBe(true);
      // Then the page's clicks are its own again.
      act(() => void vi.advanceTimersByTime(400));
      const later = new dom.MouseEvent("click", { bubbles: true, cancelable: true });
      container.dispatchEvent(later as unknown as Event);
      expect(later.defaultPrevented).toBe(false);
    });

    it("the next press after a hold is its own, however soon it comes", async () => {
      const bullet = await renderRefRow();
      vi.useFakeTimers();
      const press = { bubbles: true, cancelable: true, pointerType: "touch" };
      fire(bullet, new dom.PointerEvent("pointerdown", press) as never);
      act(() => void vi.advanceTimersByTime(500));
      fire(bullet, new dom.PointerEvent("pointerup", press) as never);
      // A tap on Undo, say, sooner than the lift's click could still arrive.
      fire(container, new dom.PointerEvent("pointerdown", press) as never);
      const tap = new dom.MouseEvent("click", { bubbles: true, cancelable: true });
      container.dispatchEvent(tap as unknown as Event);
      expect(tap.defaultPrevented).toBe(false);
    });

    it("a finger held still, then moved, puts the menu away and drags the row", async () => {
      const bullet = await renderRefRow(treeKey());
      vi.useFakeTimers();
      const press = { bubbles: true, cancelable: true, pointerType: "touch", button: 0 };
      fire(
        bullet,
        new dom.PointerEvent("pointerdown", { ...press, clientX: 4, clientY: 4 }) as never,
      );
      act(() => void vi.advanceTimersByTime(500));
      expect(useUiStore.getState().nodePaletteOpen).toBe(true);
      expect(ghost()).toBeNull();
      const travelled = { ...press, clientX: 4, clientY: 60 };
      // A touch is captured by what it pressed: its moves and its lift go to the bullet.
      fire(bullet, new dom.PointerEvent("pointermove", travelled) as never);
      expect(ghost()).not.toBeNull();
      expect(useUiStore.getState().nodePaletteOpen).toBe(false);
      // The page does not scroll under a held finger.
      const scroll = new dom.Event("touchmove", { bubbles: true, cancelable: true });
      bullet.dispatchEvent(scroll as unknown as Event);
      expect(scroll.defaultPrevented).toBe(true);
      fire(bullet, new dom.PointerEvent("pointerup", travelled) as never);
      expect(ghost()).toBeNull();
      // Its lift's click is the drag's: it toggles nothing.
      clickBullet(bullet);
      expect(rowClosed("n.root-a")).toBe(true);
      act(() => void vi.advanceTimersByTime(400));
    });

    it("a finger that travels before it is held is the page's: no menu, no drag", async () => {
      const bullet = await renderRefRow(treeKey());
      vi.useFakeTimers();
      const press = { bubbles: true, cancelable: true, pointerType: "touch", button: 0 };
      fire(
        bullet,
        new dom.PointerEvent("pointerdown", { ...press, clientX: 4, clientY: 4 }) as never,
      );
      act(() => void vi.advanceTimersByTime(100));
      const travelled = { ...press, clientX: 4, clientY: 60 };
      fire(bullet, new dom.PointerEvent("pointermove", travelled) as never);
      const scroll = new dom.Event("touchmove", { bubbles: true, cancelable: true });
      bullet.dispatchEvent(scroll as unknown as Event);
      expect(scroll.defaultPrevented).toBe(false);
      act(() => void vi.advanceTimersByTime(500));
      expect(ghost()).toBeNull();
      expect(useUiStore.getState().nodePaletteOpen).toBe(false);
      fire(bullet, new dom.PointerEvent("pointercancel", travelled) as never);
    });

    it("a pen drags at once, and the page does not scroll under it", async () => {
      const bullet = await renderRefRow(treeKey());
      const press = { bubbles: true, cancelable: true, pointerType: "pen", button: 0 };
      fire(
        bullet,
        new dom.PointerEvent("pointerdown", { ...press, clientX: 4, clientY: 4 }) as never,
      );
      const scroll = new dom.Event("touchmove", { bubbles: true, cancelable: true });
      bullet.dispatchEvent(scroll as unknown as Event);
      expect(scroll.defaultPrevented).toBe(true);
      const travelled = { ...press, clientX: 4, clientY: 60 };
      fire(bullet, new dom.PointerEvent("pointermove", travelled) as never);
      expect(ghost()).not.toBeNull();
      expect(useUiStore.getState().nodePaletteOpen).toBe(false);
      fire(bullet, new dom.PointerEvent("pointercancel", travelled) as never);
      expect(ghost()).toBeNull();
    });

    it("a projected row's bullet picks nothing up: it has no place of its own to leave", async () => {
      const bullet = await renderRefRow();
      const press = { bubbles: true, cancelable: true, pointerType: "mouse", button: 0 };
      fire(
        bullet,
        new dom.PointerEvent("pointerdown", { ...press, clientX: 4, clientY: 4 }) as never,
      );
      fire(
        bullet,
        new dom.PointerEvent("pointermove", { ...press, clientX: 4, clientY: 60 }) as never,
      );
      expect(ghost()).toBeNull();
      fire(
        bullet,
        new dom.PointerEvent("pointerup", { ...press, clientX: 4, clientY: 60 }) as never,
      );
    });

    it("a finger lifted sooner is a tap", async () => {
      const bullet = await renderRefRow();
      vi.useFakeTimers();
      const press = {
        bubbles: true,
        cancelable: true,
        pointerType: "touch",
        clientX: 4,
        clientY: 4,
      };
      fire(bullet, new dom.PointerEvent("pointerdown", press) as never);
      act(() => void vi.advanceTimersByTime(200));
      fire(bullet, new dom.PointerEvent("pointerup", press) as never);
      act(() => void vi.advanceTimersByTime(500));
      clickBullet(bullet);
      expect(useUiStore.getState().nodePaletteOpen).toBe(false);
      expect(rowClosed("n.root-a", refKey)).toBe(false);
    });
  });
});
