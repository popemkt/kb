/**
 * The keys on a row in Trash (DESIGN-UI.md → Trash): what is there keeps its
 * place, whichever key is pressed on it, so nothing in it goes under another,
 * comes out by accident, or is joined by a row nobody deleted. A row under
 * one of them is arranged there as anywhere, but never out into Trash.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import fc from "fast-check";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { WireNode } from "@kb/contracts";
import { present, SYSTEM_IDS } from "@kb/model";
import {
  MAIN_OUTLINE_HOST,
  mayDropUnder,
  outlineInstanceKey,
  renderInlineMarkdown,
  setCaretSerializedOffset,
  syncUiPlugins,
} from "@kb/ui-sdk";
import {
  outlineNodes,
  setOutlineHost,
  useNodeKeyDown,
  useOutlineStore,
  useSelectionKeymap,
} from "@kb/outline-ui";
import { installDomGlobals, type InstalledDom } from "@kb/ui-test-kit";
import { useGraphStore } from "@/stores/graph.store";
import { mountActiveTextHost } from "@/test-support/active-text-host";
import { outlineUiPlugin } from "@/test-support/outline-plugin";
import { resetOutlineStore } from "@/test-support/outline-store";
import { syncPagePlugins } from "@/test-support/page-plugins";
import { inTrash, withTrash } from "@/test-support/trash-graph";

const AT = "2026-01-01T00:00:00.000Z";
const { trash } = SYSTEM_IDS;
const row = (id: string, ...children: string[]): WireNode => ({
  id,
  text: `text of ${id}`,
  props: {},
  children,
  createdAt: AT,
  updatedAt: AT,
});
/** What each node in Trash by itself holds, and two rows that are not there. */
const HELD = { "t.a": ["t.a1", "t.a2"], "t.b": [], "t.c": ["t.c1"] } as const;
const ROOTS = Object.keys(HELD);
const UNDER = Object.values(HELD).flat();
const rows = (): WireNode[] => [
  ...Object.entries(HELD).map(([id, held]) => row(id, ...held)),
  ...UNDER.map((id) => row(id)),
  row("n.live", "n.live1"),
  row("n.live1"),
];

/** The keys that arrange a row, or make one, in either keymap. */
const KEYS = [
  { key: "Tab" },
  { key: "Tab", shiftKey: true },
  { key: "Enter" },
  { key: "Enter", shiftKey: true, ctrlKey: true },
  { key: "Backspace" },
  { key: "Delete" },
  { key: "ArrowUp", shiftKey: true, ctrlKey: true },
  { key: "ArrowDown", shiftKey: true, ctrlKey: true },
  { key: "o" },
  { key: "O", shiftKey: true },
] as const;
/** On a selected row these two ask to delete it for good, which is another matter. */
const ARRANGING = KEYS.filter(({ key }) => key !== "Backspace" && key !== "Delete");

function Editor({ nodeId, instanceKey }: { nodeId: string; instanceKey: string }) {
  const onKeyDown = useNodeKeyDown({ nodeId, instanceKey });
  return <div data-editor="true" contentEditable onKeyDown={onKeyDown} />;
}

function Selection() {
  useSelectionKeymap();
  return null;
}

const childrenOf = (id: string) =>
  useGraphStore.getState().wireNodes.find((node) => node.id === id)?.children ?? [];
/** What is under each node in Trash, however it is arranged there. */
const heldBy = () =>
  Object.fromEntries(
    ROOTS.map((id) => {
      const held = new Set(childrenOf(id));
      for (const child of held) for (const under of childrenOf(child)) held.add(under);
      return [id, UNDER.filter((under) => held.has(under))];
    }),
  );

const settled = () => act(async () => new Promise((resolve) => setTimeout(resolve)));

beforeAll(() => syncPagePlugins([outlineUiPlugin]));
afterAll(() => syncUiPlugins([]));

describe("a key on a row in Trash", () => {
  let dom: InstalledDom;
  let container: HTMLDivElement;
  let root: Root;
  let unmountTextHost: () => void;

  beforeAll(() => {
    dom = installDomGlobals();
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  });
  afterAll(() => {
    delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
    dom.restore();
  });

  /** Trash's page, every row of it open. */
  async function open(): Promise<void> {
    resetOutlineStore();
    const nodes = withTrash(rows(), true).map((node) =>
      node.id === trash ? { ...node, children: [...ROOTS] } : node,
    );
    useGraphStore.getState().hydrateFromWire(nodes, 1, "fixtures");
    setOutlineHost(MAIN_OUTLINE_HOST, { root: trash, chain: [], open: null });
    await useOutlineStore.getState().expandAllInScope();
  }

  beforeEach(async () => {
    container = dom.window.document.createElement("div") as unknown as HTMLDivElement;
    dom.window.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
    unmountTextHost = mountActiveTextHost();
    await open();
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    unmountTextHost();
    setOutlineHost(MAIN_OUTLINE_HOST, null);
  });

  /** Press `chord` on `el`; whether the page took it. */
  async function fire(el: EventTarget, chord: (typeof KEYS)[number]): Promise<boolean> {
    const event = new dom.window.KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      ...chord,
    }) as unknown as KeyboardEvent;
    await act(async () => el.dispatchEvent(event));
    await settled();
    await settled();
    return event.defaultPrevented;
  }

  /** Press `chord` on row `id`, selected. */
  async function onSelected(id: string, chord: (typeof KEYS)[number]): Promise<boolean> {
    const key = outlineInstanceKey(id, outlineNodes());
    act(() => useOutlineStore.getState().selectNode(id, key));
    act(() => root.render(<Selection />));
    return fire(dom.window.document.body as unknown as EventTarget, chord);
  }

  /** Press `chord` in the text of row `id`, the caret at its start or its end. */
  async function inText(
    id: string,
    chord: (typeof KEYS)[number],
    at: "start" | "end",
  ): Promise<boolean> {
    const key = outlineInstanceKey(id, outlineNodes());
    const text = outlineNodes().get(id)?.text ?? "";
    act(() => useOutlineStore.getState().activateNode(id, 0, key));
    act(() => root.render(<Editor key={key} nodeId={id} instanceKey={key} />));
    const el = present(container.querySelector<HTMLElement>("[data-editor]"), "editor");
    renderInlineMarkdown(el, text, {
      read: ({ id: ref, label }) => ({ name: label ?? ref, state: "live" }),
      ink: () => null,
    });
    setCaretSerializedOffset(el, at === "start" ? 0 : text.length);
    return fire(el, chord);
  }

  it.each(["start", "end"] as const)(
    "Tab and Shift+Tab are the page's, selected or with the caret at the text's %s",
    async (at) => {
      for (const chord of KEYS.slice(0, 2)) {
        expect(await onSelected("t.b", chord)).toBe(false);
        expect(await inText("t.b", chord, at)).toBe(false);
      }
      expect(inTrash()).toEqual(ROOTS);
    },
  );

  it("arranges nothing, joins nothing and makes no row, over any run of keys", async () => {
    const press = fc.record({
      id: fc.constantFrom(...ROOTS, ...UNDER),
      place: fc.constantFrom("selected", "start", "end"),
      chord: fc.nat(KEYS.length - 1),
    });
    let arranged = 0;
    await fc.assert(
      fc.asyncProperty(fc.array(press, { minLength: 1, maxLength: 6 }), async (run) => {
        await open();
        const texts = ROOTS.map((id) => outlineNodes().get(id)?.text);
        for (const { id, place, chord } of run) {
          if (outlineNodes().get(id) === undefined) continue;
          if (place === "selected")
            await onSelected(id, present(ARRANGING[chord % ARRANGING.length], "a key"));
          else await inText(id, present(KEYS[chord], "a key"), place === "start" ? "start" : "end");
          expect(inTrash()).toEqual(ROOTS);
          expect(ROOTS.map((root_) => outlineNodes().get(root_)?.text)).toEqual(texts);
        }
        // What is under each is there still, or was joined to a row beside it there.
        const held = heldBy();
        for (const [id, was] of Object.entries(HELD))
          for (const under of was)
            if (outlineNodes().get(under) !== undefined) expect(held[id]).toContain(under);
        if (childrenOf("t.a").join() !== HELD["t.a"].join()) arranged += 1;
      }),
      { numRuns: 40 },
    );
    // Under one of them a key arranges rows as it does anywhere.
    expect(arranged).toBeGreaterThan(0);
  }, 60_000);
});

describe("a drop over a row in Trash", () => {
  const IDS = [...ROOTS, ...UNDER, "n.live", "n.live1"];
  const parent = new Map<string, string | null>([
    ...ROOTS.map((id): [string, string] => [id, trash]),
    ...Object.entries(HELD).flatMap(([id, held]) => held.map((c): [string, string] => [c, id])),
    ["n.live", null],
    ["n.live1", "n.live"],
  ]);
  const trashRootOf = (id: string): string | undefined => {
    const above = parent.get(id);
    if (above === trash) return id;
    return above === undefined || above === null ? undefined : trashRootOf(above);
  };

  it("lands in no node there but the one the row is in, whatever is dragged", () => {
    fc.assert(
      fc.property(fc.constantFrom(...IDS), fc.constantFrom(...IDS, trash, null), (id, into) => {
        const lands = mayDropUnder({ trashRootOf }, new Set([id]), into);
        const goesInto = into === null || into === trash ? undefined : trashRootOf(into);
        if (into === trash) expect(lands).toBe(false);
        else if (goesInto === undefined) expect(lands).toBe(true);
        else expect(lands).toBe(trashRootOf(id) === goesInto);
      }),
    );
  });
});
