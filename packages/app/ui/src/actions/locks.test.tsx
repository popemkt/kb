/**
 * Core locks on the browser page:
 * - replica mutations refuse writes on locked nodes, value-locked fields and
 *   field-set locks, wording the toast as "Kitty keeps this row.";
 * - untagged children under a node-locked node (without `children`) are allowed;
 * - `rowTextReadOnlyReason` drives the hover padlock and makes click select
 *   instead of focus;
 * - `NodeTextHost` shows the hover padlock and omits tag-chip remove buttons;
 * - delete, drag, untag, add-tag and add-field commands are disabled ahead of the write.
 */
import { LOCK_PEOPLE, LOCK_IDS } from "@kb/locks";
import {
  unreadableLockMessage,
  SYSTEM_IDS,
  extensionNodeId,
  present,
  seededField,
} from "@kb/model";
import type { LockPart, WireNode } from "@kb/contracts";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { bundledSeed } from "@kb/bundled";
import { CollectionTableView } from "@kb/collections";
import { collectionsUiPlugin } from "@kb/collections-ui";
import { calendarEntries, ROUTINE_FIELDS, ROUTINE_TAGS, setEntryState } from "@kb/routines";
import { Overlays } from "@/overlays";
import {
  browserHost,
  writeHelp,
  takesNewRows,
  mayDropUnder,
  may,
  NodeTextHost,
  rowTextReadOnlyReason,
  schemaOf,
  type CommandContext,
} from "@kb/ui-sdk";
import { outlineNodes, useOutlineStore } from "@kb/outline-ui";
import { installDomGlobals, type InstalledDom } from "@kb/ui-test-kit";
import { mutations } from "@/actions/mutations";
import { invokeLocal } from "@/session/runtime";
import {
  commandsFor,
  runCommand,
  offeredCommands,
  commandTargetNodeId,
  listNodeCommands,
  viewTargetFrameId,
} from "@/lib/commands";
import { useDebugFieldsStore } from "@/stores/debug-fields.store";
import { useGraphStore } from "@/stores/graph.store";
import { pageCommandApi } from "@/stores/page-commands";
import { usePrefsStore } from "@/stores/prefs.store";
import { useUiStore } from "@/stores/ui.store";
import { useWorkspaceStore } from "@/stores/workspace.store";
import { resetOutlineStore } from "@/test-support/outline-store";
import { syncPagePlugins } from "@/test-support/page-plugins";
import { trashNodes } from "@/test-support/trash-nodes";

const AT = "2026-12-15T00:00:00.000Z";
const KITTY = extensionNodeId("kitty");
const TAG_EXPENSE = "sys.tag.kitty.expense";
const FIELD_AMOUNT = "sys.f.kitty.amount";
const FIELD_NOTE = "sys.f.kitty.note";
const FIELD_EXTRA = "f.user.extra";

const wire = (
  id: string,
  text: string,
  props: WireNode["props"] = {},
  children: string[] = [],
): WireNode => ({ id, text, props, children, createdAt: AT, updatedAt: AT });

const placedLock = (
  parts: readonly LockPart[],
  opts: { readonly holder?: string; readonly fields?: readonly string[] } = {},
): WireNode["props"] => ({
  [LOCK_IDS.lockField]: [
    {
      t: "str",
      v: JSON.stringify({
        holder: opts.holder ?? KITTY,
        parts,
        ...(opts.fields === undefined ? {} : { fields: opts.fields }),
      }),
    },
  ],
});

const kittyWithLocks = (): WireNode =>
  wire(KITTY, "Kitty", {
    [LOCK_IDS.extensionLocksField]: [
      {
        t: "str",
        v: JSON.stringify({
          tags: {
            [TAG_EXPENSE]: {
              parts: ["node", "fields", "values"],
              fields: [FIELD_AMOUNT],
              edit: "edit",
            },
          },
        }),
      },
    ],
  });

function hydrateLocks(extra: WireNode[] = []): void {
  const seeded = bundledSeed(AT).map((node) =>
    node.id === SYSTEM_IDS.extensionsRoot ? { ...node, children: [...node.children, KITTY] } : node,
  );
  const nodes: WireNode[] = [
    kittyWithLocks(),
    seededField(FIELD_AMOUNT, "amount", "number", AT, { one: true }),
    seededField(FIELD_NOTE, "note", "text", AT, { one: true }),
    seededField(FIELD_EXTRA, "extra", "text", AT),
    wire(TAG_EXPENSE, "expense", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
      [SYSTEM_IDS.fieldsField]: [
        { t: "ref", v: FIELD_AMOUNT },
        { t: "ref", v: FIELD_NOTE },
      ],
    }),
    wire(
      "n.exp",
      "Coffee 5 EUR",
      {
        [SYSTEM_IDS.typeField]: [{ t: "ref", v: TAG_EXPENSE }],
        [FIELD_AMOUNT]: [{ t: "num", v: 5 }],
      },
      ["n.exp-child"],
    ),
    wire("n.exp-child", "My personal note"),
    ...extra,
  ];
  const overridden = [...new Map(nodes.map((n) => [n.id, n] as const)).values()];
  const ids = new Set(overridden.map((n) => n.id));
  const kept = seeded.filter((n) => !ids.has(n.id));
  useGraphStore.getState().hydrateFromWire([...kept, ...overridden], 1, "fixtures");
}

function commandContext(nodeId: string): CommandContext {
  useOutlineStore.setState({ selectedNodeId: nodeId });
  const outline = pageCommandApi();
  return {
    target: {
      nodeId: commandTargetNodeId(outline),
      frameId: viewTargetFrameId(outline),
      nodeIds: [nodeId],
    },
    outline,
    prefs: usePrefsStore.getState(),
    ui: useUiStore.getState(),
    debugFields: useDebugFieldsStore.getState(),
    workspace: useWorkspaceStore.getState(),
    palette: { close: () => {}, openStep: () => {} },
    writes: mutations,
  };
}

const menu = (ctx: CommandContext) => new Set(listNodeCommands(ctx).map((c) => c.id));
const toasts = () => useUiStore.getState().toasts.map((t) => t.text);

describe("locks on the browser page", () => {
  let dom: InstalledDom;
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    dom = installDomGlobals();
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    syncPagePlugins([]);
    resetOutlineStore();
    useUiStore.setState({ toasts: [] });
    hydrateLocks();
    container = dom.window.document.createElement("div") as unknown as HTMLDivElement;
    dom.window.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    dom.restore();
    vi.restoreAllMocks();
  });

  it("refuses a view a locked frame cannot name before minting its view node", async () => {
    hydrateLocks([
      wire("n.shown", "Shown", placedLock(["values"], { fields: [SYSTEM_IDS.viewsField] })),
    ]);
    const count = useGraphStore.getState().wireNodes.length;
    await mutations.setFrameView("n.shown", CollectionTableView);
    expect(useGraphStore.getState().wireNodes).toHaveLength(count);
    expect(toasts()).toEqual(["Kitty keeps this value."]);
  });

  it("explains unreadable lock records on the page and keeps unrelated nodes writable only for placed locks", async () => {
    for (const field of [LOCK_IDS.extensionLocksField, LOCK_IDS.extensionLockReleaseField]) {
      hydrateLocks([wire(KITTY, "Kitty", { [field]: [{ t: "str", v: "{}" }] })]);
      for (const id of ["n.exp", "n.exp-child"]) {
        useUiStore.setState({ toasts: [] });
        await mutations.updateNodeContent(id, "Blocked");
        expect(outlineNodes().get(id)?.text).not.toBe("Blocked");
        expect(toasts()).toEqual([unreadableLockMessage(KITTY)]);
      }
    }
    hydrateLocks([wire("n.new", "New", { [LOCK_IDS.lockField]: [{ t: "str", v: "{}" }] })]);
    useUiStore.setState({ toasts: [] });
    await mutations.updateNodeContent("n.new", "Blocked");
    expect(outlineNodes().get("n.new")?.text).toBe("New");
    expect(toasts()).toEqual([unreadableLockMessage("n.new")]);
    await mutations.updateNodeContent("n.exp-child", "Allowed");
    expect(outlineNodes().get("n.exp-child")?.text).toBe("Allowed");
  });

  it("refuses page replica writes on locked nodes/values/fields and allows untagged children", async () => {
    await mutations.updateNodeContent("n.exp", "Tampered");
    expect(present(outlineNodes().get("n.exp"), "n.exp").text).toBe("Coffee 5 EUR");
    expect(toasts()).toEqual(["Kitty keeps this row."]);
    expect(toasts().some((t) => /force|override/i.test(t))).toBe(false);

    useUiStore.setState({ toasts: [] });
    await mutations.deleteNode("n.exp");
    expect(outlineNodes().has("n.exp")).toBe(true);
    expect(toasts()).toEqual(["Kitty keeps this row."]);

    // Locked field value -> refused; uncovered templated field -> allowed.
    useUiStore.setState({ toasts: [] });
    await mutations.updateProp("n.exp", FIELD_AMOUNT, { t: "num", v: 99 });
    expect(present(outlineNodes().get("n.exp"), "n.exp").props[FIELD_AMOUNT]).toEqual([
      { t: "num", v: 5 },
    ]);
    expect(toasts()).toEqual(["Kitty keeps this value."]);

    useUiStore.setState({ toasts: [] });
    await mutations.updateProp("n.exp", FIELD_NOTE, { t: "str", v: "receipt kept" });
    expect(present(outlineNodes().get("n.exp"), "n.exp").props[FIELD_NOTE]).toEqual([
      { t: "str", v: "receipt kept" },
    ]);
    expect(toasts()).toEqual([]);

    // Adding an extra field outside template -> refused by `fields` lock.
    await mutations.initializeProp("n.exp", FIELD_EXTRA, { t: "str", v: "" });
    expect(present(outlineNodes().get("n.exp"), "n.exp").props[FIELD_EXTRA]).toBeUndefined();
    expect(toasts()).toEqual(["Kitty keeps this row."]);

    // Untagged child under the locked expense -> add, edit, delete all succeed.
    useUiStore.setState({ toasts: [] });
    await mutations.createEmptyNode("n.exp", "n.exp-child");
    expect(present(outlineNodes().get("n.exp"), "n.exp").children).toHaveLength(2);
    useUiStore.setState({ toasts: [] });
    await mutations.updateNodeContent("n.exp-child", "Edited personal note");
    expect(present(outlineNodes().get("n.exp-child"), "n.exp-child").text).toBe(
      "Edited personal note",
    );
    await mutations.deleteNode("n.exp-child");
    expect(outlineNodes().has("n.exp-child")).toBe(false);
    expect(toasts()).toEqual([]);
  });

  it("refuses a protected removal through delete, batch and merge with Trash on", async () => {
    hydrateLocks([
      ...trashNodes(true),
      wire("n.parent", "Parent", {}, ["n.exp"]),
      wire("n.other", "Other"),
    ]);
    const before = useGraphStore.getState().wireNodes;
    for (const request of [
      { id: "node.delete", input: { id: "n.exp" } },
      { id: "node.delete", input: { id: "n.parent" } },
      {
        id: "node.batch",
        input: {
          calls: ["n.other", "n.parent"].map((id) => ({ action: "node.delete", input: { id } })),
        },
      },
      { id: "node.merge", input: { id: "n.exp", into: "n.other" } },
    ]) {
      expect(await invokeLocal(request)).toMatchObject({
        status: "failed",
        code: "forbidden",
        details: { rule: "kept", id: "n.exp", part: "delete" },
      });
      expect(useGraphStore.getState().wireNodes).toEqual(before);
    }
  });

  it.each([
    ["a restore from the Trash page", () => mutations.restoreNode("n.exp", null)],
    ["a family filing into a list", () => mutations.readyPlace("n.exp-child")],
    ["a pin", () => mutations.togglePins(["n.shown"])],
    ["a frame's view", () => mutations.setFrameView("n.shown", CollectionTableView)],
    [
      "a proposed view",
      () =>
        mutations.proposeView({
          view: CollectionTableView,
          params: { filters: [], sort: [], display: [], colwidth: {}, pagesize: 50, calc: {} },
        }),
    ],
  ] as const)("keeps a protected root in Trash on %s", async (_, write) => {
    syncPagePlugins([collectionsUiPlugin]);
    onTestFinished(() => syncPagePlugins([]));
    hydrateLocks([
      ...trashNodes(true),
      wire("n.shown", "Shown"),
      wire(SYSTEM_IDS.trash, "Trash", {}, ["n.exp"]),
      wire("n.exp", "Coffee", { [SYSTEM_IDS.typeField]: [{ t: "ref", v: TAG_EXPENSE }] }, [
        "n.exp-child",
        SYSTEM_IDS.pinnedRoot,
        SYSTEM_IDS.viewsList,
      ]),
    ]);
    const before = useGraphStore.getState().wireNodes;
    await write();
    expect(toasts()).toContainEqual(expect.stringMatching(/Kitty/));
    expect(useGraphStore.getState().wireNodes).toEqual(before);
  });

  it.each([
    ["Kitty", KITTY],
    ["people", LOCK_PEOPLE],
  ] as const)(
    "refuses the calendar's first call when it would reuse a %s-protected fact from Trash",
    async (_, holder) => {
      const day = "2026-11-02";
      hydrateLocks([
        ...trashNodes(true),
        wire("n.event", "Training", {
          [SYSTEM_IDS.typeField]: [{ t: "ref", v: ROUTINE_TAGS.routine }],
          [ROUTINE_FIELDS.starts]: [{ t: "str", v: day }],
          [ROUTINE_FIELDS.at]: [{ t: "str", v: "07:00" }],
        }),
        wire(SYSTEM_IDS.trash, "Trash", {}, ["n.fact"]),
        wire("n.fact", "Training notes", {
          [SYSTEM_IDS.typeField]: [{ t: "ref", v: ROUTINE_TAGS.occurrence }],
          [ROUTINE_FIELDS.on]: [{ t: "str", v: day }],
          [SYSTEM_IDS.trashAtField]: [{ t: "str", v: day }],
          [SYSTEM_IDS.trashFromField]: [{ t: "ref", v: "n.event" }],
          ...placedLock(["node"], { holder }),
        }),
      ]);
      const before = useGraphStore.getState().wireNodes;
      const graph = outlineNodes();
      const entry = present(calendarEntries(graph, day, day).entries[0], "the event");
      const [restore] = setEntryState(entry, graph, "done", () => "n.new");
      expect(restore).toEqual({ id: "node.restore", input: { id: "n.fact", to: "n.event" } });
      expect(await invokeLocal(present(restore, "the first calendar write"))).toMatchObject({
        status: "failed",
        code: "forbidden",
        details: { rule: "kept", id: "n.fact", part: "place", holder },
      });
      expect(useGraphStore.getState().wireNodes).toEqual(before);
    },
  );

  it("leaves the purge preview and the purge to the server even with a local copy of Trash", async () => {
    hydrateLocks([...trashNodes(true), wire(SYSTEM_IDS.trash, "Trash", {}, ["n.exp"])]);
    for (const id of ["trash.list", "node.purge"]) {
      expect(await invokeLocal({ id, input: { ids: ["n.exp"] } })).toMatchObject({
        status: "failed",
        code: "unknown_action",
      });
    }
    expect(outlineNodes().get(SYSTEM_IDS.trash)?.children).toEqual(["n.exp"]);
  });

  it("undo brings a child back under a protected note with the words written since", async () => {
    hydrateLocks(trashNodes(true));
    expect(await mutations.deleteNode("n.exp-child")).toBe(true);
    expect(outlineNodes().get(SYSTEM_IDS.trash)?.children).toEqual(["n.exp-child"]);
    expect(
      await invokeLocal({ id: "node.update", input: { id: "n.exp-child", text: "Their note" } }),
    ).toMatchObject({ status: "succeeded" });
    expect(await mutations.undo()).toBe(true);
    expect(outlineNodes().get("n.exp")?.children).toEqual(["n.exp-child"]);
    expect(outlineNodes().get("n.exp-child")?.text).toBe("Their note");
    expect(outlineNodes().get(SYSTEM_IDS.trash)?.children).toEqual([]);
  });

  it.each([
    ["Kitty", KITTY, /Kitty/],
    ["people", LOCK_PEOPLE, /Locked by hand/i],
  ] as const)(
    "undo cannot take a root out once %s has protected it in Trash",
    async (_, holder, toastPattern) => {
      hydrateLocks(trashNodes(true));
      expect(await mutations.deleteNode("n.exp-child")).toBe(true);
      const { wireNodes, refreshFromWire } = useGraphStore.getState();
      refreshFromWire(
        wireNodes.map((node) =>
          node.id === "n.exp-child"
            ? {
                ...node,
                text: "Their note",
                props: { ...node.props, ...placedLock(["node"], { holder }) },
              }
            : node,
        ),
        99,
      );
      expect(await mutations.undo()).toBe(false);
      expect(outlineNodes().get(SYSTEM_IDS.trash)?.children).toEqual(["n.exp-child"]);
      expect(outlineNodes().get("n.exp-child")?.text).toBe("Their note");
      expect(toasts()).toContainEqual(expect.stringMatching(toastPattern));
    },
  );

  it("enforces locks on Trash moves and restores through the browser store, without blocking neighbours", async () => {
    // Moving a protected node into Trash is a removal for its node aspect.
    const move = await invokeLocal({
      id: "node.update",
      input: { id: "n.exp", parent: SYSTEM_IDS.trash },
    });
    expect(move).toMatchObject({
      status: "failed",
      code: "forbidden",
      details: expect.objectContaining({ rule: "kept", id: "n.exp", part: "delete" }),
    });
    expect(outlineNodes().has("n.exp")).toBe(true);
    expect(present(outlineNodes().get(SYSTEM_IDS.trash), "trash").children).not.toContain("n.exp");

    // A parent with the protected node deep inside is refused as a whole.
    hydrateLocks([wire("n.parent", "Parent", {}, ["n.exp"])]);
    const deepMove = await invokeLocal({
      id: "node.update",
      input: { id: "n.parent", parent: SYSTEM_IDS.trash },
    });
    expect(deepMove).toMatchObject({
      status: "failed",
      code: "forbidden",
      details: expect.objectContaining({ rule: "kept", id: "n.exp", part: "delete" }),
    });
    expect(present(outlineNodes().get("n.parent"), "parent").children).toEqual(["n.exp"]);

    // Taking a protected root out of Trash is a change of place, refused for a person.
    hydrateLocks([wire(SYSTEM_IDS.trash, "Trash", {}, ["n.exp"])]);
    const restore = await invokeLocal({
      id: "node.restore",
      input: { id: "n.exp", to: null },
    });
    expect(restore).toMatchObject({
      status: "failed",
      code: "forbidden",
      details: expect.objectContaining({ rule: "kept", id: "n.exp", part: "place" }),
    });
    expect(present(outlineNodes().get(SYSTEM_IDS.trash), "trash").children).toContain("n.exp");

    // A protected node that comes out inside something else keeps its parent and is not stopped.
    hydrateLocks([
      wire(SYSTEM_IDS.trash, "Trash", {}, ["n.parent"]),
      wire("n.parent", "Parent", {}, ["n.exp"]),
    ]);
    const restoreParent = await invokeLocal({
      id: "node.restore",
      input: { id: "n.parent", to: null },
    });
    expect(restoreParent).toMatchObject({ status: "succeeded" });
    expect(present(outlineNodes().get(SYSTEM_IDS.trash), "trash").children).not.toContain(
      "n.parent",
    );
    expect(present(outlineNodes().get("n.parent"), "parent").children).toContain("n.exp");

    // An uninvolved protected sibling does not block trashing or restoring its neighbour.
    hydrateLocks([
      wire("n.parent", "Parent", {}, ["n.exp", "n.neighbour"]),
      wire("n.neighbour", "Neighbour"),
    ]);
    const away = await invokeLocal({
      id: "node.update",
      input: { id: "n.neighbour", parent: SYSTEM_IDS.trash },
    });
    expect(away).toMatchObject({ status: "succeeded" });
    expect(present(outlineNodes().get(SYSTEM_IDS.trash), "trash").children).toContain(
      "n.neighbour",
    );
    expect(present(outlineNodes().get("n.parent"), "parent").children).toEqual(["n.exp"]);
    const back = await invokeLocal({
      id: "node.restore",
      input: { id: "n.neighbour", to: "n.parent" },
    });
    expect(back).toMatchObject({ status: "succeeded" });
    expect(present(outlineNodes().get("n.parent"), "parent").children).toEqual([
      "n.exp",
      "n.neighbour",
    ]);

    // A children-only lock also stops moving the node into Trash.
    hydrateLocks([
      wire(
        "n.folder",
        "Folder",
        {
          [LOCK_IDS.lockField]: [
            { t: "str", v: JSON.stringify({ holder: KITTY, parts: ["children"] }) },
          ],
        },
        ["n.folder.kid"],
      ),
      wire("n.folder.kid", "Kid"),
    ]);
    const childrenMove = await invokeLocal({
      id: "node.update",
      input: { id: "n.folder", parent: SYSTEM_IDS.trash },
    });
    expect(childrenMove).toMatchObject({
      status: "failed",
      code: "forbidden",
      details: expect.objectContaining({ rule: "kept", id: "n.folder", part: "children" }),
    });

    // Editing the Trash date of a values-locked node by hand is refused; the commit's
    // own provenance is not the caller's edit.
    hydrateLocks([
      wire(SYSTEM_IDS.trash, "Trash", {}, ["n.prov"]),
      wire("n.prov", "Provenance", {
        [LOCK_IDS.lockField]: [
          { t: "str", v: JSON.stringify({ holder: KITTY, parts: ["values"] }) },
        ],
        [SYSTEM_IDS.trashAtField]: [{ t: "str", v: "2026-01-01" }],
        [SYSTEM_IDS.trashRankField]: [{ t: "str", v: "a" }],
      }),
    ]);
    const dateEdit = await invokeLocal({
      id: "node.update",
      input: {
        id: "n.prov",
        setProps: [{ field: SYSTEM_IDS.trashAtField, value: { t: "str", v: "2001-02-03" } }],
      },
    });
    expect(dateEdit).toMatchObject({
      status: "failed",
      code: "forbidden",
      details: expect.objectContaining({
        rule: "kept",
        id: "n.prov",
        part: "value",
        field: SYSTEM_IDS.trashAtField,
      }),
    });
  });

  it.each([
    { enabled: true, required: ["id"], allowed: true, offer: "Edit in Kitty" },
    { enabled: true, required: ["id", "patch"], allowed: true, offer: null },
    { enabled: true, required: ["id"], allowed: false, offer: null },
    { enabled: false, required: ["id"], allowed: true, offer: "See Kitty in Settings" },
  ])(
    "only offers the edit a page can make with the row id ($required, $allowed, $enabled)",
    async ({ enabled, required, allowed, offer }) => {
      const invoke = vi.spyOn(browserHost(), "invoke").mockResolvedValue({
        id: "kb.manifest",
        status: "succeeded",
        output: {
          extensions: [
            {
              name: "kitty",
              label: "Kitty",
              source: "kitty",
              enabled,
              origin: { kind: "bundled" },
            },
          ],
          actions: [
            {
              id: "ext.kitty.edit",
              title: "Edit",
              description: "Correct an expense",
              mode: { kind: "write" },
              decision: allowed ? "allow" : "deny",
              inputSchema: { type: "object", properties: { id: { type: "string" } }, required },
            },
          ],
        },
      });
      onTestFinished(() => {
        invoke.mockRestore();
      });
      await act(async () => root.render(createElement(Overlays)));
      expect(invoke).not.toHaveBeenCalled();
      await act(async () => {
        expect(writeHelp()?.open("n.exp")).toBe(true);
        await vi.dynamicImportSettled();
      });
      const dialog = dom.window.document.querySelector('[role="dialog"]');
      expect(dialog?.textContent).toContain("Kitty keeps this row.");
      expect(dialog?.textContent).toContain("#expense");
      expect(dialog?.textContent).toContain(
        "Protected: its text, tags and place, its fields and the value of amount.",
      );
      if (offer !== null) expect(dialog?.textContent).toContain(offer);
      else expect(dialog?.textContent).not.toMatch(/Edit in|See Kitty/);
      await act(async () => dialog?.querySelector("button")?.click());
    },
  );

  it("lets a person protect the rest of a row when only one value was protected", async () => {
    hydrateLocks([
      wire("n.some", "Some", placedLock(["values"], { holder: LOCK_PEOPLE, fields: [FIELD_NOTE] })),
    ]);
    const lock = listNodeCommands(commandContext("n.some")).find((cmd) => cmd.label === "Lock");
    expect(lock).toBeDefined();
    await lock?.run();
    const raw = outlineNodes().get("n.some")?.props[LOCK_IDS.lockField]?.[0]?.v;
    expect(typeof raw === "string" && JSON.parse(raw)).toMatchObject({
      parts: expect.arrayContaining(["node", "fields", "values"]),
    });
  });
  it("offers Lock in the node menu and writes it through page history", async () => {
    const id = "n.exp-child";
    const read = () => outlineNodes().get(id)?.props[LOCK_IDS.lockField];
    const ctx = commandContext(id);
    const lock = listNodeCommands(ctx).find((cmd) => cmd.label === "Lock");
    expect(lock).toBeDefined();
    await lock?.run();
    expect(read()).toHaveLength(1);
    expect(listNodeCommands(ctx).some((cmd) => cmd.label === "Lock")).toBe(false);
    await mutations.undo();
    expect(read()).toBeUndefined();
    await mutations.redo();
    expect(read()).toHaveLength(1);
  });

  it("drives the hover padlock, hides tag remove buttons, and degrades click activation to selection", async () => {
    const schema = schemaOf(useGraphStore.getState());
    const exp = present(outlineNodes().get("n.exp"), "n.exp");
    expect(rowTextReadOnlyReason("n.exp", exp, schema, () => false)).toBe(
      "Kept by Kitty — change it in Kitty.",
    );

    // Click activation selects without focusing.
    useOutlineStore.getState().activateNode("n.exp", 0, "tree/n.exp");
    expect(useOutlineStore.getState().activeNodeId).toBeNull();
    expect(useOutlineStore.getState().selectedNodeId).toBe("n.exp");

    // NodeTextHost renders the hover padlock with the reason and omits tag remove buttons.
    await act(async () =>
      root.render(
        createElement(NodeTextHost, {
          nodeId: "n.exp",
          instanceKey: "tree/n.exp",
          content: exp.text,
          shown: exp.text,
          isActive: false,
          tags: exp.tags,
          nodes: outlineNodes(),
          schema,
          isVirtual: () => false,
          onActivate: () => undefined,
          onBlur: () => undefined,
          onChange: () => undefined,
          writeText: () => Promise.resolve(),
          readText: () => exp.text,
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
      ),
    );
    const padlock = container.querySelector('[data-read-only="true"]');
    expect(padlock).not.toBeNull();
    expect(padlock?.tagName).toBe("BUTTON");
    expect(padlock?.hasAttribute("title")).toBe(false);
    expect(padlock?.getAttribute("aria-label")).toBe("Why this row is locked");
    expect(container.querySelector('[aria-label^="Remove "]')).toBeNull();
  });

  it("lets a person fill an empty field from a tag while keeping its set of fields", () => {
    expect(may({ kind: "value", id: "n.exp", field: FIELD_NOTE })).toBe(true);
    expect(may({ kind: "value", id: "n.exp", field: FIELD_EXTRA })).toMatchObject({ id: "n.exp" });
  });

  it("checks the destination of an indent, including a menu key", async () => {
    const open = vi.spyOn(present(writeHelp(), "permission help"), "open").mockReturnValue(true);
    for (const locked of [true, false]) {
      hydrateLocks([
        wire("box", "Box", {}, ["list", "sibling"]),
        wire("list", "List", locked ? placedLock(["children"]) : {}),
        wire("sibling", "Beside it"),
      ]);
      const ctx = commandContext("sibling");
      expect(menu(ctx).has("indent")).toBe(!locked);
      await runCommand("indent", ctx);
      expect(outlineNodes().get("sibling")?.parentId).toBe(locked ? "box" : "list");
    }
    expect(open).toHaveBeenCalledExactlyOnceWith("list", undefined);
  });
  it("protects the direct list and leaves its rows editable", async () => {
    for (const locked of [true, false]) {
      hydrateLocks([
        wire("n.list", "My list", locked ? placedLock(["children"]) : {}, ["n.row"]),
        wire("n.row", "My row"),
      ]);
      expect(takesNewRows("n.list")).toBe(!locked);
      expect(mayDropUnder(browserHost().schema(), new Set(["n.exp-child"]), "n.list")).toBe(
        !locked,
      );
      expect(takesNewRows("n.row")).toBe(true);
      await mutations.updateNodeContent("n.row", "Mine");
      expect(outlineNodes().get("n.row")?.text).toBe("Mine");
    }
  });
  it("makes the same offer in the menu and by key, with and without permission on this row", async () => {
    const id = "n.task";
    const row = (locked: boolean) => {
      hydrateLocks([
        wire("n.box", "Box", {}, ["n.before", id]),
        wire("n.before", "Before"),
        seededField("f.done", "Done", "checkbox", AT, { one: true }),
        wire("t.task", "Task", {
          [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
          [SYSTEM_IDS.tagCheckField]: [{ t: "ref", v: "f.done" }],
        }),
        wire(id, "Look at [[n.before|Before]]", {
          [SYSTEM_IDS.typeField]: [{ t: "ref", v: "t.task" }],
          "f.done": [{ t: "bool", v: false }],
          [FIELD_NOTE]: [{ t: "str", v: "draft" }],
          ...(locked ? placedLock(["node", "fields", "values"]) : {}),
        }),
      ]);
      return commandContext(id);
    };
    const changes = [
      "add-tag",
      "remove-tag",
      "turn-query",
      "turn-ref",
      "remove-reference",
      "add-field",
      "add-value",
      "set-field",
      "make-supertag",
      "indent",
      "outdent",
      "move-to",
      "move-leaving-reference",
      "toggle-check",
      "delete",
    ];
    const reads = [
      "search-all",
      "open-beside",
      "copy-node-id",
      "toggle-pin",
      "toggle-debug-fields",
      "expand-reference",
      "count-words",
      "view-filter",
    ];
    const otherTargets = ["extend-tag", "open-as-workspace", "restore", "group-by", "sort-by"];
    const context = row(true);
    const all = commandsFor(context).flatMap(({ command, source }) =>
      source.kind === "host" && command.menu.where === "node" && !Object.keys(source.input).length
        ? [command.id]
        : [],
    );
    expect(all.toSorted()).toEqual([...changes, ...reads, ...otherTargets].toSorted());
    const open = vi.spyOn(present(writeHelp(), "permission help"), "open").mockReturnValue(true);
    const pick = vi.spyOn(context.palette, "openStep");
    const before = useGraphStore.getState().wireNodes;
    const blocked = menu(context);
    const run = vi.spyOn(context.writes, "toggleChecks");
    for (const command of [...changes, SYSTEM_IDS.cmdToggleCheck]) {
      expect(blocked.has(command), command).toBe(false);
      open.mockClear();
      await runCommand(command, context);
      expect(open, command).toHaveBeenCalled();
    }
    expect(offeredCommands(context).has(SYSTEM_IDS.cmdToggleCheck)).toBe(false);
    expect(useGraphStore.getState().wireNodes).toBe(before);
    expect(run).not.toHaveBeenCalled();
    expect(pick).not.toHaveBeenCalled();
    const free = row(false);
    const offered = menu(free);
    for (const command of reads) expect(blocked.has(command), command).toBe(offered.has(command));
    for (const command of changes) expect(offered.has(command), command).toBe(true);
    expect(offeredCommands(free).has(SYSTEM_IDS.cmdToggleCheck)).toBe(true);
    await runCommand(SYSTEM_IDS.cmdToggleCheck, free);
    expect(run).toHaveBeenCalledWith([id]);
    expect(outlineNodes().get(id)?.props["f.done"]).toEqual([{ t: "bool", v: true }]);
  });

  it("disables delete, untag, add-tag, add-field and move commands ahead of the write", () => {
    const ids = new Set(listNodeCommands(commandContext("n.exp")).map((cmd) => cmd.id));
    for (const disabled of [
      "delete",
      "remove-tag",
      "add-tag",
      "add-field",
      "indent",
      "outdent",
      "move-to",
      "move-leaving-reference",
    ]) {
      expect(ids.has(disabled), disabled).toBe(false);
    }
    // Untagged child under the locked node keeps all normal commands!
    const childIds = new Set(listNodeCommands(commandContext("n.exp-child")).map((cmd) => cmd.id));
    expect(childIds.has("delete")).toBe(true);
    expect(childIds.has("add-field")).toBe(true);
    expect(childIds.has("add-tag")).toBe(true);
  });

  it("follows off, release and adoption from the store while retaining people's locks", async () => {
    for (const released of [false, true, false]) {
      hydrateLocks([
        wire(KITTY, "Kitty", {
          ...kittyWithLocks().props,
          [SYSTEM_IDS.extensionEnabledField]: [{ t: "bool", v: false }],
          ...(released
            ? {
                [LOCK_IDS.extensionLockReleaseField]: [
                  { t: "str" as const, v: JSON.stringify({ at: AT, count: 1 }) },
                ],
              }
            : {}),
        }),
        wire("n.mine", "Mine", placedLock(["node"], { holder: LOCK_PEOPLE })),
      ]);
      expect(
        await invokeLocal({ id: "node.update", input: { id: "n.exp", text: "Edit" } }),
      ).toMatchObject(
        released
          ? { status: "succeeded" }
          : {
              status: "failed",
              code: "forbidden",
              details: expect.objectContaining({ holder: KITTY, holderState: "off" }),
            },
      );
      expect(
        await invokeLocal({ id: "node.update", input: { id: "n.mine", text: "Edit" } }),
      ).toMatchObject({ status: "failed", code: "forbidden" });
    }
  });
});
