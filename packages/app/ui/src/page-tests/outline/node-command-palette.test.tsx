/**
 * The node ⌘K menu must not lie about the node it is pointed at.
 *
 * A tag's own page shows no "#tag" chip, so a node's chips cannot say that it
 * is a tag: asked of them, "Make supertag" would be offered on a node that is
 * one already. The menu reads the kind slot, as everywhere else.
 *
 * The pin and debug rows are toggles, so their labels are asserted in both
 * states — a command whose label does not move is indistinguishable from one
 * that did nothing.
 */
import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TextTIcon } from "@phosphor-icons/react";
import { createRoot, type Root } from "react-dom/client";
import { Window } from "happy-dom";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { present, fieldTypeValue, SYSTEM_IDS } from "@kb/model";
import type { WireNode } from "@kb/contracts";
import { bundledSeed } from "@kb/bundled";
import { REF_SEED_WIRES, ctxRefWire } from "@/fixtures/contextual-ref";
import {
  browserHost,
  frameRows,
  frameViewOf,
  getCaretSerializedOffset,
  isPinned,
  keyHint,
  outlinePath,
  MAIN_OUTLINE_HOST,
  outlineHostOfPane,
  pageTitleInstanceKey,
  providedFrameViews,
  renderInlineMarkdown,
  setCaretSerializedOffset,
  syncUiPlugins,
  WORKSPACE_ROOT_ID,
} from "@kb/ui-sdk";
import { CommandPalette } from "@/components/palette/command-palette";
import { mutations } from "@/actions/mutations";
import { pageEditor } from "@/stores/page-editor";
import { useUiStore } from "@/stores/ui.store";
import { useWorkspaceStore } from "@/stores/workspace.store";
import { singlePane } from "@kb/views";
import { layoutUiPlugin } from "@/components/layout/plugin";
import { settingsUiPlugin } from "@/components/prefs/settings-plugin";
import { paletteIndexOf } from "@/lib/palette-index";
import { SETTINGS_PATH } from "@/lib/settings-trigger";
import { useDebugFieldsStore } from "@/stores/debug-fields.store";
import { useGraphStore } from "@/stores/graph.store";
import { resetOutlineStore, rowClosed } from "@/test-support/outline-store";
import { chartUiPlugin } from "@kb/chart-ui";
import { syncPagePlugins } from "@/test-support/page-plugins";
import { NodeBlock, NodeCommandPalette, outlineNodes, useOutlineStore } from "@kb/outline-ui";
import { outlineUiPlugin } from "@/test-support/outline-plugin";
import { collectionsUiPlugin } from "@kb/collections-ui";
import { ontologyPath, ontologyUiPlugin } from "@kb/ontologies-ui";
import { framedAs, viewFieldNodes } from "@/fixtures/view-fields";

// The outline runs as the app boots it: its frame views provided, and the
// store's row walk wired to them; the chart contributes "Add chart".
beforeAll(() => syncPagePlugins([outlineUiPlugin, collectionsUiPlugin, chartUiPlugin]));
afterAll(() => syncUiPlugins([]));

const ISO = "2026-08-08T05:00:00.000Z";

function wire(partial: Pick<WireNode, "id" | "text"> & Partial<WireNode>): WireNode {
  return { props: {}, children: [], createdAt: ISO, updatedAt: ISO, ...partial };
}

/** A node as the seed declares it, less its children. */
function seeded(id: string): WireNode {
  const declared = present(
    bundledSeed(ISO).find((n) => n.id === id),
    id,
  );
  return wire({ id, text: declared.text, props: declared.props });
}

/** A plain row, a supertag, and the seed the pin and tag gestures write through. */
function graph(): WireNode[] {
  return [
    wire({ id: SYSTEM_IDS.tag, text: "sys.tag" }),
    wire({ id: "n.plain", text: "Plain node" }),
    // Set field has an option to offer.
    wire({
      id: "f.status",
      text: "status",
      children: ["o.done"],
      props: { [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }] },
    }),
    wire({ id: "o.done", text: "done" }),
    wire({
      id: "t.super",
      text: "project",
      props: { [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }] },
    }),
    ...REF_SEED_WIRES,
    wire({ id: SYSTEM_IDS.pinnedRoot, text: "Pinned" }),
    // The kind slot as the seed declares it: what tagging a row writes.
    seeded(SYSTEM_IDS.typeField),
    // The field "Turn into query" writes, as the seed declares it.
    wire({
      id: SYSTEM_IDS.queryField,
      text: "query",
      props: {
        [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }],
        [SYSTEM_IDS.fieldTypeField]: [fieldTypeValue("text")],
      },
    }),
    wire({
      id: "n.query",
      text: "A saved query",
      props: { [SYSTEM_IDS.queryField]: [{ t: "str", v: "[:find ?e :where [?e]]" }] },
    }),
    ctxRefWire("n.ref", "n.plain"),
    // A row with a field it draws as a row: what Add value… offers.
    wire({
      id: "f.note",
      text: "note",
      props: {
        [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }],
        [SYSTEM_IDS.fieldTypeField]: [fieldTypeValue("text")],
      },
    }),
    wire({ id: "n.noted", text: "A noted row", props: { "f.note": [{ t: "str", v: "first" }] } }),
    // Where Move to… puts rows.
    wire({
      id: "n.inbox",
      text: "Inbox",
      props: { [SYSTEM_IDS.typeField]: [{ t: "ref", v: "t.super" }] },
    }),
  ];
}

/** The kinds a row carries, by id. */
const typesOf = (id: string) =>
  (
    useGraphStore.getState().wireNodes.find((n) => n.id === id)?.props[SYSTEM_IDS.typeField] ?? []
  ).map((v) => v.v);

/** Node `id` as the store holds it. */
const nodeOf = (id: string) => useGraphStore.getState().wireNodes.find((n) => n.id === id);

/** The tags "Make your own tag that extends this" made of `project`. */
const mine = () => useGraphStore.getState().wireNodes.filter((n) => n.text === "my project");

/** The children of `id`, in order, as the store holds them. */
const childrenOf = (id: string) =>
  useGraphStore.getState().wireNodes.find((n) => n.id === id)?.children ?? [];

function seed() {
  resetOutlineStore();
  useUiStore.getState().setNodePaletteOpen(false);
  useUiStore.getState().setGlobalPaletteOpen(false);
  useGraphStore.getState().hydrateFromWire(graph(), 1, "fixtures");
  useDebugFieldsStore.setState({ ids: new Set() });
}

/** The reference rows that point at `id`. */
const references = (id: string) =>
  useGraphStore
    .getState()
    .wireNodes.filter((n) => n.props[SYSTEM_IDS.refTargetField]?.[0]?.v === id && n.id !== id);

/** Type `text` into `input`, as React hears it. */
async function typeInto(dom: Window, input: Element | null, text: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, "value")?.set?.call(
      input,
      text,
    );
    // React met no DOM when it loaded, so it reads a text change on a key.
    input?.dispatchEvent(new dom.KeyboardEvent("keyup", { bubbles: true }) as unknown as Event);
  });
}

/** Press `init.key` in `input`. */
async function press(
  dom: Window,
  input: Element | null,
  init: Pick<KeyboardEventInit, "key" | "ctrlKey" | "altKey">,
): Promise<void> {
  await act(async () => {
    input?.dispatchEvent(
      new dom.KeyboardEvent("keydown", { bubbles: true, ...init }) as unknown as Event,
    );
  });
}

describe("node command palette", () => {
  let dom: Window;
  let container: HTMLDivElement;
  let root: Root;

  beforeAll(() => {
    dom = new Window();
    const g = globalThis as Record<string, unknown>;
    g.window = dom;
    g.document = dom.document;
    g.HTMLElement = dom.HTMLElement;
    g.KeyboardEvent = dom.KeyboardEvent;
    g.MouseEvent = dom.MouseEvent;
    g.Node = dom.Node;
    g.MutationObserver = dom.MutationObserver;
    g.CSS = { escape: (s: string) => s };
    g.requestAnimationFrame = (fn: () => void) => {
      fn();
      return 0;
    };
  });

  beforeEach(() => {
    seed();
    container = dom.document.createElement("div") as unknown as HTMLDivElement;
    dom.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    dom.document.body.innerHTML = "";
  });

  /** The row the palette opens at: where the selected instance is shown. */
  function anchor(nodeId: string, instanceKey = `row/${nodeId}`) {
    const row = dom.document.createElement("div");
    row.setAttribute("data-menu-anchor", instanceKey);
    dom.document.body.appendChild(row);
  }

  async function open(nodeId: string) {
    anchor(nodeId);
    useOutlineStore.setState({ selectedNodeId: nodeId, selectedInstanceKey: `row/${nodeId}` });
    await act(async () => {
      root.render(<NodeCommandPalette onClose={() => {}} />);
    });
  }

  const menuInput = () =>
    dom.document.querySelector('[role="dialog"] input') as unknown as Element | null;

  const labels = () =>
    [...dom.document.querySelectorAll('[data-palette-list="true"] button')].map((b) =>
      b.textContent.trim(),
    );

  it("offers Make supertag on a plain node", async () => {
    await open("n.plain");
    expect(labels()).toContain("Make supertag");
  });

  it("does not offer Make supertag on a node that already is one", async () => {
    await open("t.super");
    expect(labels()).not.toContain("Make supertag");
  });

  it.each([
    { how: "Enter on words no command answers", words: "quarterly", key: { key: "Enter" } },
    { how: "⌘K again", words: "Pin", key: { key: "k", ctrlKey: true } },
  ])("searches everything for the words typed: $how", async ({ words, key }) => {
    await open("n.plain");
    await typeInto(dom, menuInput(), words);
    expect(labels()).toContain(`Search everything for “${words}”`);
    await press(dom, menuInput(), key);
    const { globalPaletteOpen, globalPaletteQuery } = useUiStore.getState();
    expect({ globalPaletteOpen, globalPaletteQuery }).toEqual({
      globalPaletteOpen: true,
      globalPaletteQuery: words,
    });
  });

  it("where nothing hovers, its filter waits for a tap or a key, and a step does not", async () => {
    const hoverless = { matches: true, addEventListener() {}, removeEventListener() {} };
    const media = vi.spyOn(dom, "matchMedia").mockReturnValue(hoverless as never);
    try {
      await open("n.plain");
      const focused = () => dom.document.activeElement;
      expect(focused().getAttribute("role")).toBe("dialog");
      // A key on a tablet's keyboard goes to the filter.
      await press(dom, focused() as unknown as Element, { key: "ArrowDown" });
      expect(focused()).toBe(menuInput());
      await act(async () => root.render(null));
      await open("n.plain");
      expect(focused()).not.toBe(menuInput());
      await pick("Add tag");
      expect(focused()).toBe(menuInput());
    } finally {
      media.mockRestore();
    }
  });

  it("closes when what it was opened on is not on the page", async () => {
    const closed = vi.fn();
    useOutlineStore.setState({ selectedNodeId: "n.plain", selectedInstanceKey: "row/n.plain" });
    await act(async () => root.render(<NodeCommandPalette onClose={closed} />));
    expect(closed).toHaveBeenCalled();
  });

  it("labels the pin row from the node's current state", async () => {
    await open("n.plain");
    expect(labels()).toContain("Pin");
    expect(labels()).not.toContain("Unpin");
  });

  it("pins through the palette and flips the label", async () => {
    await open("n.plain");
    const pin = [...dom.document.querySelectorAll('[data-palette-list="true"] button')].find(
      (b) => b.textContent.trim() === "Pin",
    ) as HTMLElement | undefined;
    await act(async () => {
      present(pin, "pin").click();
    });
    // The pin lands once the command's one write commits.
    await vi.waitFor(() => expect(isPinned(outlineNodes(), "n.plain")).toBe(true));

    await open("n.plain");
    expect(labels()).toContain("Unpin");
  });

  /** Open the menu over a range of rows, anchored at its head, the last. */
  async function openOver(nodeIds: readonly string[]) {
    // Closed first, so it opens on its commands, as a fresh ⌘. does.
    await act(async () => root.render(null));
    const head = nodeIds.at(-1) ?? "";
    anchor(head);
    useOutlineStore.setState({
      selectedNodeId: head,
      selectedInstanceKey: `row/${head}`,
      selectedNodeIds: nodeIds,
    });
    await act(async () => {
      root.render(<NodeCommandPalette onClose={() => {}} />);
    });
  }

  async function pick(label: string) {
    const row = [...dom.document.querySelectorAll('[data-palette-list="true"] button')].find(
      (b) => b.textContent.trim() === label,
    ) as HTMLElement | undefined;
    await act(async () => present(row, label).click());
  }

  async function pickTag(id: string) {
    const row = dom.document.querySelector<InstanceType<typeof dom.HTMLElement>>(
      `[data-palette-list="true"] [data-picker-id="${id}"]`,
    );
    await act(async () => present(row, id).click());
  }

  it("over a range, offers only the commands that act on each row", async () => {
    await openOver(["n.plain", "n.query"]);
    expect(labels()).toEqual([
      "Add tag",
      "Add field",
      "Set field…",
      "Search everything…",
      "Copy node IDs",
      "Copy as…",
      "Move to…",
      "Move and leave reference…",
      "Pin",
      "Count words",
      "Delete nodes",
    ]);
  });

  it("draws Set field… with an icon of its own, not Add field's", async () => {
    await openOver(["n.plain", "n.query"]);
    const icon = (label: string) =>
      [...dom.document.querySelectorAll('[data-palette-list="true"] button')]
        .find((b) => b.textContent.trim() === label)
        ?.querySelector("svg")?.innerHTML;
    // Add field's glyph in any weight: drawn apart, not one glyph lighter.
    const textT = (["bold", "regular"] as const).map((weight) => {
      const host = dom.document.createElement("div");
      host.innerHTML = renderToStaticMarkup(<TextTIcon weight={weight} />);
      return host.querySelector("svg")?.innerHTML;
    });
    expect(icon("Add field")).toBe(textT[0]);
    expect(icon("Set field…")).toBeDefined();
    expect(textT).not.toContain(icon("Set field…"));
  });

  it("tags every row of a range with the tag picked, as one undo step", async () => {
    await openOver(["n.plain", "n.query"]);
    await pick("Add tag");
    await pickTag("t.super");
    await vi.waitFor(() => expect(typesOf("n.query")).toContain("t.super"));
    expect(typesOf("n.plain")).toContain("t.super");
    expect(useGraphStore.getState().undoStack).toHaveLength(1);
  });

  it("makes a tag by the name typed and tags the row with it, as one write", async () => {
    await open("n.plain");
    await pick("Add tag");
    await typeInto(dom, menuInput(), "brandnew");
    const create = present(
      dom.document.querySelector<InstanceType<typeof dom.HTMLElement>>(
        '[role="dialog"] [data-picker-create="true"]',
      ),
      "create row",
    );
    await act(async () => create.click());
    await vi.waitFor(() =>
      expect(typesOf("n.plain")).toContain(
        present(
          useGraphStore.getState().wireNodes.find((n) => n.text === "brandnew"),
          "the new tag",
        ).id,
      ),
    );
    // The definition and the tagging are one write, and one undo step.
    const { undoStack } = useGraphStore.getState();
    expect(undoStack).toHaveLength(1);
    expect(undoStack.at(-1)?.inverse.map((a) => a.id)).toEqual(["node.update", "node.delete"]);
  });

  it("removes a tag from the rows of a range that carry it", async () => {
    await openOver(["n.plain", "n.query"]);
    await pick("Add tag");
    await pickTag("t.super");
    await vi.waitFor(() => expect(typesOf("n.query")).toContain("t.super"));
    await openOver(["n.plain", "n.query"]);
    expect(labels()).toContain("Remove tag…");
    await pick("Remove tag…");
    expect(labels()).toEqual(["project"]);
    await pick("project");
    await vi.waitFor(() => expect(typesOf("n.query")).not.toContain("t.super"));
    expect(typesOf("n.plain")).not.toContain("t.super");
    expect(useGraphStore.getState().undoStack).toHaveLength(2);
  });

  it("pins every row of a range, and then offers to unpin them all", async () => {
    await openOver(["n.plain", "n.query"]);
    await pick("Pin");
    await vi.waitFor(() => expect(isPinned(outlineNodes(), "n.query")).toBe(true));
    expect(isPinned(outlineNodes(), "n.plain")).toBe(true);
    expect(useGraphStore.getState().undoStack).toHaveLength(1);
    await openOver(["n.plain", "n.query"]);
    expect(labels()).toContain("Unpin");
  });

  it("moves every row of a range under the node picked, as one undo step", async () => {
    await openOver(["n.plain", "n.query"]);
    await pick("Move to…");
    // Not the rows themselves, nor anywhere under them.
    expect(labels()).toContain("Inbox");
    expect(labels()).not.toContain("Plain node");
    expect(labels()).not.toContain("A saved query");
    expect(dom.document.body.textContent).toContain(
      `${keyHint({ alt: true }, "↵")} leave a reference`,
    );
    await pick("Inbox");
    await vi.waitFor(() => expect(childrenOf("n.inbox")).toEqual(["n.plain", "n.query"]));
    expect(useGraphStore.getState().undoStack).toHaveLength(1);
    await act(async () => void (await mutations.undo()));
    expect(childrenOf("n.inbox")).toEqual([]);
  });

  it("picked with Alt, leaves a reference where each row was", async () => {
    await openOver(["n.query"]);
    await pick("Move to…");
    const inbox = [...dom.document.querySelectorAll('[data-palette-list="true"] button')].find(
      (b) => b.textContent.trim() === "Inbox",
    );
    await act(async () => {
      present(inbox, "Inbox").dispatchEvent(
        new dom.MouseEvent("click", { bubbles: true, altKey: true }),
      );
    });
    await vi.waitFor(() => expect(childrenOf("n.inbox")).toEqual(["n.query"]));
    const left = useGraphStore
      .getState()
      .wireNodes.find(
        (n) => n.props[SYSTEM_IDS.refTargetField]?.[0]?.v === "n.query" && n.id !== "n.query",
      );
    expect(left).toBeDefined();
    expect(useGraphStore.getState().undoStack).toHaveLength(1);
  });

  it("Move and leave reference… leaves a reference on Enter, and moves only with Alt", async () => {
    // What the fixture already holds, so the test counts what the move leaves.
    const before = { plain: references("n.plain").length, query: references("n.query").length };
    await openOver(["n.plain", "n.query"]);
    await pick("Move and leave reference…");
    expect(labels()).toContain("Inbox");
    expect(labels()).not.toContain("Plain node");
    expect(dom.document.body.textContent).toContain(`${keyHint({ alt: true }, "↵")} move only`);
    await pick("Inbox");
    await vi.waitFor(() => expect(childrenOf("n.inbox")).toEqual(["n.plain", "n.query"]));
    expect(references("n.plain")).toHaveLength(before.plain + 1);
    expect(references("n.query")).toHaveLength(before.query + 1);
    expect(useGraphStore.getState().undoStack).toHaveLength(1);
    await act(async () => void (await mutations.undo()));
    expect(childrenOf("n.inbox")).toEqual([]);
    expect(references("n.query")).toHaveLength(before.query);

    await openOver(["n.query"]);
    await pick("Move and leave reference…");
    const inbox = [...dom.document.querySelectorAll('[data-palette-list="true"] button')].find(
      (b) => b.textContent.trim() === "Inbox",
    );
    await act(async () => {
      present(inbox, "Inbox").dispatchEvent(
        new dom.MouseEvent("click", { bubbles: true, altKey: true }),
      );
    });
    await vi.waitFor(() => expect(childrenOf("n.inbox")).toEqual(["n.query"]));
    expect(references("n.query")).toHaveLength(before.query);
  });

  it("labels the debug row from this node's own flag", async () => {
    await open("n.plain");
    expect(labels()).toContain("Show debug fields");

    act(() => useDebugFieldsStore.getState().toggle("n.plain"));
    await open("n.plain");
    expect(labels()).toContain("Hide debug fields");

    // A sibling is untouched — the flag is per node, not global.
    await open("t.super");
    expect(labels()).toContain("Show debug fields");
  });

  /**
   * The command set a node offers, in order (closed gaps
   * [[01M1MGCF0ECBDEPTHPKMSQ4YFD]] / [[01M1MGCRNVNBE5HW27Z83PK67B]]).
   *
   * Pinned as whole ordered lists rather than `toContain` checks: the order
   * is the menu's groups, then each command's order in its group
   * (DESIGN-UI.md → The node menu), and a row a condition drops must leave
   * the rest where they were.
   */
  it("lists every command a plain node offers, in order", async () => {
    await open("n.plain");
    expect(labels()).toEqual([
      "Add tag",
      "Turn into query",
      "Turn into reference…",
      "Add field",
      "Add description",
      "Set field…",
      "Make supertag",
      "Lock",
      "Search everything…",
      "Open in panel",
      "Open with: Outline",
      "Open with: Chart",
      "Copy node ID",
      "Copy as…",
      "Indent",
      "Outdent",
      "Move to…",
      "Move and leave reference…",
      "Pin",
      "Show debug fields",
      "View as: List",
      "View as: Table",
      "View as: Board",
      "View as: Cards",
      "View as: List with detail",
      "View as: Calendar",
      "Filter…",
      "Count words",
      "Delete node",
    ]);
  });

  it("offers a tag that extends a supertag, and drops Make supertag, keeping the rest in order", async () => {
    await open("t.super");
    expect(labels()).toEqual([
      "Add tag",
      "Make your own tag that extends this",
      "Turn into query",
      "Turn into reference…",
      "Add field",
      "Add description",
      "Set field…",
      "Lock",
      "Search everything…",
      "Open in panel",
      "Open with: Outline",
      "Open with: Chart",
      "Copy node ID",
      "Copy as…",
      "Indent",
      "Outdent",
      "Move to…",
      "Move and leave reference…",
      "Pin",
      "Show debug fields",
      "View as: List",
      "View as: Table",
      "View as: Board",
      "View as: Cards",
      "View as: List with detail",
      "View as: Calendar",
      "Filter…",
      "Count words",
      "Delete node",
    ]);
  });

  it("offers Add chart on a query node, after its views, and not on a plain node", async () => {
    await open("n.query");
    expect(labels()).toContain("Add chart");
    expect(labels().indexOf("Add chart")).toBe(labels().indexOf("Filter…") - 1);
    await open("n.plain");
    expect(labels()).not.toContain("Add chart");
  });

  it("Edit query opens a query node's tucked builder, and then offers to hide it", async () => {
    await open("n.plain");
    expect(labels()).not.toContain("Edit query");
    expect(rowClosed("n.query")).toBe(true);
    await open("n.query");
    const row = [...dom.document.querySelectorAll('[data-palette-list="true"] button')].find(
      (b) => b.textContent.trim() === "Edit query",
    ) as HTMLElement | undefined;
    await act(async () => {
      present(row, "edit query row").click();
    });
    expect(useOutlineStore.getState().queryBuilders["n.query"]?.open).toBe(true);
    // The builder is drawn under the row, so a closed row is opened to show it.
    expect(rowClosed("n.query")).toBe(false);
    await open("n.query");
    expect(labels()).toContain("Hide query");
    expect(labels()).not.toContain("Edit query");
  });

  it("drops Turn into query on a node that already is one", async () => {
    await open("n.query");
    expect(labels()).not.toContain("Turn into query");
    expect(labels()[1]).toBe("Turn into reference…");
  });

  it.each([
    {
      command: "Group by…",
      choice: "Status",
      field: SYSTEM_IDS.viewGroupField,
      value: "sys.f.test-status",
    },
    {
      command: "Sort by…",
      choice: "Name",
      field: SYSTEM_IDS.viewSortField,
      value: SYSTEM_IDS.nodeTextField,
    },
  ])(
    "$command on a reference writes the board setting on its target",
    async ({ command, choice, field, value }) => {
      const [board, view] = framedAs(
        wire({ id: "n.board", text: "Board", children: ["n.zebra", "n.alpine"] }),
        "board",
      );
      const status = wire({
        id: "sys.f.test-status",
        text: "Status",
        props: {
          [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }],
          [SYSTEM_IDS.fieldTypeField]: [fieldTypeValue("text")],
        },
      });
      const tag = wire({
        id: "t.board-row",
        text: "Board row",
        props: {
          [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
          [SYSTEM_IDS.fieldsField]: [{ t: "ref", v: status.id }],
        },
      });
      const props = {
        [SYSTEM_IDS.typeField]: [{ t: "ref" as const, v: tag.id }],
        [status.id]: [{ t: "str" as const, v: "Doing" }],
      };
      const zebra = wire({ id: "n.zebra", text: "Zebra", props });
      const alpine = wire({ id: "n.alpine", text: "Alpine", props });
      const reference = ctxRefWire("n.board-ref", board.id);
      useGraphStore
        .getState()
        .hydrateFromWire(
          [...graph(), ...viewFieldNodes, board, view, status, tag, zebra, alpine, reference],
          2,
          "fixtures",
        );
      const undoDepth = useGraphStore.getState().undoStack.length;
      await open(reference.id);
      await pick(command);
      expect(outlineNodes().get(view.id)?.props[field]).toBeUndefined();
      await pick(choice);
      await vi.waitFor(() =>
        expect(outlineNodes().get(view.id)?.props[field]).toEqual([{ t: "ref", v: value }]),
      );
      expect(outlineNodes().get(reference.id)?.props).toEqual(reference.props);
      expect(useGraphStore.getState().undoStack).toHaveLength(undoDepth + 1);
      const nodes = outlineNodes();
      const schema = browserHost().schema();
      const keys = providedFrameViews().map(({ key }) => key);
      const resolved = present(frameViewOf(nodes.get(board.id), schema, keys), "board view");
      const rows = frameRows({ frameId: board.id, nodes, schema, view: resolved });
      if (field === SYSTEM_IDS.viewGroupField) {
        expect(rows.columns[0]?.key).toBe("str:Doing");
      } else {
        expect(rows.rendered.map(({ id }) => id)).toEqual([alpine.id, zebra.id]);
      }
    },
  );

  it("Add value… adds a value to a field the row draws, where the row draws it", async () => {
    const outline = dom.document.createElement("div");
    dom.document.body.appendChild(outline);
    const rows = createRoot(outline as unknown as HTMLDivElement);
    try {
      await act(async () => {
        rows.render(<NodeBlock nodeId="n.noted" instanceKey="row/n.noted" depth={0} />);
      });
      useOutlineStore.setState({ selectedNodeId: "n.noted", selectedInstanceKey: "row/n.noted" });
      await act(async () => {
        root.render(<NodeCommandPalette onClose={() => {}} />);
      });
      expect(labels()).toContain("Add value…");
      await pick("Add value…");
      expect(labels()).toEqual(["note"]);
      await pickTag("f.note");
      // The field's own "+": a new slot to type the next value in, open.
      await vi.waitFor(() =>
        expect(
          outline.querySelector('[contenteditable="true"]')?.getAttribute("data-placeholder"),
        ).toBe("Enter to add another · Esc to finish"),
      );
    } finally {
      act(() => rows.unmount());
      outline.remove();
    }
  });

  it("offers Change reference target on a node that already is one, and repoints it", async () => {
    await open("n.ref");
    expect(labels()).not.toContain("Turn into reference…");
    expect(labels()).toContain("Change reference target…");
    await pick("Change reference target…");
    await pickTag("n.inbox");
    // The same write Turn into reference… makes: the reference's target field, replaced.
    await vi.waitFor(() =>
      expect(
        useGraphStore.getState().wireNodes.find((n) => n.id === "n.ref")?.props[
          SYSTEM_IDS.refTargetField
        ],
      ).toEqual([{ t: "ref", v: "n.inbox" }]),
    );
  });

  it("opens at a page's title, where the page's node is active", async () => {
    const key = pageTitleInstanceKey("t.super", MAIN_OUTLINE_HOST);
    anchor("t.super", key);
    useOutlineStore.setState({ activeNodeId: "t.super", activeInstanceKey: key });
    await act(async () => {
      root.render(<NodeCommandPalette onClose={() => {}} />);
    });
    expect(labels()).toContain("Make your own tag that extends this");
  });

  it("gives the caret back to the text it was opened from, or what was selected there", async () => {
    const editor = dom.document.createElement("div") as unknown as HTMLElement;
    editor.contentEditable = "true";
    editor.tabIndex = -1;
    dom.document.body.appendChild(editor as unknown as never);
    const draw = (text: string) =>
      renderInlineMarkdown(editor, text, {
        read: ({ id, label }) => ({ name: label ?? id, state: "live" }),
        ink: () => null,
      });
    draw("Plain **node** here");
    const range = () => dom.document.getSelection().getRangeAt(0);
    const held = async (before: () => void, while_: () => void = () => {}) => {
      editor.focus();
      before();
      await open("n.plain");
      dom.document.getSelection().removeAllRanges();
      expect(dom.document.activeElement).not.toBe(editor);
      while_();
      await act(async () => root.render(null));
      expect(dom.document.activeElement).toBe(editor);
    };

    await held(() => setCaretSerializedOffset(editor, 9));
    expect(getCaretSerializedOffset(editor)).toBe(9);
    // Drawn again meanwhile, as when a command wrote the row.
    await held(
      () => setCaretSerializedOffset(editor, 3),
      () => draw("Plain **node**, tagged"),
    );
    expect(getCaretSerializedOffset(editor)).toBe(3);
    const text = editor.firstChild as unknown as Text;
    await held(() =>
      dom.document.getSelection().setBaseAndExtent(text as never, 1, text as never, 4),
    );
    expect(range().toString()).toBe("lai");
  });

  it("keeps Tab going round its own controls, never out to the page", async () => {
    await open("n.plain");
    const focused = () => present(dom.document.activeElement, "the focus");
    /** Press Tab at the focus; whether the menu moved it on, which the browser does not here. */
    const tab = (shiftKey = false) => {
      const pressed = new dom.KeyboardEvent("keydown", {
        key: "Tab",
        shiftKey,
        bubbles: true,
        cancelable: true,
      });
      act(() => void focused().dispatchEvent(pressed));
      return pressed.defaultPrevented;
    };
    // The commands: the filter is the one control, and keeps the keys.
    const filter = focused();
    expect(filter.tagName).toBe("INPUT");
    expect([tab(), tab(true)]).toEqual([true, true]);
    expect(focused()).toBe(filter);
    // A step: from the filter round to the way back to the commands, and back.
    await pick("Add tag");
    expect(focused().tagName).toBe("INPUT");
    expect(tab()).toBe(true);
    expect(focused().textContent).toBe("Commands");
    expect(tab(true)).toBe(true);
    expect(focused().tagName).toBe("INPUT");
  });

  it("opened at a step, Escape closes it; a step picked here goes back to the commands", async () => {
    const dialog = () =>
      dom.document.querySelector('[role="dialog"]')?.getAttribute("aria-label") ?? null;
    const says = () => dom.document.querySelector('[role="dialog"]')?.textContent ?? "";
    const wayBack = () =>
      [...dom.document.querySelectorAll('[role="dialog"] button')].some(
        (button) => button.textContent === "Commands",
      );
    /** Open it on a row at `step`, or at its commands; how often it was closed. */
    const openAt = async (step?: string) => {
      const closed = vi.fn();
      anchor("n.plain");
      useOutlineStore.setState({ selectedNodeId: "n.plain", selectedInstanceKey: "row/n.plain" });
      useUiStore.getState().setNodePaletteOpen(true, step);
      await act(async () => root.render(<NodeCommandPalette key={step} onClose={closed} />));
      return closed;
    };
    const escape = () =>
      press(dom, dom.document.activeElement as unknown as Element | null, { key: "Escape" });

    // Opened at a step by "/", ⌘K or a key: no commands were on the way.
    const direct = await openAt("outline.add-tag");
    expect([dialog(), wayBack()]).toEqual(["Add tag", false]);
    expect(says()).toContain("esc close");
    await escape();
    expect(direct).toHaveBeenCalledTimes(1);
    expect(dialog()).toBe("Add tag");

    const commands = await openAt();
    expect(says()).toContain("esc close");
    await pick("Add tag");
    expect([dialog(), wayBack()]).toEqual(["Add tag", true]);
    expect(says()).toContain("esc back");
    await escape();
    expect(dialog()).toBe("Node commands");
    expect(commands).not.toHaveBeenCalled();
    await escape();
    expect(commands).toHaveBeenCalledTimes(1);
  });

  it("Add tag opens the tag picker step", async () => {
    await open("n.plain");
    const row = [...dom.document.querySelectorAll('[data-palette-list="true"] button')].find(
      (b) => b.textContent.trim() === "Add tag",
    ) as HTMLElement | undefined;
    await act(async () => {
      present(row, "add tag row").click();
    });
    const input = dom.document.querySelector('[role="dialog"] input') as unknown as
      | HTMLInputElement
      | undefined;
    expect(present(input, "picker input").placeholder).toBe("Search or name a tag...");
    expect(dom.document.querySelector('[role="dialog"]')?.getAttribute("aria-label")).toBe(
      "Add tag",
    );
  });

  describe("a command answers its writes", () => {
    // What a command zooms to or opens beside is the workspace's: put it back.
    let workspace: ReturnType<typeof useWorkspaceStore.getState>;
    beforeEach(() => {
      workspace = useWorkspaceStore.getState();
    });
    afterEach(() => useWorkspaceStore.setState(workspace, true));

    /**
     * Run the command labelled `label` about `nodeId` as a / pick runs it,
     * in one gesture (`PageWrites.together`), and answer how many undo steps
     * it left.
     */
    async function runAsPick(nodeId: string, label: string): Promise<number> {
      // The seed's nodes these commands write through: the extends field and the Views list.
      useGraphStore
        .getState()
        .hydrateFromWire(
          [...graph(), ...viewFieldNodes, seeded(SYSTEM_IDS.extendsField)],
          1,
          "fixtures",
        );
      const host = browserHost();
      const listed = host.nodeCommands(
        { nodeId, frameId: nodeId, nodeIds: [nodeId] },
        { close: () => {}, openStep: () => {} },
      );
      const command = present(
        listed.find((c) => c.label === label || c.label.startsWith(label)),
        label,
      );
      const before = useGraphStore.getState().undoStack.length;
      await act(async () => {
        await host.writes.together(command.run);
      });
      return useGraphStore.getState().undoStack.length - before;
    }

    it("Make supertag: written when it answers, one undo step", async () => {
      expect(await runAsPick("n.plain", "Make supertag")).toBe(1);
      expect(typesOf("n.plain")).toContain(SYSTEM_IDS.tag);
      await act(() => mutations.undo());
      expect(typesOf("n.plain")).not.toContain(SYSTEM_IDS.tag);
    });

    it("Make your own tag that extends this: written when it answers, one undo step", async () => {
      expect(await runAsPick("t.super", "Make your own tag that extends this")).toBe(1);
      expect(mine()).toHaveLength(1);
      await act(() => mutations.undo());
      expect(mine()).toHaveLength(0);
    });

    it("View as: written when it answers, one undo step", async () => {
      const views = () => nodeOf("n.plain")?.props[SYSTEM_IDS.viewsField] ?? [];
      expect(await runAsPick("n.plain", "View as: Table")).toBe(1);
      expect(views()).toHaveLength(1);
      await act(() => mutations.undo());
      expect(views()).toHaveLength(0);
    });

    it("Add chart: its view node is one undo step, made when it answers", async () => {
      const views = () => nodeOf("n.query")?.props[SYSTEM_IDS.viewsField] ?? [];
      expect(await runAsPick("n.query", "Add chart")).toBe(1);
      const [view] = views();
      expect(view).toBeDefined();
      expect(nodeOf(String(view?.v))).toBeDefined();
      await act(() => mutations.undo());
      expect(views()).toHaveLength(0);
      expect(nodeOf(String(view?.v))).toBeUndefined();
    });

    it("Add chart refused: the write path says why, once", async () => {
      // No Views list or views field to file the chart in: view.propose refuses it.
      useGraphStore.getState().hydrateFromWire(graph(), 1, "fixtures");
      useUiStore.setState({ toasts: [] });
      const host = browserHost();
      const command = present(
        host
          .nodeCommands(
            { nodeId: "n.query", frameId: "n.query", nodeIds: ["n.query"] },
            { close: () => {}, openStep: () => {} },
          )
          .find((c) => c.label === "Add chart"),
        "Add chart",
      );
      await act(async () => {
        await command.run();
      });
      const told = useUiStore.getState().toasts;
      expect(told.reduce((n, t) => n + t.count, 0)).toBe(1);
      expect(nodeOf("n.query")?.props[SYSTEM_IDS.viewsField] ?? []).toHaveLength(0);
    });
  });
});

/**
 * ⌘K, the page's search, finds what the node menu offers the node it acts on
 * — the selected row, else the page's node — beside the graph, each marked
 * with that node. A tag's own page is where a person meets "Make your own tag
 * that extends this", so it is found there with nothing selected.
 */
describe("the global palette on a page", () => {
  let dom: Window;
  let container: HTMLDivElement;
  let root: Root;

  beforeAll(() => {
    // The page's routes too: a pane opened at a node names it by its route.
    syncPagePlugins([
      outlineUiPlugin,
      collectionsUiPlugin,
      chartUiPlugin,
      layoutUiPlugin,
      ontologyUiPlugin,
      settingsUiPlugin,
    ]);
    dom = new Window();
    const g = globalThis as Record<string, unknown>;
    g.window = dom;
    g.document = dom.document;
    g.HTMLElement = dom.HTMLElement;
    g.Node = dom.Node;
    g.CSS = { escape: (s: string) => s };
  });

  beforeEach(() => {
    seed();
    // ⌘K's own "Filter…", whose node face the node menu offers.
    const filter = {
      id: SYSTEM_IDS.cmdViewFilter,
      text: "Filter…",
      props: { [SYSTEM_IDS.typeField]: [{ t: "ref" as const, v: SYSTEM_IDS.command }] },
    };
    useGraphStore.getState().hydrateFromWire([...graph(), wire(filter)], 2, "fixtures");
    useGraphStore.setState({ rootNodeId: "t.super" });
    container = dom.document.createElement("div") as unknown as HTMLDivElement;
    dom.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
    // The page's title, where the page's node is shown and its menu opens.
    title = dom.document.createElement("div");
    title.setAttribute("data-menu-anchor", pageTitleInstanceKey("t.super", MAIN_OUTLINE_HOST));
    dom.document.body.appendChild(title);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    title.remove();
    vi.restoreAllMocks();
  });

  let title: InstanceType<typeof dom.HTMLElement>;

  async function openPalette() {
    await act(async () => {
      root.render(<CommandPalette onClose={() => {}} />);
    });
  }

  const paletteInput = () =>
    dom.document.querySelector(
      '[aria-label="Search and open"] input',
    ) as unknown as HTMLInputElement | null;

  /** Search it: with nothing typed it shows where the person has been. */
  const search = (text: string) => typeInto(dom, paletteInput(), text);

  /** Each row it shows: its element, its text, and the note that says whose it is. */
  const shownRows = () =>
    [...dom.document.querySelectorAll('[role="option"]')].map((option) => ({
      element: option as unknown as HTMLElement,
      text: option.querySelector("[title]")?.getAttribute("title"),
      note: option.querySelector("[data-picker-note]")?.textContent,
    }));

  const row = (text: string) =>
    present(
      shownRows().find((shown) => shown.text === text),
      `palette row ${text}`,
    );

  it("reads the nodes' names once it is shown, ahead of a query", async () => {
    vi.useFakeTimers();
    try {
      const names = vi.spyOn(paletteIndexOf(useGraphStore.getState().wireNodes), "nodes");
      await openPalette();
      const opening = names.mock.calls.length;
      vi.advanceTimersByTime(100);
      expect(names).toHaveBeenCalledTimes(opening + 1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("finds the page's node's commands, marked with the node", async () => {
    await openPalette();
    await search("extends this");
    expect(row("Make your own tag that extends this").note).toBe("project");
  });

  it("with nothing typed, leads to the node menu of the page's node", async () => {
    await openPalette();
    await act(async () => row("Commands for project…").element.click());
    expect(useUiStore.getState().nodePaletteOpen).toBe(true);
    expect(pageEditor().getState().selectedNodeId).toBe("t.super");
  });

  it("opens with the words the node menu handed it", async () => {
    useUiStore.getState().setGlobalPaletteOpen(true, "Plain node");
    await openPalette();
    expect(paletteInput()?.value).toBe("Plain node");
    expect(shownRows()[0]?.text).toBe("Plain node");
  });

  it("names the row the keys are on, and says what found nothing", async () => {
    await openPalette();
    await search("Plain node");
    const named = paletteInput()?.getAttribute("aria-activedescendant") ?? "";
    expect(dom.document.getElementById(named)?.getAttribute("aria-selected")).toBe("true");
    await search("zzz qqq");
    expect(shownRows()).toEqual([]);
    expect(container.textContent).toContain("No node has all of: zzz qqq");
  });

  it("shows no node's id", async () => {
    await openPalette();
    await search("Plain node");
    expect(row("Plain node").element.textContent).not.toContain("n.plain");
  });

  it("acts on the node a pane is opened at, as on the zoom", async () => {
    useGraphStore.setState({ rootNodeId: WORKSPACE_ROOT_ID });
    const before = useWorkspaceStore.getState();
    useWorkspaceStore.setState({
      layout: singlePane({ id: "p.node", path: "/node/t.super" }),
      focused: "p.node",
    });
    // The page's title is that pane's, where its menu opens.
    title.setAttribute(
      "data-menu-anchor",
      pageTitleInstanceKey("t.super", outlineHostOfPane("p.node")),
    );
    try {
      await openPalette();
      await search("extends this");
      expect(row("Make your own tag that extends this").note).toBe("project");
    } finally {
      useWorkspaceStore.setState({ layout: before.layout, focused: before.focused });
    }
  });

  it("lists a global command once, as the node's face of it", async () => {
    await openPalette();
    await search("Filter");
    const filters = shownRows().filter(({ text }) => text === "Filter…");
    expect(filters.map(({ note }) => note)).toEqual(["project"]);
  });

  it("lists no node's commands where its menu cannot open, and the global ones stand", async () => {
    // A page that shows its node with no title: a canvas, a graph.
    title.remove();
    await openPalette();
    expect(shownRows().map(({ text }) => text)).not.toContain("Commands for project…");
    await search("extends this");
    expect(shownRows()).toEqual([]);
    await search("Filter");
    expect(row("Filter…").note).toBeUndefined();
  });

  it("runs one on the page's node", async () => {
    const defineTag = vi.spyOn(browserHost().writes, "defineTag").mockResolvedValue(null);
    await openPalette();
    await search("extends this");
    await act(async () => row("Make your own tag that extends this").element.click());
    expect(defineTag).toHaveBeenCalledWith("my project", ["t.super"]);
  });

  it.each([
    { path: "/", zoom: "t.super", parent: "t.super" },
    { path: "/", zoom: WORKSPACE_ROOT_ID, parent: undefined },
    { path: "/node/n.inbox", zoom: "t.super", parent: "n.inbox" },
    {
      path: outlinePath({ scope: ontologyPath("t.super"), zoom: "n.inbox" }),
      zoom: "t.super",
      parent: "n.inbox",
    },
    { path: SETTINGS_PATH, zoom: "t.super", parent: undefined },
  ])(
    "Alt+Enter saves and opens a query from $path (outline at $zoom)",
    async ({ path, zoom, parent }) => {
      const before = useWorkspaceStore.getState();
      useGraphStore.setState({ rootNodeId: zoom });
      useWorkspaceStore.setState({
        layout: singlePane({ id: "p.search", path }),
        focused: "p.search",
      });
      const add = vi.spyOn(browserHost().writes, "addMatchingNode");
      try {
        await openPalette();
        const text = 'Project "notes"';
        await search(text);
        expect(container.textContent).toContain(`${keyHint({ alt: true }, "Enter")} to save`);
        await press(dom, paletteInput(), { key: "Enter", altKey: true });
        await vi.waitFor(() => {
          const { rootNodeId: id, wireNodes } = useGraphStore.getState();
          expect(wireNodes.find((node) => node.children.includes(id))?.id).toBe(parent);
          const value = outlineNodes().get(id)?.props[SYSTEM_IDS.queryField]?.[0]?.v;
          expect(value).toEqual(expect.stringContaining("kb/includes-ci?"));
          expect(value).toEqual(expect.stringContaining(JSON.stringify(text)));
        });
        if (parent === undefined) expect(add.mock.calls[0]?.[0]).not.toHaveProperty("parent");
      } finally {
        useWorkspaceStore.setState({ layout: before.layout, focused: before.focused });
      }
    },
  );

  it("hands a command that asks for a step to the node menu at the page's title", async () => {
    await openPalette();
    await search("Add tag");
    await act(async () => row("Add tag").element.click());
    expect(pageEditor().getState().selectedNodeId).toBe("t.super");
    expect(pageEditor().getState().selectedInstanceKey).toBe(
      pageTitleInstanceKey("t.super", MAIN_OUTLINE_HOST),
    );
    expect(useUiStore.getState().nodePaletteStep).toBe("outline.add-tag");
  });
});
