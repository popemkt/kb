/**
 * Triggers in the text (DESIGN-UI.md → Triggers in the text), in a row
 * being edited: what is typed opens the one picker at the caret, a pick
 * replaces what was typed for it, and what a trigger does with a pick is
 * its own.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Window } from "happy-dom";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bundledPlugin } from "@kb/contracts";
import { daysExtension } from "@kb/days";
import { fieldTypeValue, isContextualRef, parseDateInput, present, SYSTEM_IDS } from "@kb/model";
import { definePlugin } from "@kb/plugin";
import {
  browserHost,
  CaptureTargetService,
  type CommandContext,
  CommandPoint,
  DateTargetService,
  getCaretSerializedOffset,
  nodeMenu,
  outlineInstanceKey,
  projectedRowKey,
  syncUiPlugins,
} from "@kb/ui-sdk";
import { setPostAction, type ActionResponse } from "@/api/action";
import { mutations } from "@/actions/mutations";
import { REF_SEED_WIRES, ctxRefWire } from "@/fixtures/contextual-ref";
import { waitForBrowserPushes } from "@/session/runtime";
import { useGraphStore } from "@/stores/graph.store";
import { rankedFixture } from "@/test-support/ranked-fixture";
import { resetOutlineStore } from "@/test-support/outline-store";
import { syncPagePlugins } from "@/test-support/page-plugins";
import { NodeBlock, NodeCommandPalette, outlineNodes, useOutlineStore } from "@kb/outline-ui";
import { useUiStore } from "@/stores/ui.store";
import { outlineUiPlugin } from "@/test-support/outline-plugin";

beforeAll(() => syncPagePlugins([outlineUiPlugin]));
afterAll(() => syncUiPlugins([]));

const ROW = "n.root-c";

/** The row's text, as the graph holds it. */
const textOf = (id: string) => outlineNodes().get(id)?.text;

/** What the graph holds on `id` for `field`. */
const propOf = (id: string, field: string) =>
  useGraphStore.getState().wireNodes.find((n) => n.id === id)?.props[field] ?? [];

/** Days, as far as a date's node goes: every date leads to `to(date)`. */
const daysTo = (to: (date: string) => string | null) =>
  bundledPlugin(
    daysExtension,
    definePlugin({
      name: "days",
      apply: (ctx) => ctx.provide(DateTargetService, (date) => Promise.resolve(to(date))),
    }),
  );
const days = daysTo((date) => `days.${date}`);

/** The nodes named `name`. */
const named = (name: string) =>
  useGraphStore.getState().wireNodes.filter((node) => node.text === name);

/** Where captures go in a test: a node of the fixture's. */
const DAY = "n.root-b";

/** Captures go where `ask` answers, as days sends them to today. */
const capturesTo = (ask: () => Promise<string>) =>
  syncPagePlugins([
    outlineUiPlugin,
    bundledPlugin(
      daysExtension,
      definePlugin({ name: "days", apply: (ctx) => ctx.provide(CaptureTargetService, ask) }),
    ),
  ]);

/** A node command, `label`, that runs `run`. */
const probe = (label: string, run: (ctx: CommandContext) => void | Promise<void>) =>
  definePlugin({
    name: "probe",
    apply: (ctx) =>
      ctx.contribute(CommandPoint, {
        id: "probe",
        value: {
          id: "probe.run",
          menu: nodeMenu("make", 100),
          chrome: () => ({ label, icon: null }),
          run,
        },
      }),
  });

describe("triggers in the text", () => {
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
    g.CSS = { escape: (s: string) => s };
  });

  beforeEach(() => {
    resetOutlineStore();
    const nodes = rankedFixture();
    for (const [id, text] of [
      ["ex.tag.task", "task"],
      ["sys.tag.calendar", "calendar"],
    ] as const) {
      nodes.push({
        id,
        text,
        props: { [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }] },
        children: [],
        createdAt: "2026-11-20T00:00:00.000Z",
        updatedAt: "2026-11-20T00:00:00.000Z",
      });
    }
    useGraphStore.getState().hydrateFromWire(nodes, 1, "fixtures");
    container = dom.document.createElement("div") as unknown as HTMLDivElement;
    dom.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
  });

  afterEach(() => {
    setPostAction(null);
    act(() => root.unmount());
    container.remove();
  });

  /**
   * Edit the text shown by `row`, the caret at its end: `textNodeId` when the
   * row shows another node's text, at `instanceKey` when the row is drawn as
   * one particular instance.
   */
  async function typed(
    text: string,
    row = ROW,
    textNodeId = row,
    instanceKey?: string,
  ): Promise<HTMLElement> {
    await act(async () => mutations.updateNodeContent(textNodeId, text));
    const key = instanceKey ?? outlineInstanceKey(row, outlineNodes());
    act(() => useOutlineStore.getState().activateNode(row, text.length, key));
    await act(async () => {
      root.render(<NodeBlock nodeId={row} instanceKey={key} depth={0} />);
    });
    return present(
      container.querySelector<HTMLElement>(`[data-instance-key="${key}"] [contenteditable]`),
      "editor",
    );
  }

  /** The labels the open picker lists. */
  const options = () => [...container.querySelectorAll('[role="listbox"] [role="option"]')];
  const listed = () => options().map((o) => o.textContent.trim());

  async function press(el: HTMLElement, key: string): Promise<boolean> {
    let prevented = false;
    await act(async () => {
      const ev = new dom.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      el.dispatchEvent(ev as unknown as Event);
      prevented = ev.defaultPrevented;
    });
    return prevented;
  }

  /** Type `text` in `el`, at its end, the caret after it. */
  const typeOn = (el: HTMLElement, text: string) =>
    act(async () => {
      el.append(dom.document.createTextNode(text) as unknown as Node);
      const selection = dom.document.getSelection();
      selection.selectAllChildren(el as unknown as never);
      selection.collapseToEnd();
      el.dispatchEvent(new dom.Event("input", { bubbles: true }) as unknown as Event);
    });

  describe("#", () => {
    it("offers the tags, and a pick takes the trigger out of the text and tags the row", async () => {
      const el = await typed("Read-only #to");
      expect(listed()).toContain("todo2 nodes");
      expect(await press(el, "Enter")).toBe(true);
      await vi.waitFor(() =>
        expect(propOf(ROW, SYSTEM_IDS.typeField)).toContainEqual({ t: "ref", v: "tag.todo" }),
      );
      expect(textOf(ROW)).toBe("Read-only ");
    });

    it("hides unused tags until searched and puts a recent pick before a more used tag", async () => {
      await typed("#");
      expect(
        options().some((option) => option.getAttribute("data-picker-id") === "sys.tag.calendar"),
      ).toBe(false);
      expect(listed()).toContain("todo2 nodes");
      const el = await typed("#ta");
      expect(listed()[0]).toBe("task0 nodes");
      expect(options()[0]?.querySelector("svg")).not.toBeNull();
      expect(listed().some((label) => label.includes("calendar"))).toBe(false);
      await press(el, "Enter");
      await vi.waitFor(() =>
        expect(propOf(ROW, SYSTEM_IDS.typeField)).toContainEqual({ t: "ref", v: "ex.tag.task" }),
      );
      await typed("#");
      expect(listed()[0]).toBe("task1 node");
    });

    it("counts the person's nodes, so a tag only kb's own nodes wear waits to be searched for", async () => {
      const { wireNodes } = useGraphStore.getState();
      const [first] = wireNodes;
      const own = Array.from({ length: 9 }, (_, i) => ({
        ...present(first, "a node"),
        id: `sys.shown.${i}`,
        text: `shown ${i}`,
        children: [],
        props: { [SYSTEM_IDS.typeField]: [{ t: "ref" as const, v: "sys.tag.calendar" }] },
      }));
      useGraphStore.getState().hydrateFromWire([...wireNodes, ...own], 1, "fixtures");
      await typed("#");
      expect(listed()).toContain("todo2 nodes");
      expect(listed().some((label) => label.includes("calendar"))).toBe(false);
      await typed("#cal");
      expect(listed()[0]).toBe("calendar0 nodes");
    });

    it("makes a tag by the name typed", async () => {
      const el = await typed("#brandnew");
      expect(listed()).toContain('Create tag "brandnew"');
      await press(el, "Enter");
      await vi.waitFor(() =>
        expect(
          useGraphStore.getState().wireNodes.find((n) => n.text === "brandnew")?.id,
        ).toBeDefined(),
      );
      const tag = useGraphStore.getState().wireNodes.find((n) => n.text === "brandnew")?.id;
      await vi.waitFor(() =>
        expect(propOf(ROW, SYSTEM_IDS.typeField)).toContainEqual({ t: "ref", v: tag }),
      );
      expect(textOf(ROW)).toBe("");
    });

    it("stays text inside a word and before a space: C# and a heading", async () => {
      await typed("Use C#");
      expect(container.querySelector('[role="listbox"]')).toBeNull();
      await typed("# Heading");
      expect(container.querySelector('[role="listbox"]')).toBeNull();
    });
  });

  describe(">", () => {
    /** An empty line: n.grandchild, alone under n.child-a2, holds nothing but its text. */
    const LINE = "n.grandchild";
    const ABOVE = "n.child-a2";

    /** Edit `LINE` with `text` in it, drawn under its parent's row, as the outline draws it. */
    async function typedOnLine(text: string): Promise<HTMLElement> {
      await act(async () => mutations.updateNodeContent(LINE, text));
      const key = outlineInstanceKey(LINE, outlineNodes());
      act(() => useOutlineStore.getState().activateNode(LINE, text.length, key));
      await act(async () => {
        root.render(
          <NodeBlock
            nodeId={ABOVE}
            instanceKey={outlineInstanceKey(ABOVE, outlineNodes())}
            depth={0}
          />,
        );
      });
      return present(
        container.querySelector<HTMLElement>(`[data-instance-key="${key}"] [contenteditable]`),
        "editor",
      );
    }

    it("on an empty line, a pick makes the line a field of the node it is under", async () => {
      const el = await typedOnLine(">stat");
      expect(listed()).toContain("status2 nodes");
      expect(options()[0]?.querySelector("svg")).not.toBeNull();
      await press(el, "Enter");
      await vi.waitFor(() => expect(propOf(ABOVE, "field.status")).toHaveLength(1));
      expect(outlineNodes().get(LINE)).toBeUndefined();
      expect(outlineNodes().get(ABOVE)?.children).toEqual([]);
      expect(propOf(LINE, "field.status")).toEqual([]);
    });

    it("lands in the new field's value, drawn under the node's row", async () => {
      const el = await typedOnLine(">stat");
      await press(el, "Enter");
      await vi.waitFor(() => {
        const section = container.querySelector(`[data-fields-for="${ABOVE}"]`);
        const slot = section?.querySelector('[data-field="field.status"] [data-value-slot]');
        expect(slot).not.toBeNull();
        expect(slot?.contains(dom.document.activeElement as unknown as Node)).toBe(true);
      });
    });

    it("lands in the field when the server answers after the line has gone", async () => {
      const nodes = rankedFixture().map((node) =>
        node.id === LINE ? { ...node, text: ">stat" } : node,
      );
      useGraphStore.getState().hydrateFromWire(nodes, 1, "api");
      const reply = Promise.withResolvers<ActionResponse>();
      setPostAction(async ({ id }) =>
        id === "node.batch" ? reply.promise : { status: "succeeded", id, rev: 1, output: {} },
      );
      const el = await typedOnLine(">stat");
      await press(el, "Enter");
      await vi.waitFor(() => expect(outlineNodes().has(LINE)).toBe(false));
      await act(async () => {
        reply.resolve({ status: "succeeded", id: "node.batch", rev: 2, output: {} });
        await waitForBrowserPushes();
      });
      await vi.waitFor(() => {
        const slot = dom.document.activeElement.closest("[data-value-slot]");
        expect(slot?.closest("[data-field]")?.getAttribute("data-field")).toBe("field.status");
      });
    });

    it("keeps the parent's existing single field value when picked again", async () => {
      const value = { t: "str", v: "in progress" } as const;
      const nodes = rankedFixture().map((node) => {
        if (node.id === ABOVE) return { ...node, props: { "field.status": [value] } };
        if (node.id !== "field.status") return node;
        return {
          ...node,
          props: {
            ...node.props,
            [SYSTEM_IDS.cardinalityField]: [{ t: "ref" as const, v: SYSTEM_IDS.cardinalityOne }],
          },
        };
      });
      useGraphStore.getState().hydrateFromWire(nodes, 1, "fixtures");
      const el = await typedOnLine(">stat");
      expect(listed()).toContain("status3 nodes");
      await press(el, "Enter");
      await vi.waitFor(() => expect(outlineNodes().has(LINE)).toBe(false));
      expect(propOf(ABOVE, "field.status")).toEqual([value]);
    });

    it("focuses the picked field when a different field follows it", async () => {
      const nodes = rankedFixture().flatMap((node) => {
        if (node.id === "field.status") {
          return [node, { ...node, id: "field.tail", text: "tail" }];
        }
        if (node.id !== ABOVE) return [node];
        return [
          {
            ...node,
            props: {
              "field.status": [{ t: "str" as const, v: "doing" }],
              "field.tail": [{ t: "str" as const, v: "another value" }],
            },
          },
        ];
      });
      useGraphStore.getState().hydrateFromWire(nodes, 1, "fixtures");
      const el = await typedOnLine(">stat");
      const section = present(container.querySelector(`[data-fields-for="${ABOVE}"]`), "fields");
      const slots = ["status", "tail"].map((field) =>
        present(section.querySelector(`[data-field="field.${field}"] [data-value-slot]`), field),
      );
      expect([...section.querySelectorAll("[data-value-slot]")]).toEqual(slots);
      const pickedSlot = present(slots[0], "picked slot");
      await press(el, "Enter");
      await vi.waitFor(() =>
        expect(pickedSlot.contains(dom.document.activeElement as unknown as Node)).toBe(true),
      );
    });

    it("is one undo step: the line comes back empty and the field goes", async () => {
      const el = await typedOnLine(">stat");
      await press(el, "Enter");
      await vi.waitFor(() => expect(propOf(ABOVE, "field.status")).toHaveLength(1));
      expect(useGraphStore.getState().undoStack).toHaveLength(1);
      await act(() => mutations.undo());
      await vi.waitFor(() => expect(outlineNodes().get(ABOVE)?.children).toEqual([LINE]));
      expect(propOf(ABOVE, "field.status")).toEqual([]);
      expect(textOf(LINE)).toBe("");
      await act(() => mutations.redo());
      expect(outlineNodes().has(LINE)).toBe(false);
      expect(propOf(ABOVE, "field.status")).toHaveLength(1);
    });

    it("undoes and redoes a conversion that defines a new field", async () => {
      const name = "Review delivery note";
      const el = await typedOnLine(`>${name}`);
      expect(listed()).toContain(`Create field "${name}"`);
      await press(el, "Enter");
      await vi.waitFor(() => expect(useGraphStore.getState().undoStack).toHaveLength(1));
      const definition = useGraphStore.getState().wireNodes.find((node) => node.text === name);
      const field = present(definition, name).id;
      expect(propOf(field, SYSTEM_IDS.typeField)).toContainEqual({ t: "ref", v: SYSTEM_IDS.field });
      expect(propOf(ABOVE, field)).toEqual([{ t: "str", v: "" }]);
      expect(outlineNodes().has(LINE)).toBe(false);

      await act(async () => {
        expect(await mutations.undo()).toBe(true);
      });
      expect(outlineNodes().has(field)).toBe(false);
      expect(propOf(ABOVE, field)).toEqual([]);
      expect(outlineNodes().get(ABOVE)?.children).toEqual([LINE]);
      expect(textOf(LINE)).toBe("");

      await act(async () => {
        expect(await mutations.redo()).toBe(true);
      });
      expect(textOf(field)).toBe(name);
      expect(propOf(ABOVE, field)).toEqual([{ t: "str", v: "" }]);
      expect(outlineNodes().has(LINE)).toBe(false);
    });

    it("keeps the typed text and focus when the conversion is refused", async () => {
      const nodes = rankedFixture().map((node) =>
        node.id === "field.status"
          ? {
              ...node,
              props: { ...node.props, [SYSTEM_IDS.fieldTypeField]: [fieldTypeValue("ref")] },
            }
          : node,
      );
      useGraphStore.getState().hydrateFromWire(nodes, 1, "fixtures");
      useUiStore.setState({ toasts: [] });
      const el = await typedOnLine(">stat");
      expect(listed()).toContain("status2 nodes");
      await press(el, "Enter");
      await vi.waitFor(() => expect(useUiStore.getState().toasts).toHaveLength(1));
      expect(textOf(LINE)).toBe(">stat");
      expect(el.textContent).toBe(">stat");
      expect(dom.document.activeElement).toBe(el);
      expect(propOf(ABOVE, "field.status")).toEqual([]);
      expect(useGraphStore.getState().undoStack).toHaveLength(0);
    });

    it("restores the caret without adding undo history when only the server refuses", async () => {
      const nodes = rankedFixture().map((node) =>
        node.id === LINE ? { ...node, text: ">stat" } : node,
      );
      useGraphStore.getState().hydrateFromWire(nodes, 1, "api");
      const reply = Promise.withResolvers<ActionResponse>();
      setPostAction(async ({ id }) =>
        id === "node.batch" ? reply.promise : { status: "succeeded", id, rev: 1, output: {} },
      );
      const el = await typedOnLine(">stat");
      await press(el, "Enter");
      await vi.waitFor(() => expect(outlineNodes().has(LINE)).toBe(false));
      expect(useGraphStore.getState().undoStack).toHaveLength(0);
      expect(dom.document.activeElement.closest("[data-value-slot]")).toBeNull();
      await act(async () => {
        reply.resolve({
          status: "failed",
          id: "node.batch",
          code: "conflict",
          message: "The draft changed on the server",
        });
        await waitForBrowserPushes();
      });
      await vi.waitFor(() => {
        const active = dom.document.activeElement;
        expect(active.getAttribute("contenteditable")).toBe("true");
        expect(active.textContent).toBe(">stat");
        expect(dom.document.getSelection().focusOffset).toBe(5);
      });
      expect(textOf(LINE)).toBe(">stat");
      expect(propOf(ABOVE, "field.status")).toEqual([]);
      expect(useGraphStore.getState().undoStack).toHaveLength(0);
    });

    it("stays text on a row that holds more than its text, or sits under no node", async () => {
      // Children.
      await typed(">stat", ABOVE);
      expect(container.querySelector('[role="listbox"]')).toBeNull();
      // A tag and a field, at the top.
      await typed(">stat", "n.root-b");
      expect(container.querySelector('[role="listbox"]')).toBeNull();
      // Nothing but its text, at the top: no node to be a field of.
      await typed(">stat");
      expect(container.querySelector('[role="listbox"]')).toBeNull();
    });

    it("stays text after other text, and as a quote", async () => {
      await typedOnLine("a >stat");
      expect(container.querySelector('[role="listbox"]')).toBeNull();
      await typedOnLine("> quoted");
      expect(container.querySelector('[role="listbox"]')).toBeNull();
    });

    it("stays text on a projected row whose source is also its parent", async () => {
      await typed(">stat", LINE, LINE, projectedRowKey(ABOVE, LINE));
      expect(listed()).toEqual([]);
      expect(textOf(LINE)).toBe(">stat");
    });
  });

  describe("@", () => {
    afterEach(() => syncPagePlugins([outlineUiPlugin]));

    it("offers the nodes, and a pick inserts a reference, as [[ does", async () => {
      const el = await typed("See @Search jumps");
      expect(listed()[0]).toContain("Search jumps to matching nodes");
      await press(el, "Enter");
      expect(textOf(ROW)).toBe("See [[n.root-b|Search jumps to matching nodes]]");
    });

    it("with days on, offers the date the query names first, and references its day", async () => {
      syncPagePlugins([outlineUiPlugin, days]);
      const now = new Date();
      const today = { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() };
      const iso = present(parseDateInput("tomorrow", today), "tomorrow");
      const el = await typed("Due @tomorrow");
      const [first] = listed();
      expect(first).toContain("Tomorrow");
      await press(el, "Enter");
      await vi.waitFor(() =>
        expect(textOf(ROW)).toMatch(new RegExp(`^Due \\[\\[days\\.${iso}\\|`, "u")),
      );
    });

    it("leaves the text as typed when the date leads nowhere after all", async () => {
      const asked = vi.fn(() => null);
      syncPagePlugins([outlineUiPlugin, daysTo(asked)]);
      const el = await typed("Due @tomorrow");
      const undoBefore = useGraphStore.getState().undoStack.length;
      await press(el, "Enter");
      await vi.waitFor(() => expect(asked).toHaveBeenCalled());
      expect(textOf(ROW)).toBe("Due @tomorrow");
      expect(el.textContent).toBe("Due @tomorrow");
      expect(useGraphStore.getState().undoStack).toHaveLength(undoBefore);
    });

    it("offers a new node by a short name, and is text again when a sentence goes on", async () => {
      await typed("Mail @Nguyen Van An");
      expect(listed()).toEqual(["Create “Nguyen Van An”"]);
      const el = await typed("Mail @sam about the zebra crossing");
      expect(listed()).toEqual([]);
      const rows = useGraphStore.getState().wireNodes.length;
      await press(el, "Enter");
      // Enter is the row's: it makes the next line.
      await vi.waitFor(() => expect(useGraphStore.getState().wireNodes.length).toBe(rows + 1));
      expect(textOf(ROW)).toBe("Mail @sam about the zebra crossing");
    });

    it("does not offer the row it is typed in", async () => {
      await typed("Quokka notes @Quokka");
      expect(listed().filter((label) => label.includes("Quokka notes"))).toEqual([]);
    });

    it("does not offer a node the row sits under, and offers it to a row elsewhere", async () => {
      // n.grandchild sits under "Render outline…", under "Ship kb ui shell".
      await typed("Ask @Ship", "n.grandchild");
      expect(listed().filter((label) => label.includes("Ship kb ui shell"))).toEqual([]);
      await typed("Ask @Render", "n.grandchild");
      expect(listed().filter((label) => label.includes("Render outline"))).toEqual([]);
      await typed("Ask @Render");
      expect(listed()[0]).toContain("Render outline");
    });

    it("with days off, offers no date: a date leads nowhere", async () => {
      await typed("Due @tomorrow");
      expect(listed().filter((label) => label.includes("Tomorrow"))).toEqual([]);
    });

    it("stays text in an address and before a space", async () => {
      await typed("mail me@example.com");
      expect(container.querySelector('[role="listbox"]')).toBeNull();
      await typed("meet @ noon");
      expect(container.querySelector('[role="listbox"]')).toBeNull();
    });
  });

  it("Escape closes a trigger's picker and keeps the text", async () => {
    const el = await typed("Read-only #to");
    expect(container.querySelector('[role="listbox"]')).not.toBeNull();
    await press(el, "Escape");
    await act(async () => {
      root.render(
        <NodeBlock nodeId={ROW} instanceKey={outlineInstanceKey(ROW, outlineNodes())} depth={0} />,
      );
    });
    expect(container.querySelector('[role="listbox"]')).toBeNull();
    expect(textOf(ROW)).toBe("Read-only #to");
    expect(useOutlineStore.getState().activeNodeId).toBe(ROW);
  });

  /** The nodes the open picker offers, by id, and null for the row that makes one. */
  const offeredIds = () => options().map((option) => option.getAttribute("data-picker-id"));

  describe("[[", () => {
    it("does not offer the edited row", async () => {
      await typed("Search jumps [[Search jumps");
      expect(offeredIds()).toEqual(["n.root-b", null]);
    });

    it("does not offer the reference row, nor its target, when editing through it", async () => {
      const graph = useGraphStore.getState();
      graph.hydrateFromWire(
        [...graph.wireNodes, ...REF_SEED_WIRES, ctxRefWire("n.ctx", ROW)],
        1,
        "fixtures",
      );
      await typed("Search jumps [[Search jumps", "n.ctx", ROW);
      expect(offeredIds()).toEqual(["n.root-b", null]);
      await typed("Search jumps [[n.ctx", "n.ctx", ROW);
      expect(offeredIds()).toEqual([null]);
    });

    it("offers the nodes matching what follows, and a pick inserts a reference to one", async () => {
      const el = await typed("See [[Search jumps");
      expect(listed()[0]).toContain("Search jumps to matching nodes");
      expect(await press(el, "Enter")).toBe(true);
      expect(textOf(ROW)).toBe("See [[n.root-b|Search jumps to matching nodes]]");
      expect(container.querySelector('[role="listbox"]')).toBeNull();
    });

    it("with nothing typed, leads with the nodes referenced lately, never the page the row is in", async () => {
      await press(await typed("See [[Search jumps"), "Enter");
      await press(await typed("See [[Ship kb"), "Enter");
      const el = await typed("See [[");
      expect(offeredIds().slice(0, 2)).toEqual(["n.root-a", "n.root-b"]);
      await press(el, "Enter");
      expect(textOf(ROW)).toBe("See [[n.root-a|Ship kb ui shell]]");
      // n.grandchild sits under n.root-a, "Ship kb ui shell".
      await typed("See [[", "n.grandchild");
      expect(offeredIds()[0]).toBe("n.root-b");
    });
  });

  /** Press ⌘Z (⌘⇧Z with `shift`) in `el`, the chord the text host answers. */
  async function chord(el: HTMLElement, shift = false): Promise<void> {
    await act(async () => {
      const key = shift ? "Z" : "z";
      const ev = new dom.KeyboardEvent("keydown", {
        key,
        metaKey: true,
        shiftKey: shift,
        bubbles: true,
        cancelable: true,
      });
      el.dispatchEvent(ev as unknown as Event);
    });
  }

  /** The editor of row `row` as it is drawn now. */
  const editorOf = (row = ROW) =>
    present(
      container.querySelector<HTMLElement>(
        `[data-instance-key="${outlineInstanceKey(row, outlineNodes())}"] [contenteditable]`,
      ),
      "editor",
    );

  describe("a pick is one write", () => {
    it("# : one undo step, one node.batch with the text and the tag; ⌘Z in the row takes it back", async () => {
      const el = await typed("x #to");
      const undoBefore = useGraphStore.getState().undoStack.length;
      await press(el, "Enter");
      await vi.waitFor(() =>
        expect(propOf(ROW, SYSTEM_IDS.typeField)).toContainEqual({ t: "ref", v: "tag.todo" }),
      );
      expect(textOf(ROW)).toBe("x ");
      const { undoStack } = useGraphStore.getState();
      expect(undoStack).toHaveLength(undoBefore + 1);
      // The step is both writes: the row's text and its tag.
      expect(undoStack.at(-1)?.inverse).toEqual([
        {
          id: "node.update",
          input: {
            id: ROW,
            text: "x #to",
            expectedText: "x ",
            source: "restore",
            unsetProps: [{ field: SYSTEM_IDS.typeField, value: { t: "ref", v: "tag.todo" } }],
          },
        },
      ]);

      await chord(el);
      await vi.waitFor(() => expect(textOf(ROW)).toBe("x #to"));
      expect(propOf(ROW, SYSTEM_IDS.typeField)).not.toContainEqual({ t: "ref", v: "tag.todo" });
      expect(el.textContent).toBe("x #to");

      await chord(el, true);
      await vi.waitFor(() => expect(textOf(ROW)).toBe("x "));
      expect(propOf(ROW, SYSTEM_IDS.typeField)).toContainEqual({ t: "ref", v: "tag.todo" });
    });

    it("[[ : the reference and the text it replaced are one undo step", async () => {
      const el = await typed("See [[Search jumps");
      await press(el, "Enter");
      expect(textOf(ROW)).toBe("See [[n.root-b|Search jumps to matching nodes]]");
      await chord(el);
      await vi.waitFor(() => expect(textOf(ROW)).toBe("See [[Search jumps"));
    });

    it("a refused pick leaves the typed text and the caret, and no undo step", async () => {
      // The page refuses the write (`PageWrites.together` answers null).
      const refuse = vi.spyOn(browserHost().writes, "together").mockResolvedValue(null);
      const el = await typed("x #to");
      const undoBefore = useGraphStore.getState().undoStack.length;
      await press(el, "Enter");
      await vi.waitFor(() => expect(refuse).toHaveBeenCalled());
      await vi.waitFor(() => expect(el.textContent).toBe("x #to"));
      refuse.mockRestore();
      expect(textOf(ROW)).toBe("x #to");
      expect(dom.document.getSelection().focusOffset).toBe(5);
      expect(useGraphStore.getState().undoStack).toHaveLength(undoBefore);
      // The row's history forgot it: ⌘Z in the row takes back no write of the page's.
      const undo = vi.spyOn(browserHost().writes, "undo");
      await chord(el);
      expect(undo).not.toHaveBeenCalled();
      undo.mockRestore();
    });

    it("⌘Z in the row takes back a write the page made since the pick first, then the pick", async () => {
      const el = await typed("x #to");
      await press(el, "Enter");
      await vi.waitFor(() => expect(textOf(ROW)).toBe("x "));
      const other = textOf("n.root-a");
      await act(() => mutations.setNodeText("n.root-a", "rewritten"));
      await chord(el);
      await vi.waitFor(() => expect(textOf("n.root-a")).toBe(other));
      expect(propOf(ROW, SYSTEM_IDS.typeField)).toContainEqual({ t: "ref", v: "tag.todo" });
      expect(el.textContent).toBe("x ");
      await chord(el);
      await vi.waitFor(() => expect(textOf(ROW)).toBe("x #to"));
      expect(el.textContent).toBe("x #to");
      expect(propOf(ROW, SYSTEM_IDS.typeField)).not.toContainEqual({ t: "ref", v: "tag.todo" });
      // ⌘⇧Z makes them again, in their order.
      await chord(el, true);
      await vi.waitFor(() => expect(textOf(ROW)).toBe("x "));
      await chord(el, true);
      await vi.waitFor(() => expect(textOf("n.root-a")).toBe("rewritten"));
      expect(el.textContent).toBe("x ");
    });

    it("typing after a pick undoes first, then the pick", async () => {
      const el = await typed("x #to");
      await press(el, "Enter");
      await vi.waitFor(() => expect(textOf(ROW)).toBe("x "));
      await act(async () => mutations.updateNodeContent(ROW, "x y"));
      await chord(el);
      await vi.waitFor(() => expect(textOf(ROW)).toBe("x "));
      expect(propOf(ROW, SYSTEM_IDS.typeField)).toContainEqual({ t: "ref", v: "tag.todo" });
      await chord(el);
      await vi.waitFor(() => expect(textOf(ROW)).toBe("x #to"));
      expect(propOf(ROW, SYSTEM_IDS.typeField)).not.toContainEqual({ t: "ref", v: "tag.todo" });
    });
  });

  describe("a pick makes a node by the name typed", () => {
    afterEach(() => syncPagePlugins([outlineUiPlugin]));

    for (const opener of ["[[", "@"]) {
      it(`${opener} : made where captures go, with its reference, in one undo step`, async () => {
        capturesTo(() => Promise.resolve(DAY));
        const el = await typed(`Meet ${opener}Alice`);
        expect(listed()).toEqual(["Create “Alice”"]);
        const undoBefore = useGraphStore.getState().undoStack.length;
        await press(el, "Enter");
        await vi.waitFor(() => expect(named("Alice")).toHaveLength(1));
        const { id } = present(named("Alice")[0], "Alice");
        expect(textOf(ROW)).toBe(`Meet [[${id}|Alice]]`);
        expect(outlineNodes().get(id)?.parentId).toBe(DAY);
        expect(useGraphStore.getState().undoStack).toHaveLength(undoBefore + 1);

        await chord(el);
        await vi.waitFor(() => expect(textOf(ROW)).toBe(`Meet ${opener}Alice`));
        expect(named("Alice")).toEqual([]);
        await chord(el, true);
        await vi.waitFor(() => expect(textOf(ROW)).toBe(`Meet [[${id}|Alice]]`));
        expect(outlineNodes().get(id)?.parentId).toBe(DAY);
      });
    }

    it("offers no second node by a name one has", async () => {
      await typed("Meet [[ship KB ui shell");
      expect(offeredIds()).toEqual(["n.root-a"]);
    });

    it("keeps what is typed while where captures go is asked, and the caret in it", async () => {
      const day = Promise.withResolvers<string>();
      capturesTo(() => day.promise);
      const el = await typed("Meet [[Alice");
      await press(el, "Enter");
      expect(textOf(ROW)).toBe("Meet [[Alice");
      await typeOn(el, " at ten");
      await act(async () => day.resolve(DAY));
      await vi.waitFor(() => expect(named("Alice")).toHaveLength(1));
      const { id } = present(named("Alice")[0], "Alice");
      const text = `Meet [[${id}|Alice]] at ten`;
      expect(textOf(ROW)).toBe(text);
      expect(getCaretSerializedOffset(el)).toBe(text.length);
    });

    it("lands in a row left meanwhile, its text drawn once and the caret left where it is", async () => {
      const day = Promise.withResolvers<string>();
      capturesTo(() => day.promise);
      await press(await typed("Meet [[Alice"), "Enter");
      act(() => useOutlineStore.getState().selectNode("n.root-a"));
      const caret = vi.spyOn(dom.document.getSelection(), "addRange");
      await act(async () => day.resolve(DAY));
      await vi.waitFor(() => expect(textOf(ROW)).toMatch(/^Meet \[\[[^|]+\|Alice\]\]$/u));
      expect(named("Alice")).toHaveLength(1);
      expect(container.querySelector(".kb-text")?.textContent).toBe("Meet Alice");
      expect(caret).not.toHaveBeenCalled();
      expect(useOutlineStore.getState().selectedNodeId).toBe("n.root-a");
    });

    it("lands in the text as it is by then, where the row is drawn no more", async () => {
      const day = Promise.withResolvers<string>();
      capturesTo(() => day.promise);
      await press(await typed("Meet [[Alice"), "Enter");
      act(() => root.render(null));
      await act(async () => mutations.updateNodeContent(ROW, "Meet [[Alice at noon"));
      await act(async () => day.resolve(DAY));
      await vi.waitFor(() => expect(named("Alice")).toHaveLength(1));
      expect(textOf(ROW)).toMatch(/^Meet \[\[[^|]+\|Alice\]\] at noon$/u);
    });

    it("makes nothing when its row is gone by then", async () => {
      const day = Promise.withResolvers<string>();
      capturesTo(() => day.promise);
      await press(await typed("Meet [[Alice"), "Enter");
      act(() => root.render(null));
      await act(async () => mutations.deleteNode(ROW));
      await act(async () => day.resolve(DAY));
      expect(named("Alice")).toEqual([]);
      expect(outlineNodes().has(ROW)).toBe(false);
    });

    it("takes one pick at a time: Enter again while it is worked out asks and makes nothing more", async () => {
      const day = Promise.withResolvers<string>();
      const ask = vi.fn(() => day.promise);
      capturesTo(ask);
      const el = await typed("Meet [[Alice");
      await press(el, "Enter");
      expect(await press(el, "Enter")).toBe(true);
      await act(async () => day.resolve(DAY));
      await vi.waitFor(() => expect(named("Alice")).toHaveLength(1));
      expect(ask).toHaveBeenCalledOnce();
      expect(textOf(ROW)).toMatch(/^Meet \[\[[^|]+\|Alice\]\]$/u);
    });
  });

  describe("/", () => {
    /** The labels listed when `text` is typed in the row, or null when no picker opens. */
    async function offered(text: string): Promise<string[] | null> {
      await typed(text);
      return container.querySelector('[role="listbox"]') === null ? null : listed();
    }

    it("opens at the start and after a space, never inside a word, an address or [[", async () => {
      expect(await offered("/")).toContain("Indent");
      expect(await offered("then /ind")).toContain("Indent");
      expect(await offered("a/b")).toBeNull();
      expect(await offered("see https://x")).toBeNull();
      // Inside `[[` the reference picker has the query, so no command is offered.
      expect((await offered("[[/")) ?? []).not.toContain("Indent");
      // Its query is one word: a space after it closes the picker.
      expect(await offered("/ind more")).toBeNull();
    });

    it("lists the node menu's commands for the row, in its order", async () => {
      const all = await offered("/");
      const menu = browserHost().nodeCommands(
        { nodeId: ROW, frameId: ROW, nodeIds: [ROW] },
        { close: () => {}, openStep: () => {} },
      );
      expect(all).toEqual(menu.map((command) => command.label));
      // Each led by the menu's icon for it.
      const led = [...container.querySelectorAll('[role="option"]')].map(
        (row) => row.querySelector("svg") !== null,
      );
      expect(led).toEqual(
        menu.map((command) => command.icon !== null && command.icon !== undefined),
      );
      expect(led).toContain(true);
    });

    it("runs a command about the row: /ind indents it in one undo step, and the text goes as typing does", async () => {
      const el = await typed("/ind");
      const parentBefore = outlineNodes().get(ROW)?.parentId ?? null;
      const undoBefore = useGraphStore.getState().undoStack.length;
      await press(el, "Enter");
      await vi.waitFor(() => expect(outlineNodes().get(ROW)?.parentId).toBe("n.root-b"));
      expect(textOf(ROW)).toBe("");
      expect(useGraphStore.getState().undoStack).toHaveLength(undoBefore + 1);
      await act(() => mutations.undo());
      await vi.waitFor(() => expect(outlineNodes().get(ROW)?.parentId ?? null).toBe(parentBefore));
      expect(textOf(ROW)).toBe("");
    });

    it("⌘Z in the row the pick redrew takes the pick back, and the editor follows the row", async () => {
      await typed("/ind");
      // The row drawn where the graph puts it, as the page draws it: a write
      // that moves it redraws it at its new instance the moment it applies.
      function Drawn() {
        useGraphStore((s) => s.wireNodes);
        const key = outlineInstanceKey(ROW, outlineNodes());
        return <NodeBlock key={key} nodeId={ROW} instanceKey={key} depth={0} />;
      }
      await act(async () => root.render(<Drawn />));
      act(() =>
        useOutlineStore.getState().activateNode(ROW, 4, outlineInstanceKey(ROW, outlineNodes())),
      );
      const parentBefore = outlineNodes().get(ROW)?.parentId ?? null;
      await press(editorOf(), "Enter");
      await vi.waitFor(() => expect(outlineNodes().get(ROW)?.parentId).toBe("n.root-b"));
      // Editing goes on at the new instance (`keepEditing`).
      await vi.waitFor(() =>
        expect(useOutlineStore.getState().activeInstanceKey).toBe(
          outlineInstanceKey(ROW, outlineNodes()),
        ),
      );
      await chord(editorOf());
      await vi.waitFor(() => expect(outlineNodes().get(ROW)?.parentId ?? null).toBe(parentBefore));
      // And on at the row's place again once the undo puts it back.
      await vi.waitFor(() =>
        expect(useOutlineStore.getState().activeInstanceKey).toBe(
          outlineInstanceKey(ROW, outlineNodes()),
        ),
      );
    });

    describe("a command's writes", () => {
      afterEach(() => syncPagePlugins([outlineUiPlugin]));

      it("are one undo step when it answers them, made after a wait", async () => {
        syncPagePlugins([
          outlineUiPlugin,
          // Through the writes its context hands it, as every command writes.
          probe("Rename both", async ({ writes }) => {
            await Promise.resolve();
            await writes.setNodeText("n.root-a", "one");
            await writes.setNodeText("n.root-b", "two");
          }),
        ]);
        const el = await typed("/rename");
        const undoBefore = useGraphStore.getState().undoStack.length;
        await press(el, "Enter");
        await vi.waitFor(() => expect(textOf("n.root-b")).toBe("two"));
        expect(useGraphStore.getState().undoStack).toHaveLength(undoBefore + 1);
        await act(() => mutations.undo());
        expect(textOf("n.root-a")).not.toBe("one");
        expect(textOf("n.root-b")).not.toBe("two");
        expect(textOf(ROW)).toBe("");
      });

      it("that cannot join its undo step leave the typed trigger out of every undo", async () => {
        // Made later, after the command answered, and with no undo step of its own.
        syncPagePlugins([
          outlineUiPlugin,
          probe("Rename later", () => {
            setTimeout(() => void mutations.updateNodeContent("n.root-a", "later"), 0);
          }),
        ]);
        const el = await typed("/later");
        const undoBefore = useGraphStore.getState().undoStack.length;
        await press(el, "Enter");
        await vi.waitFor(() => expect(textOf("n.root-a")).toBe("later"));
        expect(textOf(ROW)).toBe("");
        expect(useGraphStore.getState().undoStack).toHaveLength(undoBefore);
        await act(() => mutations.undo());
        expect(textOf(ROW)).toBe("");
        expect(el.textContent).toBe("");
      });
    });

    it("a command that is a picker step opens it in the node palette, where a pick writes", async () => {
      const key = outlineInstanceKey(ROW, outlineNodes());
      await act(async () => mutations.updateNodeContent(ROW, "/tag"));
      act(() => useOutlineStore.getState().activateNode(ROW, 4, key));
      function Page() {
        const open = useUiStore((s) => s.nodePaletteOpen);
        return (
          <>
            <NodeBlock nodeId={ROW} instanceKey={key} depth={0} />
            {open ? (
              <NodeCommandPalette onClose={() => useUiStore.getState().setNodePaletteOpen(false)} />
            ) : null}
          </>
        );
      }
      await act(async () => root.render(<Page />));
      expect(listed()[0]).toBe("Add tag");
      await press(editorOf(), "Enter");
      await vi.waitFor(() => expect(useUiStore.getState().nodePaletteOpen).toBe(true));
      expect(useUiStore.getState().nodePaletteStep).toBe("outline.add-tag");
      expect(textOf(ROW)).toBe("");
      const todo = present(
        dom.document.querySelector('[data-palette-list="true"] [data-picker-id="tag.todo"]'),
        "the todo row",
      ) as unknown as HTMLElement;
      await act(async () => todo.click());
      await vi.waitFor(() =>
        expect(propOf(ROW, SYSTEM_IDS.typeField)).toContainEqual({ t: "ref", v: "tag.todo" }),
      );
      act(() => useUiStore.getState().setNodePaletteOpen(false));
      // ⌘Z in the row takes back the tag first, the latest write, and shows the text it leaves.
      await chord(editorOf());
      await vi.waitFor(() =>
        expect(propOf(ROW, SYSTEM_IDS.typeField)).not.toContainEqual({ t: "ref", v: "tag.todo" }),
      );
      expect(textOf(ROW)).toBe("");
      expect(editorOf().textContent).toBe("");
      // Then what was typed for the trigger.
      await chord(editorOf());
      await vi.waitFor(() => expect(editorOf().textContent).toBe("/tag"));
      expect(textOf(ROW)).toBe("/tag");
    });
  });

  describe("@ as the whole text", () => {
    afterEach(() => syncPagePlugins([outlineUiPlugin]));

    // The field a reference row's target is (the seed's), beside the fixture.
    beforeEach(() =>
      useGraphStore
        .getState()
        .hydrateFromWire([...rankedFixture(), ...REF_SEED_WIRES], 1, "fixtures"),
    );

    it("makes the row a reference to the node picked, its text not repeated, in one undo step", async () => {
      const el = await typed("@Ship");
      expect(listed()[0]).toContain("Ship kb ui shell");
      await press(el, "Enter");
      await vi.waitFor(() =>
        expect(propOf(ROW, SYSTEM_IDS.refTargetField)).toEqual([{ t: "ref", v: "n.root-a" }]),
      );
      expect(textOf(ROW)).toBe("");
      expect(isContextualRef(present(outlineNodes().get(ROW), "row"))).toBe(true);
      // The pick, above what was typed: the row's text is its target's now, so its own is left.
      expect(useGraphStore.getState().undoStack).toHaveLength(2);
      await act(() => mutations.undo());
      await vi.waitFor(() => expect(propOf(ROW, SYSTEM_IDS.refTargetField)).toEqual([]));
      expect(textOf(ROW)).toBe("@Ship");
    });

    it("makes the row a reference to a new node by the name typed, in one undo step", async () => {
      const el = await typed("@Alice");
      expect(listed()).toEqual(["Create “Alice”"]);
      const undoBefore = useGraphStore.getState().undoStack.length;
      await press(el, "Enter");
      await vi.waitFor(() =>
        expect(propOf(ROW, SYSTEM_IDS.refTargetField)).toEqual([
          { t: "ref", v: named("Alice")[0]?.id },
        ]),
      );
      expect(textOf(ROW)).toBe("");
      // The pick, above what was typed, as for a node picked.
      expect(useGraphStore.getState().undoStack).toHaveLength(undoBefore + 2);
      await act(() => mutations.undo());
      await vi.waitFor(() => expect(textOf(ROW)).toBe("@Alice"));
      expect(named("Alice")).toEqual([]);
      expect(propOf(ROW, SYSTEM_IDS.refTargetField)).toEqual([]);
    });

    it("is a reference in the text when the text went on before the pick was worked out", async () => {
      const day = Promise.withResolvers<string>();
      capturesTo(() => day.promise);
      const el = await typed("@Alice");
      await press(el, "Enter");
      await typeOn(el, " is here");
      await act(async () => day.resolve(DAY));
      await vi.waitFor(() => expect(textOf(ROW)).toMatch(/^\[\[[^|]+\|Alice\]\] is here$/u));
      expect(propOf(ROW, SYSTEM_IDS.refTargetField)).toEqual([]);
    });

    it("⌘Z in the reference row then shows its target's text, as the page leaves it", async () => {
      await press(await typed("@Ship"), "Enter");
      await vi.waitFor(() =>
        expect(isContextualRef(present(outlineNodes().get(ROW), "row"))).toBe(true),
      );
      const key = outlineInstanceKey(ROW, outlineNodes());
      act(() => useOutlineStore.getState().activateNode(ROW, "Ship kb ui shell".length, key));
      await act(async () => root.render(<NodeBlock nodeId={ROW} instanceKey={key} depth={0} />));
      const el = editorOf();
      expect(el.textContent).toBe("Ship kb ui shell");
      const other = textOf("n.root-b");
      await act(() => mutations.setNodeText("n.root-b", "elsewhere"));
      await chord(el);
      await vi.waitFor(() => expect(textOf("n.root-b")).toBe(other));
      expect(el.textContent).toBe("Ship kb ui shell");
    });

    it("after other text, stays a reference in the text", async () => {
      const el = await typed("see @Ship");
      await press(el, "Enter");
      await vi.waitFor(() => expect(textOf(ROW)).toBe("see [[n.root-a|Ship kb ui shell]]"));
      expect(propOf(ROW, SYSTEM_IDS.refTargetField)).toEqual([]);
    });
  });
});
