/**
 * A row made by key belongs where it is made (DESIGN-UI.md → Adding to a
 * frame): it holds the value of the group it is made in and what the view's
 * filter asks, as the add row there gives them, in the one write that makes it,
 * and one the view would hide is not made. Driven through the keys.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { Window } from "happy-dom";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { WireNode } from "@kb/contracts";
import { collectionsUiPlugin } from "@kb/collections-ui";
import { present, SYSTEM_IDS, type PropValue } from "@kb/model";
import {
  MAIN_OUTLINE_HOST,
  outlineInstanceKey,
  pageTitleInstanceKey,
  syncUiPlugins,
} from "@kb/ui-sdk";
import { installDomGlobals } from "@kb/ui-test-kit";
import { OutlineColumn, OutlineEditor, outlineNodes, useOutlineStore } from "@kb/outline-ui";
import { mutations } from "@/actions/mutations";
import { fixtureGraph } from "@/api/fixture-graph";
import { framedAs, viewFieldNodes } from "@/fixtures/view-fields";
import { useGraphStore } from "@/stores/graph.store";
import { useUiStore } from "@/stores/ui.store";
import { outlineUiPlugin } from "@/test-support/outline-plugin";
import { resetOutlineStore } from "@/test-support/outline-store";
import { syncPagePlugins } from "@/test-support/page-plugins";

beforeAll(() => syncPagePlugins([outlineUiPlugin, collectionsUiPlugin]));
afterAll(() => syncUiPlugins([]));

const AT = "2026-12-25T00:00:00.000Z";
const ref = (v: string): PropValue => ({ t: "ref", v });
const row = (
  id: string,
  text: string,
  props: WireNode["props"] = {},
  children: string[] = [],
): WireNode => ({ id, text, props, children, createdAt: AT, updatedAt: AT });

const STATUS = row(
  "f.status",
  "status",
  {
    [SYSTEM_IDS.typeField]: [ref(SYSTEM_IDS.field)],
    [SYSTEM_IDS.fieldTypeField]: [ref(SYSTEM_IDS.ftRef)],
    [SYSTEM_IDS.cardinalityField]: [ref(SYSTEM_IDS.cardinalityOne)],
  },
  ["o.open", "o.doing"],
);

/** A view's filter: what is Doing, or the rows whose text says "lamp". */
const DOING = {
  [SYSTEM_IDS.viewFilterField]: [{ t: "str" as const, v: '{:field f.status :eq "Doing"}' }],
};
const LAMPS = { [SYSTEM_IDS.viewFilterField]: [{ t: "str" as const, v: '{:text "lamp"}' }] };

/**
 * A board grouped by status, a table and a list that show what is Doing, a
 * list that shows what says "lamp", a page the lists stand open in, and a
 * table longer than the rows it shows at first.
 */
const LONG = Array.from({ length: 130 }, (_, i) => `long.${i}`);
const GRAPH: WireNode[] = [
  ...fixtureGraph.nodes.filter((n) => !viewFieldNodes.some((v) => v.id === n.id)),
  ...viewFieldNodes,
  STATUS,
  row("o.open", "Open"),
  row("o.doing", "Doing"),
  ...framedAs(row("board", "Board", {}, ["b1", "b2"]), "board", {
    [SYSTEM_IDS.viewGroupField]: [ref("f.status")],
  }),
  row("b1", "Order the parts", { "f.status": [ref("o.doing")] }),
  row("b2", "No status yet"),
  ...framedAs(row("table", "Table", {}, ["t1"]), "table", DOING),
  row("t1", "Fix the lamp", { "f.status": [ref("o.doing")] }),
  row("page", "Page", {}, ["list", "lamps"]),
  ...framedAs(row("list", "What is doing", {}, ["l1"]), "list", DOING),
  row("l1", "Sand the shelf", { "f.status": [ref("o.doing")] }),
  ...framedAs(row("lamps", "Lamps", {}, ["m1"]), "list", LAMPS),
  row("m1", "Fix the lamp"),
  ...framedAs(row("long", "Long", {}, LONG), "table", {}),
  ...LONG.map((id) => row(id, `Row ${id}`)),
];

const store = () => useOutlineStore.getState();
const nodeOf = (id: string) => useGraphStore.getState().wireNodes.find((n) => n.id === id);
const childrenOf = (id: string) => nodeOf(id)?.children ?? [];
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 30)));

async function press(key: string, mods: KeyboardEventInit = {}): Promise<void> {
  await act(async () => {
    present(document.activeElement, "the row with the keyboard").dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...mods }),
    );
  });
  await settle();
}

/** Each key that makes a row beside one, on the row `id` at the caret `at` it is pressed from. */
const KEYS: readonly { name: string; at: number | "end" | null; key: string; above: boolean }[] = [
  { name: "Enter at the end", at: "end", key: "Enter", above: false },
  { name: "Enter inside the text", at: 2, key: "Enter", above: false },
  { name: "Enter at the start", at: 0, key: "Enter", above: true },
  { name: "o", at: null, key: "o", above: false },
  { name: "O", at: null, key: "O", above: true },
];

describe("a row made beside another by key", () => {
  let dom: Window;
  const installed = { restore: () => {} };
  let container: HTMLElement;
  let root: Root;

  beforeAll(() => {
    const fresh = installDomGlobals();
    dom = fresh.window;
    installed.restore = fresh.restore;
  });
  afterAll(() => installed.restore());

  beforeEach(() => {
    resetOutlineStore();
    useGraphStore.getState().hydrateFromWire(structuredClone(GRAPH), 1, "fixtures");
    container = dom.document.createElement("div") as unknown as HTMLElement;
    dom.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useGraphStore.getState().hydrateFromWire(fixtureGraph.nodes, fixtureGraph.rev, "fixtures");
  });

  /** Draw the page `frame`, its title with it, every row open. */
  async function draw(frame: string): Promise<void> {
    act(() => useGraphStore.setState({ rootNodeId: frame }));
    act(() => root.render(<OutlineColumn />));
    await act(async () => store().expandAllInScope());
    await settle();
  }

  /** Draw the page `frame`, press `key` on its row `id`, and answer the row it made. */
  async function made(frame: string, id: string, { at, key }: (typeof KEYS)[number]) {
    act(() => useGraphStore.setState({ rootNodeId: frame }));
    act(() => root.render(<OutlineEditor root={frame} />));
    const place = outlineInstanceKey(id, outlineNodes());
    const caret = at === "end" ? (nodeOf(id)?.text.length ?? 0) : at;
    await act(async () =>
      caret === null ? store().selectNode(id, place) : store().activateNode(id, caret, place),
    );
    await settle();
    const before = childrenOf(frame);
    await press(key);
    return present(
      childrenOf(frame).find((child) => !before.includes(child)),
      "the row the key made",
    );
  }

  it.each(KEYS)("$name on a board's card stays in its group, one undo step", async (gesture) => {
    const added = await made("board", "b1", gesture);
    expect(nodeOf(added)?.props).toEqual({ "f.status": [ref("o.doing")] });
    expect(childrenOf("board")).toEqual(gesture.above ? [added, "b1", "b2"] : ["b1", added, "b2"]);
    await act(async () => void (await mutations.undo()));
    expect(childrenOf("board")).toEqual(["b1", "b2"]);
    expect(nodeOf("b1")?.text).toBe("Order the parts");
  });

  it.each(KEYS.filter(({ name }) => name !== "Enter inside the text"))(
    "$name: left empty, the row goes with the value it was made with",
    async (gesture) => {
      await made("board", "b1", gesture);
      await act(async () => store().selectNode("b2", outlineInstanceKey("b2", outlineNodes())));
      expect(childrenOf("board")).toEqual(["b1", "b2"]);
    },
  );

  it("in the group of rows with no value, it has none", async () => {
    const added = await made("board", "b2", present(KEYS[0], "Enter"));
    expect(nodeOf(added)?.props).toEqual({});
  });

  it("beside a row a filter shows, it holds what the filter asks", async () => {
    const added = await made("table", "t1", present(KEYS[0], "Enter"));
    expect(nodeOf(added)?.props).toEqual({ "f.status": [ref("o.doing")] });
  });

  /** Edit row `id` of the page drawn, at the end of its text, or select it. */
  const on = async (id: string, edited: boolean) => {
    const place = outlineInstanceKey(id, outlineNodes());
    const end = nodeOf(id)?.text.length ?? 0;
    await act(async () =>
      edited ? store().activateNode(id, end, place) : store().selectNode(id, place),
    );
    await settle();
  };

  /** Each key that makes a row under one a person is on, not beside a row of its frame. */
  const UNDER: Readonly<Record<string, (frame: string) => Promise<void>>> = {
    "Enter at the end of its open row": async (frame) => {
      await draw("page");
      await on(frame, true);
      await press("Enter");
    },
    "o on its open row": async (frame) => {
      await draw("page");
      await on(frame, false);
      await press("o");
    },
    "Enter on its page's title": async (frame) => {
      await draw(frame);
      await act(async () =>
        store().activateNode(
          frame,
          nodeOf(frame)?.text.length,
          pageTitleInstanceKey(frame, MAIN_OUTLINE_HOST),
        ),
      );
      await settle();
      await press("Enter");
    },
    "a letter typed on its page": async (frame) => {
      await draw(frame);
      act(() =>
        present(container.querySelector<HTMLElement>("[data-page-keyboard]"), "page").focus(),
      );
      await press("w");
    },
    "New node on its page": async (frame) => {
      await draw(frame);
      const strip = container.querySelector<HTMLElement>("[data-ghost-row][data-ghost-at-rest]");
      await act(async () => present(strip, "the ghost row").click());
      await settle();
    },
  };

  it.each(Object.entries(UNDER))("under a filtered list: %s", async (_name, make) => {
    await make("list");
    const [added, ...others] = childrenOf("list").filter((id) => id !== "l1");
    expect(others).toEqual([]);
    expect(nodeOf(added ?? "")?.props).toEqual({ "f.status": [ref("o.doing")] });
    expect(store().activeNodeId).toBe(added);
  });

  it.each([
    ...Object.entries(UNDER),
    ...KEYS.map((gesture): [string, (frame: string) => Promise<void>] => [
      `${gesture.name} beside a row`,
      async (frame) => {
        await draw(frame);
        await on("m1", gesture.at !== null);
        // Inside the word asked for, which neither half then says.
        const at = gesture.at === 2 ? "Fix the la".length : gesture.at;
        if (typeof at === "number") await act(async () => store().activateNode("m1", at));
        await settle();
        await press(gesture.key);
      },
    ]),
  ])("a filter no new row can hold makes none and says why: %s", async (_name, make) => {
    useUiStore.setState({ toasts: [] });
    await make("lamps");
    expect(childrenOf("lamps")).toEqual(["m1"]);
    expect(nodeOf("m1")?.text).toBe("Fix the lamp");
    expect(useUiStore.getState().toasts.map(({ text }) => text)).toEqual([
      "Not added: a new row can't be made to match ““lamp” in its text or fields”, which this view asks for",
    ]);
  });

  it.each(KEYS)(
    "$name in the last row a long table draws opens the row it makes",
    async (gesture) => {
      const last = "long.99";
      const added = await made("long", last, gesture);
      expect(childrenOf("long")).toHaveLength(LONG.length + 1);
      // Enter at the start keeps the caret in the row it is in.
      const edited = gesture.name === "Enter at the start" ? last : added;
      expect(store().activeNodeId).toBe(edited);
      expect(
        container.querySelector(`[data-node-row="true"][data-node-id="${added}"]`),
      ).not.toBeNull();
    },
  );
});
