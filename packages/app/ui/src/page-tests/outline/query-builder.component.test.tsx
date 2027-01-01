/**
 * The query builder (docs/brainstorms/2026-10-20-query-builder), driven
 * through the real results section, store and engine: what is asserted is
 * what `sys.f.query` holds after a gesture, what the tabs offer for what it
 * holds, and the count of the one answer the results read.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { isQueryNode, present, fieldTypeValue, SYSTEM_IDS } from "@kb/model";
import type { WireNode } from "@kb/contracts";
import { bundledSeed } from "@kb/bundled";
import { installDomGlobals, type InstalledDom } from "@kb/ui-test-kit";
import {
  browserHost,
  currentContributions,
  PaletteStepPoint,
  providedFrameViews,
  schemaOf,
  syncUiPlugins,
} from "@kb/ui-sdk";
import { OutlineListView } from "@kb/views";
import {
  collectVisibleInstances,
  NodeCommandPalette,
  outlineNodes,
  QueryResultsSection,
  useOutlineStore,
  ViewControl,
} from "@kb/outline-ui";
import { outlineUiPlugin } from "@/test-support/outline-plugin";
import { useGraphStore } from "@/stores/graph.store";
import { useUiStore } from "@/stores/ui.store";
import { resetOutlineStore } from "@/test-support/outline-store";
import { syncPagePlugins } from "@/test-support/page-plugins";
import { DEFAULT_QUERY_EDN } from "@/lib/query-node";
import { framedAs } from "@/fixtures/view-fields";
import { ctxRefWire } from "@/fixtures/contextual-ref";

const ISO = "2026-10-01T00:00:00.000Z";

async function click(el: HTMLElement) {
  await act(async () => {
    el.click();
  });
}
const wire = (partial: Pick<WireNode, "id" | "text"> & Partial<WireNode>): WireNode => ({
  props: {},
  children: [],
  createdAt: ISO,
  updatedAt: ISO,
  ...partial,
});
const ref = (v: string) => ({ t: "ref" as const, v });
const isField = { [SYSTEM_IDS.typeField]: [ref(SYSTEM_IDS.field)] };

const QUERY = "n.query";

/** A todo tag templating status and due, its instances, and a query node. */
function graph(edn: string): WireNode[] {
  return [
    ...bundledSeed(ISO).filter((node) => !isQueryNode(node)),
    wire({
      id: "f.status",
      text: "status",
      children: ["s.doing", "s.done"],
      props: { ...isField, [SYSTEM_IDS.fieldTypeField]: [fieldTypeValue("ref")] },
    }),
    wire({ id: "s.doing", text: "Doing" }),
    wire({ id: "s.done", text: "Done" }),
    wire({
      id: "f.due",
      text: "due",
      props: { ...isField, [SYSTEM_IDS.fieldTypeField]: [fieldTypeValue("date")] },
    }),
    wire({
      id: "f.est",
      text: "estimate",
      props: { ...isField, [SYSTEM_IDS.fieldTypeField]: [fieldTypeValue("number")] },
    }),
    wire({
      id: "f.note",
      text: "note",
      props: { ...isField, [SYSTEM_IDS.fieldTypeField]: [fieldTypeValue("text")] },
    }),
    wire({
      id: "t.todo",
      text: "todo",
      props: {
        [SYSTEM_IDS.typeField]: [ref(SYSTEM_IDS.tag)],
        [SYSTEM_IDS.fieldsField]: [ref("f.status"), ref("f.due")],
      },
    }),
    wire({
      id: "n.a",
      text: "Ship it",
      props: {
        [SYSTEM_IDS.typeField]: [ref("t.todo")],
        "f.status": [ref("s.doing")],
        "f.est": [{ t: "num", v: 3 }],
      },
    }),
    wire({
      id: "n.b",
      text: "Write it",
      props: { [SYSTEM_IDS.typeField]: [ref("t.todo")], "f.status": [ref("s.done")] },
    }),
    wire({ id: "n.c", text: "Retro notes", props: { "f.note": [{ t: "str", v: "kept" }] } }),
    wire({
      id: QUERY,
      text: "Open work",
      props: { [SYSTEM_IDS.queryField]: [{ t: "str", v: edn }] },
    }),
  ];
}

/** `nodes` with the query shown as a list whose view leaves out what does not hold `words`. */
const listFiltered = (nodes: WireNode[], words: string): WireNode[] =>
  nodes.flatMap((node) =>
    node.id === QUERY
      ? framedAs(node, "list", {
          [SYSTEM_IDS.viewFilterField]: [{ t: "str", v: `{:text ${JSON.stringify(words)}}` }],
        })
      : [node],
  );

/** What the query node stores now. */
const stored = (): string => {
  const [value] = outlineNodes().get(QUERY)?.props[SYSTEM_IDS.queryField] ?? [];
  return value?.t === "str" ? value.v : "";
};

const TODO_EDN = `[:find ?id :where [?n :node/id ?id] [?a1 :node/id "t.todo"] [?n :node/is ?a1]]`;

describe("the query builder", () => {
  let dom: InstalledDom;
  let container: HTMLDivElement;
  let root: Root;

  beforeAll(() => {
    syncPagePlugins([outlineUiPlugin]);
    dom = installDomGlobals();
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterAll(() => {
    delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
    dom.restore();
    syncUiPlugins([]);
  });

  /**
   * The query node's results section, under its view control, holding `edn`.
   * The builder is opened first unless `open` is "default", which leaves it
   * to what the query says (`query-builder/open.ts`).
   */
  async function mount(
    edn: string,
    open: boolean | "default" = true,
    also: (nodes: WireNode[]) => WireNode[] = (nodes) => nodes,
  ) {
    resetOutlineStore();
    if (open !== "default") useOutlineStore.getState().setQueryBuilder(QUERY, { open });
    useGraphStore.getState().hydrateFromWire(also(graph(edn)), 1, "fixtures");
    await act(async () => {
      root.render(
        <>
          <ViewControl frameId={QUERY} view={OutlineListView} by={null} />
          <QueryResultsSection
            nodeId={QUERY}
            depth={0}
            view={OutlineListView}
            renderNode={({ nodeId }) => <div key={nodeId} data-result={nodeId} />}
          />
        </>,
      );
    });
    // The builder is a chunk of its own.
    await act(() => vi.dynamicImportSettled());
    await answered();
  }

  /** Wait for the engine to answer the stored query, and the page to draw it. */
  async function answered() {
    await act(async () => {
      await useGraphStore
        .getState()
        .queries?.settle((run) => run(stored()))
        .catch(() => undefined);
    });
  }

  beforeEach(() => {
    container = dom.window.document.createElement("div") as unknown as HTMLDivElement;
    dom.window.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const $ = (selector: string): HTMLElement | null =>
    container.querySelector<HTMLElement>(selector);
  const ednEditor = () => present(container.querySelector("textarea"), "EDN editor");
  const tabs = () => [...container.querySelectorAll('[role="tab"]')].map((t) => t.textContent);
  const slot = (name: string): HTMLElement =>
    present(
      [...container.querySelectorAll<HTMLElement>("[data-qb-slot]")].find(
        (b) => b.getAttribute("aria-label")?.startsWith(name) === true,
      ),
      `slot ${name}`,
    );
  const results = () =>
    [...container.querySelectorAll("[data-result]")].map((r) => r.getAttribute("data-result"));
  const count = () => $("[data-qb-count]")?.textContent ?? null;

  /** Type `text` into `field`, replacing what it holds: the focused input when none is named. */
  async function type(text: string, field?: HTMLInputElement | HTMLTextAreaElement) {
    const input = present(
      field ?? (dom.window.document.activeElement as unknown as HTMLInputElement | null),
      "focused input",
    );
    await act(async () => {
      // React tracks the value it last set through the element's own
      // setter; the prototype's leaves that tracker behind, so it sees a
      // change. A textarea's change is read on keyup as well as on input.
      Reflect.set(Object.getPrototypeOf(input) as object, "value", text, input);
      input.dispatchEvent(new dom.window.Event("input", { bubbles: true }) as unknown as Event);
      input.dispatchEvent(
        new dom.window.KeyboardEvent("keyup", { bubbles: true }) as unknown as Event,
      );
    });
  }

  async function key(
    target: Element,
    k: string,
    init: { metaKey?: boolean; shiftKey?: boolean } = {},
  ) {
    await act(async () => {
      target.dispatchEvent(
        new dom.window.KeyboardEvent("keydown", {
          key: k,
          bubbles: true,
          cancelable: true,
          ...init,
        }) as unknown as Event,
      );
    });
  }

  /** Pick the row labelled `label` in the open picker. */
  async function pick(label: string) {
    const option = present(
      [...container.ownerDocument.querySelectorAll<HTMLElement>('[role="option"]')].find(
        (o) => o.textContent.trim() === label,
      ),
      `option ${label}`,
    );
    await click(option);
  }

  it.each(["tag", "reference", "Escape"])("Turn into query (%s)", async (choice) => {
    resetOutlineStore();
    useUiStore.getState().setNodePaletteOpen(false);
    const nodeId = "n.c";
    const reference = ctxRefWire("n.retro-reference", nodeId);
    const rowId = choice === "reference" ? reference.id : nodeId;
    const instanceKey = `row/${rowId}`;
    const task = wire({
      id: "t.task",
      text: "task",
      props: { [SYSTEM_IDS.typeField]: [ref(SYSTEM_IDS.tag)] },
    });
    useGraphStore
      .getState()
      .hydrateFromWire([...graph(DEFAULT_QUERY_EDN), task, reference], 1, "fixtures");
    useOutlineStore.setState({ selectedNodeId: rowId, selectedInstanceKey: instanceKey });
    const before = useGraphStore.getState().wireNodes;
    const undoDepth = useGraphStore.getState().undoStack.length;
    await act(async () => {
      root.render(
        <>
          <div data-menu-anchor={instanceKey} />
          <NodeCommandPalette onClose={() => {}} />
        </>,
      );
    });
    await pick("Turn into query");
    const step = present(
      container.ownerDocument.querySelector('[aria-label="Find nodes tagged…"]'),
      "tag step",
    );
    expect(useGraphStore.getState().wireNodes).toEqual(before);
    const input = present(step.querySelector("input"), "tag input");

    if (choice === "Escape") {
      await key(input, "Escape");
      expect(container.ownerDocument.querySelector('[aria-label="Find nodes tagged…"]')).toBeNull();
      expect(useGraphStore.getState().wireNodes).toEqual(before);
      expect(useGraphStore.getState().undoStack).toHaveLength(undoDepth);
      return;
    }

    await type("a tag nobody made", input);
    expect(step.querySelector('[role="option"]')).toBeNull();
    await key(input, "Enter");
    expect(useGraphStore.getState().wireNodes).toEqual(before);

    await type("task", input);
    // The tag picker's row shows its usage after the label, so the tag is
    // picked by id.
    await click(present(step.querySelector('[data-picker-id="t.task"]'), "task option"));
    await vi.waitFor(() => {
      const node = present(outlineNodes().get(nodeId), nodeId);
      const [value] = node.props[SYSTEM_IDS.queryField] ?? [];
      expect(value?.t).toBe("str");
      expect(value?.v).toContain(':node/id "t.task"');
      expect(value?.v).toContain(":f/sys.f.type");
      expect(node.props[SYSTEM_IDS.typeField]).toBeUndefined();
    });
    expect(outlineNodes().get(reference.id)?.props).toEqual(reference.props);
    const commands = browserHost().nodeCommands(
      { nodeId: rowId, frameId: rowId, nodeIds: [rowId] },
      { close: () => {}, openStep: () => {} },
    );
    expect(commands.map(({ id }) => id)).not.toContain("turn-query");
    expect(useGraphStore.getState().wireNodes).toHaveLength(before.length);
    expect(useGraphStore.getState().undoStack).toHaveLength(undoDepth + 1);
    await act(async () => {
      expect(await browserHost().writes.undo()).toBe(true);
    });
    expect(outlineNodes().get(nodeId)?.props).toEqual(
      before.find((node) => node.id === nodeId)?.props,
    );
  });

  it("Turn into query keeps a query another tab saved while the tag picker was open", async () => {
    resetOutlineStore();
    const nodeId = "n.c";
    const task = wire({
      id: "t.task",
      text: "task",
      props: { [SYSTEM_IDS.typeField]: [ref(SYSTEM_IDS.tag)] },
    });
    // The picker opened on a plain node; another tab has since saved a query on it.
    const theirs = { t: "str" as const, v: '[:find ?id :where [?n :node/text "theirs"]]' };
    useGraphStore.getState().hydrateFromWire(
      [...graph(DEFAULT_QUERY_EDN), task].map((node) =>
        node.id === nodeId
          ? { ...node, props: { ...node.props, [SYSTEM_IDS.queryField]: [theirs] } }
          : node,
      ),
      2,
      "api",
    );
    const saved = useGraphStore.getState().wireNodes;
    const undoDepth = useGraphStore.getState().undoStack.length;
    const findTagged = present(
      currentContributions(PaletteStepPoint).find(({ id }) => id === "outline.find-tagged"),
      "find-tagged step",
    ).value;
    await act(async () => {
      await findTagged.commit({
        targetNodeId: nodeId,
        targetNodeIds: [nodeId],
        schema: schemaOf(useGraphStore.getState()),
        pickedId: task.id,
        creating: false,
        name: "task",
        alternate: false,
        writes: browserHost().writes,
      });
    });
    expect(outlineNodes().get(nodeId)?.props[SYSTEM_IDS.queryField]).toEqual([theirs]);
    expect(useGraphStore.getState().wireNodes).toEqual(saved);
    expect(useGraphStore.getState().undoStack).toHaveLength(undoDepth);
  });

  it("a new query node opens on Conditions, with nothing said yet and every node counted", async () => {
    await mount(DEFAULT_QUERY_EDN, "default");
    expect(tabs()).toEqual(["Conditions", "EDN"]);
    expect($('[role="tab"][aria-selected="true"]')?.textContent).toBe("Conditions");
    expect(container.textContent).toContain("No conditions: every node matches.");
    // One answer: the count is the results' own, every node but the query node.
    expect(count()).toBe(`${results().length} nodes`);
    // Opening never writes.
    expect(stored()).toBe(DEFAULT_QUERY_EDN);
  });

  it("adding a condition writes the canonical EDN, and the results and count follow", async () => {
    await mount(DEFAULT_QUERY_EDN, "default");
    await click(present($('[data-qb-slot="add-condition"]'), "add condition"));
    // The new row's subject picker is open: the todo tag's fields come first.
    const offered = [...dom.window.document.querySelectorAll('[role="option"]')].map((o) =>
      o.textContent.trim(),
    );
    expect(offered.slice(0, 3)).toEqual(["has tag", "does not have tag", "text"]);
    await pick("has tag");
    // The tag slot opened next, with the add-tag step's candidates.
    await pick("todo");
    await vi.waitFor(() =>
      expect(stored()).toBe(
        '[:find ?id :where\n [?n :node/id ?id]\n [?a1 :node/id "t.todo"]\n [?n :node/is ?a1]]',
      ),
    );
    await answered();
    expect(results().toSorted((a, b) => (a ?? "").localeCompare(b ?? ""))).toEqual(["n.a", "n.b"]);
    expect(count()).toBe("2 nodes");
  });

  it("the fields of the tags the query names are offered first", async () => {
    await mount(TODO_EDN);
    await click(present($('[data-qb-slot="add-condition"]'), "add condition"));
    const offered = [...dom.window.document.querySelectorAll('[role="option"]')].map((o) =>
      o.textContent.trim(),
    );
    expect(offered.slice(0, 2).toSorted()).toEqual(["due", "status"]);
  });

  it("editing an operator and its values writes them; removing the row writes it away", async () => {
    await mount(TODO_EDN);
    await click(present($('[data-qb-slot="add-condition"]'), "add condition"));
    await pick("status");
    // The values slot opened next: the field's own picker, over its options.
    await pick("Done");
    await vi.waitFor(() => expect(stored()).toContain(":f/f.status"));
    await answered();
    expect(results()).toEqual(["n.b"]);

    await click(slot("operator"));
    await pick("is not");
    await vi.waitFor(() => expect(stored()).toContain("(not-join [?n]"));
    await answered();
    expect(results()).toEqual(["n.a"]);
    expect(count()).toBe("1 node");

    const rows = container.querySelectorAll('[aria-label="remove condition"]');
    await click(present(rows[1] as HTMLElement | undefined, "second row's remove"));
    await vi.waitFor(() => expect(stored()).toBe(printed(TODO_EDN)));
  });

  it("an edit beside a lifted condition with an empty operand keeps it written", async () => {
    const notes =
      '[:find ?id :where [?n :node/id ?id] [?n :f/f.note ?v1] [(kb/includes-ci? ?v1 "")]]';
    await mount(notes);
    // Every node with a note: an empty text is in every text.
    expect(results()).toEqual(["n.c"]);
    await click(present($('[data-qb-slot="add-condition"]'), "add condition"));
    await pick("has children");
    await vi.waitFor(() => expect(stored()).toContain(":node/child"));
    expect(stored()).toContain('[(kb/includes-ci? ?v1 "")]');
    await answered();
    expect(results()).toEqual([]);
    // The empty text is a text, shown as one.
    expect(slot("text").getAttribute("aria-label")).toBe('text: ""');
  });

  it("a query that does not lift says why and offers only the EDN tab", async () => {
    const raw = '[:find ?id :where [?n :node/id ?id] [(get-else $ ?n :f/room "") ?r]]';
    await mount(raw);
    expect(tabs()).toEqual(["EDN"]);
    expect($("[data-qb-unlifted]")?.textContent).toMatch(/^Can't show as conditions: .+\.$/);
    const editor = ednEditor();
    expect(editor.value).toBe(raw);
    // Nothing is rewritten.
    expect(stored()).toBe(raw);
  });

  it("a write from elsewhere is lifted again", async () => {
    await mount(DEFAULT_QUERY_EDN);
    expect(container.textContent).toContain("No conditions");
    await act(async () => {
      useGraphStore.getState().hydrateFromWire(graph(TODO_EDN), 2, "fixtures");
    });
    await answered();
    expect(slot("condition").getAttribute("aria-label")).toBe("condition: has tag");
    expect(slot("tag").getAttribute("aria-label")).toBe("tag: todo");
    expect(count()).toBe("2 nodes");
  });

  it("an undo shows the conditions of the query it restores, and the next edit builds on them", async () => {
    await mount(TODO_EDN);
    await click(slot("remove condition"));
    await vi.waitFor(() => expect(stored()).toBe(writtenEmpty()));
    expect(container.textContent).toContain("No conditions");
    await act(async () => {
      await browserHost().writes.undo();
    });
    await vi.waitFor(() => expect(stored()).toBe(TODO_EDN));
    await answered();
    expect(slot("tag").getAttribute("aria-label")).toBe("tag: todo");
    expect(count()).toBe("2 nodes");
    // The next edit is made to what is shown: has tag todo is kept.
    await click(present($('[data-qb-slot="add-condition"]'), "add condition"));
    await pick("has children");
    await vi.waitFor(() => expect(stored()).toContain(":node/child"));
    expect(stored()).toContain('"t.todo"');
  });

  it("shows the rows of an answer that names no node, and counts them as rows", async () => {
    await mount(`[:find ?stage (count ?n) :where [?n :f/f.status ?s] [?s :node/text ?stage]]`);
    const table = present($("[data-query-values] table"), "table of values");
    const [head, ...body] = [...table.querySelectorAll("tr")].map((row) =>
      [...row.children].map((cell) => cell.textContent).join(" | "),
    );
    expect(head).toBe("stage | count_n");
    expect(new Set(body)).toEqual(new Set(["Doing | 1", "Done | 1"]));
    expect(count()).toBe("2 rows");
    // The rows are no nodes: there is none to open, and none to add.
    expect(results()).toEqual([]);
    expect($("[data-add-row]")).toBeNull();
    expect(container.textContent).not.toContain("No results");
  });

  it("has no results when the only node an answer names is the query itself", async () => {
    await mount(`[:find ?id :where [?n :node/id ?id] [?n :node/text "Open work"]]`);
    expect($("[data-query-values]")).toBeNull();
    expect(container.textContent).toContain("No results");
    expect(count()).toBe("0 nodes");
  });

  it("the EDN tab writes the text as typed, and the last tab used is kept for the node", async () => {
    await mount(DEFAULT_QUERY_EDN);
    await click(present($('[data-qb-tab="edn"]'), "EDN tab"));
    expect(useOutlineStore.getState().queryBuilders[QUERY]?.tab).toBe("edn");
    const editor = ednEditor();
    await act(async () => {
      editor.focus();
    });
    await type(TODO_EDN, editor);
    expect(present($("[data-qb-count]"), "count").getAttribute("data-qb-count")).toBe("current");
    await key(editor, "Enter", { metaKey: true });
    await vi.waitFor(() => expect(stored()).toBe(TODO_EDN));
    await answered();
    expect(count()).toBe("2 nodes");
    // Remounted, the node opens where it was left.
    act(() => root.unmount());
    root = createRoot(container);
    await act(async () => {
      root.render(
        <QueryResultsSection
          nodeId={QUERY}
          depth={0}
          view={OutlineListView}
          renderNode={({ nodeId }) => <div key={nodeId} data-result={nodeId} />}
        />,
      );
    });
    expect($('[role="tab"][aria-selected="true"]')?.textContent).toBe("EDN");
  });

  it("Escape in the EDN tab puts the stored text back and writes nothing", async () => {
    await mount(TODO_EDN);
    await click(present($('[data-qb-tab="edn"]'), "EDN tab"));
    const editor = ednEditor();
    await act(async () => {
      editor.focus();
    });
    await type(DEFAULT_QUERY_EDN, editor);
    await key(editor, "Escape");
    await answered();
    expect(stored()).toBe(TODO_EDN);
    expect(ednEditor().value).toBe(TODO_EDN);
    expect(dom.window.document.activeElement).not.toBe(ednEditor());
  });

  it("an EDN emptied and saved keeps the editor to write it again, and runs nothing", async () => {
    await mount(TODO_EDN);
    await click(present($('[data-qb-tab="edn"]'), "EDN tab"));
    const editor = ednEditor();
    await act(async () => {
      editor.focus();
    });
    await type("", editor);
    await act(async () => {
      editor.blur();
    });
    await vi.waitFor(() => expect(stored()).toBe(""));
    // The node is a query being written: its builder stays, on the EDN tab.
    expect(tabs()).toEqual(["EDN"]);
    expect(ednEditor().value).toBe("");
    // Nothing runs: the count is the last one, dimmed, and the results say why.
    expect(present($("[data-qb-count]"), "count").getAttribute("data-qb-count")).toBe("stale");
    expect(container.textContent).toContain("The query is empty: there is nothing to run.");
    expect(results()).toEqual([]);
    await act(async () => {
      ednEditor().focus();
    });
    await type(TODO_EDN, ednEditor());
    await key(ednEditor(), "Enter", { metaKey: true });
    await vi.waitFor(() => expect(stored()).toBe(TODO_EDN));
    await answered();
    expect(count()).toBe("2 nodes");
  });

  it("while the EDN tab holds text that does not parse, it says where, and the count is the last one, dimmed", async () => {
    await mount(TODO_EDN);
    await click(present($('[data-qb-tab="edn"]'), "EDN tab"));
    const editor = ednEditor();
    await act(async () => {
      editor.focus();
    });
    await type("[:find ?id :where", editor);
    const chip = present($("[data-qb-count]"), "count");
    expect(chip.getAttribute("data-qb-count")).toBe("stale");
    expect(chip.textContent).toBe("2 nodes");
    const fault = () => container.querySelector("[data-qb-fault]")?.textContent;
    expect(fault()).toBe("Not read yet: line 1, column 1: this '[' is never closed.");
    await type("[:find ?id :where [?n :node/id ?id]]", editor);
    expect(fault()).toBeUndefined();
  });

  it("a run over its budget is counted as too long, never as a number", async () => {
    const slow = '[:find ?id :where [?n :node/id ?id] [?n :node/text "slow"]]';
    await mount(slow);
    const queries = present(useGraphStore.getState().queries, "queries");
    const read = queries.read.bind(queries);
    const over = {
      answer: { kind: "over-budget" as const, budgetMs: 3000, generation: 99 },
      current: true,
    };
    vi.spyOn(queries, "read").mockImplementation((edn) => (edn === slow ? over : read(edn)));
    await act(async () => {
      root.render(
        <QueryResultsSection
          nodeId={QUERY}
          depth={0}
          view={OutlineListView}
          renderNode={({ nodeId }) => <div key={nodeId} data-result={nodeId} />}
        />,
      );
    });
    expect(count()).toBe("took too long to count");
    expect(container.textContent).toContain("took longer than 3 s to run");
    vi.restoreAllMocks();
  });

  it("every slot is a button with an accessible name", async () => {
    await mount(
      '[:find ?id :where [?n :node/id ?id] [?a1 :node/id "t.todo"] [?n :node/is ?a1] (not-join [?n] [?v1 :node/id "s.done"] [?n :f/f.status ?v1])]',
    );
    const names = [...container.querySelectorAll("[data-qb-slot]")].map((s) => [
      s.tagName,
      s.getAttribute("aria-label") ?? s.textContent,
    ]);
    expect(names).toEqual([
      ["BUTTON", "condition: has tag"],
      ["BUTTON", "tag: todo"],
      ["BUTTON", "remove condition"],
      ["BUTTON", "field: status"],
      ["BUTTON", "operator: is not"],
      ["BUTTON", "values: Done"],
      ["BUTTON", "remove condition"],
      ["BUTTON", "+ condition"],
      ["BUTTON", "+ group"],
    ]);
  });

  it("⌘↵ adds a condition below, and ⌫ on a row that says nothing removes it", async () => {
    await mount(TODO_EDN);
    const tag = slot("tag");
    await key(tag, "Enter", { metaKey: true });
    // A new row below, its subject picker open.
    expect(container.querySelectorAll("[data-qb-row]").length).toBe(2);
    expect($('[data-qb-picker="condition"] input')).not.toBeNull();
    await key(present($('[data-qb-picker="condition"] input'), "picker"), "Escape");
    const blank = slot("condition: none");
    expect(dom.window.document.activeElement).toBe(blank);
    await key(blank, "Backspace");
    expect(container.querySelectorAll("[data-qb-row]").length).toBe(1);
    // A row that says something is not removed by ⌫.
    await key(slot("tag"), "Backspace");
    expect(container.querySelectorAll("[data-qb-row]").length).toBe(1);
    expect(stored()).toBe(TODO_EDN);
  });

  it("↑ from the start of a typed operand goes to the slot before it", async () => {
    await mount(
      '[:find ?id :where [?n :node/id ?id] [?n :node/text ?x1] [(kb/includes-ci? ?x1 "Ship")]]',
    );
    await click(slot("text"));
    const typing = present(
      dom.window.document.activeElement as unknown as HTMLElement | null,
      "the operand's editor",
    );
    expect($('[data-qb-editing="text"]')?.contains(typing)).toBe(true);
    dom.window.getSelection().collapse(typing as unknown as never, 0);
    await key(typing, "ArrowUp");
    expect(dom.window.document.activeElement).toBe(slot("condition"));
    expect(slot("condition").getAttribute("aria-label")).toBe("condition: text");
  });

  it("a group is any of, all of or none of its conditions", async () => {
    await mount(TODO_EDN);
    await click(present($('[data-qb-slot="add-group"]'), "add group"));
    await pick("status");
    await pick("Doing");
    await vi.waitFor(() => expect(stored()).toContain('"s.doing"'));
    await answered();
    expect(results()).toEqual(["n.a"]);
    await click(slot("group"));
    await pick("none of");
    await vi.waitFor(() => expect(stored()).toContain("(not-join [?n]"));
    await answered();
    expect(results()).toEqual(["n.b"]);
  });

  it("a query shown as a list draws, and is walked by, only what its view's filter keeps", async () => {
    await mount(TODO_EDN, false, (nodes) => listFiltered(nodes, "write"));
    expect(results()).toEqual(["n.b"]);
    const walked = await useGraphStore.getState().queries?.settle((run) =>
      collectVisibleInstances(QUERY, {
        nodes: outlineNodes(),
        schema: schemaOf(useGraphStore.getState()),
        run,
        views: providedFrameViews().map((view) => view.key),
        chain: [],
        pages: {},
        expansion: new Set(),
        references: new Set(),
        details: {},
        days: {},
        today: "2026-10-01",
      }),
    );
    expect(walked?.map(({ nodeId }) => nodeId)).toEqual(["n.b"]);
  });

  describe("tucked away", () => {
    const builder = () => $(`[data-query-builder="${QUERY}"]`);
    const toggle = () => present($(`[data-query-toggle="${QUERY}"]`), "query toggle");

    it("a query that says something shows its results, and its builder is closed", async () => {
      await mount(TODO_EDN, "default");
      expect(builder()).toBeNull();
      expect(results().toSorted((a, b) => (a ?? "").localeCompare(b ?? ""))).toEqual([
        "n.a",
        "n.b",
      ]);
      expect(toggle().getAttribute("aria-expanded")).toBe("false");
      expect(toggle().title).toBe("Edit query");
    });

    it("an empty query opens its builder, to be written", async () => {
      await mount("", "default");
      expect(builder()).not.toBeNull();
      expect(toggle().getAttribute("aria-expanded")).toBe("true");
    });

    it("the view control opens and closes the builder, and points at it while open", async () => {
      await mount(TODO_EDN, "default");
      await click(toggle());
      expect(builder()).not.toBeNull();
      expect(toggle().getAttribute("aria-controls")).toBe(builder()?.id);
      expect(toggle().title).toBe("Hide query");
      await click(toggle());
      expect(builder()).toBeNull();
      // Screen state, never a write.
      expect(stored()).toBe(TODO_EDN);
    });

    it("the first condition written into a new query keeps its builder open", async () => {
      await mount(DEFAULT_QUERY_EDN, "default");
      await click(present($('[data-qb-slot="add-condition"]'), "add condition"));
      await pick("has tag");
      await pick("todo");
      await vi.waitFor(() => expect(stored()).not.toBe(DEFAULT_QUERY_EDN));
      await answered();
      expect(builder()).not.toBeNull();
      expect(useOutlineStore.getState().queryBuilders[QUERY]?.open).toBe(true);
    });

    it("a query that fails offers its editor from its error", async () => {
      await mount("[:find ?id :where [?n :node/id ?id]", "default");
      expect(builder()).toBeNull();
      await click(present($(`[data-query-edit-from-error="${QUERY}"]`), "edit from error"));
      expect(builder()).not.toBeNull();
      expect($(`[data-query-edit-from-error="${QUERY}"]`)).toBeNull();
    });

    it("a builder closed by the person stays closed, whatever the query says", async () => {
      await mount(DEFAULT_QUERY_EDN, false);
      expect(builder()).toBeNull();
      expect(results().length).toBeGreaterThan(0);
    });
  });
});

/** What the builder writes for no conditions. */
const writtenEmpty = () => printed(DEFAULT_QUERY_EDN);

/** `edn` as the builder prints it. */
function printed(edn: string): string {
  return edn.replace(" :where ", " :where\n ").replaceAll("] [", "]\n [");
}
