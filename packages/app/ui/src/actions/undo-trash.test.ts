/**
 * Undo of what a gesture put in Trash (DESIGN-UI.md → Undo/redo is
 * action-level): the row is back in its place and holds what it held, and a
 * redo puts it there again. Where a row was is the commit's to say, in the
 * page's own copy as in a store, so a step of the history never writes it.
 * What the page made and takes back is not kept there (DESIGN.md → Removal).
 */
import fc from "fast-check";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  extensionNodeId,
  isSysPrefixed,
  isUnder,
  present,
  SYSTEM_IDS,
  TRASH_FIELDS,
  trashProvenanceOf,
  trashRootOf,
  type KbNode,
} from "@kb/model";
import { restoreNodes, setToastSink, syncUiPlugins } from "@kb/ui-sdk";
import { dropEmptyRow, mutations } from "@/actions/mutations";
import { invokeLocal } from "@/session/runtime";
import { useGraphStore } from "@/stores/graph.store";
import { resetOutlineStore } from "@/test-support/outline-store";
import { syncPagePlugins } from "@/test-support/page-plugins";
import { trashNodes } from "@/test-support/trash-nodes";

const AT = "2026-01-01T00:00:00.000Z";
const { trash, trashFromField } = SYSTEM_IDS;
const row = (id: string, order: string, ...children: string[]): KbNode => ({
  id,
  text: id,
  order,
  props: { "sys.f.color": [{ t: "str", v: id }] },
  children,
  createdAt: AT,
  updatedAt: AT,
});
/** A field of the person's own. */
const NOTE = "f.note";
const ROWS = ["n.a", "n.b", "n.c", "n.c1", "n.c2", "n.d"] as const;
const rows = (): KbNode[] => [
  row("n.a", "x1"),
  row("n.b", "x2"),
  row("n.c", "x3", "n.c1", "n.c2"),
  row("n.c1", "a1"),
  row("n.c2", "a2"),
  row("n.d", "x4"),
];

const nodeOf = (id: string) => useGraphStore.getState().wireNodes.find((node) => node.id === id);
const parentOf = (id: string) =>
  useGraphStore.getState().wireNodes.find((node) => node.children.includes(id))?.id;
const rootOf = (id: string) => trashRootOf({ parentOf }, id);

/** The graph as a person reads it, with the order of the rows at the top: a node's rank and the stamp of its last write left out. */
const graph = () => ({
  nodes: useGraphStore
    .getState()
    .wireNodes.map(({ order: _order, updatedAt: _updatedAt, ...node }) => node)
    .toSorted((a, b) => (a.id < b.id ? -1 : 1)),
  top: useGraphStore
    .getState()
    .wireNodes.filter(({ id }) => !isSysPrefixed(id) && parentOf(id) === undefined)
    .toSorted((a, b) => ((a.order ?? "") < (b.order ?? "") ? -1 : 1))
    .map((node) => node.id),
});

/** The graph less what a root in Trash says of where it was: a redo puts it there anew, from the rank it has now. */
const besidesPlaces = () => {
  const { nodes, top } = graph();
  return {
    top,
    nodes: nodes.map(({ props, ...node }) => ({
      ...node,
      props: Object.entries(props).filter(([field]) => !TRASH_FIELDS.includes(field)),
    })),
  };
};

// Core's page half says where a node with no place of its own goes.
beforeAll(() => syncPagePlugins([]));
afterAll(() => syncUiPlugins([]));

const told: string[] = [];
beforeEach(() => {
  told.length = 0;
  setToastSink((message) => told.push(message));
});
/** Start again over the rows, in a store whose deletes go to Trash or are final. */
function open(trashOn: boolean) {
  resetOutlineStore();
  const note = {
    ...row(NOTE, "y2"),
    props: { [SYSTEM_IDS.typeField]: [{ t: "ref" as const, v: SYSTEM_IDS.field }] },
  };
  const nodes = [...trashNodes(trashOn), note, ...rows()];
  useGraphStore.getState().hydrateFromWire(nodes, 1, "fixtures");
}

const toTrash = (...ids: string[]) => mutations.moveNodes(ids, { parent: trash });

describe.each([false, true])("automatic removal with Trash %s", (enabled) => {
  it.each(["text", "child", "field"])(
    "redo keeps a restored blank given a %s by a peer",
    async (what) => {
      open(enabled);
      const id = "n.blank";
      await invokeLocal({ id: "node.add", input: { id, text: "", parent: "n.a" } });
      await mutations.setNodeText("n.b", "later");
      await dropEmptyRow(id, []);
      expect(nodeOf(id)).toBeUndefined();
      expect(await mutations.undo()).toBe(true);
      expect(nodeOf(id)?.text).toBe("");
      if (what === "child") {
        await invokeLocal({ id: "node.add", input: { id: "n.peer", text: "PEER", parent: id } });
      } else {
        const setProps = [{ field: NOTE, value: { t: "str", v: "PEER" } }];
        await invokeLocal({
          id: "node.update",
          input: what === "field" ? { id, setProps } : { id, text: "PEER" },
        });
      }
      const peer = graph();
      expect(JSON.stringify(peer)).toContain("PEER");
      expect(await mutations.redo()).toBe(true);
      expect(nodeOf("n.b")?.text).toBe("later");
      expect(parentOf(id)).toBe("n.a");
      expect(await mutations.undo()).toBe(true);
      expect(graph()).toEqual(peer);
      expect(told).toEqual([]);
    },
  );
});

describe("undoing a move into Trash", () => {
  beforeEach(() => open(false));

  it("gives the row back its place, and a redo puts it in Trash with where it was", async () => {
    const before = graph();
    await toTrash("n.c1");
    const after = besidesPlaces();
    expect(rootOf("n.c1")).toBe("n.c1");
    expect(trashProvenanceOf(nodeOf("n.c1"))).toMatchObject({ from: "n.c", rank: "a1" });

    expect(await mutations.undo()).toBe(true);
    expect(graph()).toEqual(before);
    expect(await mutations.redo()).toBe(true);
    expect(besidesPlaces()).toEqual(after);
    expect(trashProvenanceOf(nodeOf("n.c1"))?.from).toBe("n.c");
    expect(told).toEqual([]);
  });

  it("gives several rows their places in one step", async () => {
    const before = graph();
    await toTrash("n.a", "n.c", "n.d");
    expect([rootOf("n.a"), rootOf("n.c2"), rootOf("n.d")]).toEqual(["n.a", "n.c", "n.d"]);
    expect(await mutations.undo()).toBe(true);
    expect(graph()).toEqual(before);
  });

  it("says where a row was that comes out and goes back in", async () => {
    await toTrash("n.b");
    await mutations.moveNodes(["n.b"], { parent: "n.a" });
    expect(nodeOf("n.b")?.props).toEqual(row("n.b", "").props);
    expect(await mutations.undo()).toBe(true);
    // It is in Trash again from where it stood last.
    expect(trashProvenanceOf(nodeOf("n.b"))?.from).toBe("n.a");
    expect(await mutations.undo()).toBe(true);
    expect(nodeOf("n.b")?.props[trashFromField]).toBeUndefined();
    expect(told).toEqual([]);
  });
});

describe("a node deleted for good since", () => {
  beforeEach(() => open(true));

  it("leaves nothing to take back, which is said, and what was done before it still is", async () => {
    await mutations.updateNodeContent("n.a", "first");
    await toTrash("n.b");
    const { wireNodes, refreshFromWire } = useGraphStore.getState();
    const left = wireNodes
      .filter(({ id }) => id !== "n.b")
      .map((node) => (node.id === trash ? { ...node, children: [] } : node));
    refreshFromWire(left, 2);
    expect(await mutations.undo()).toBe(false);
    expect(told).toEqual(["Could not undo: what it changed is gone."]);
    expect(await mutations.undo()).toBe(true);
    expect([nodeOf("n.a")?.text, nodeOf("n.b")]).toEqual(["n.a", undefined]);
    expect(told).toHaveLength(1);
  });
});

describe("what the page made, where deletes go to Trash", () => {
  beforeEach(() => open(true));
  const inTrash = () => present(nodeOf(trash), "Trash").children;
  /** Twenty rows, each under the one before it or beside it. */
  const LINES = Array.from({ length: 20 }, (_, i) => `${i % 3 === 0 ? "" : "  "}- line ${i}`);
  const paste = async () => {
    const place = { parent: "n.a", position: 0 };
    return present(await mutations.addTree(LINES.join("\n"), "md", place), "a paste").ids;
  };

  it("goes for good when it is taken back", async () => {
    const before = graph();
    const ids = await paste();
    expect(ids).toHaveLength(LINES.length);
    expect(await mutations.undo()).toBe(true);
    expect(graph()).toEqual(before);
    expect(await mutations.redo()).toBe(true);
    expect(ids.every((id) => nodeOf(id) !== undefined)).toBe(true);
    expect(await mutations.undo()).toBe(true);
    expect(graph()).toEqual(before);
    expect(told).toEqual([]);
  });

  it("goes for good when its rows name each other, and stays when someone names one", async () => {
    const before = graph();
    const place = { parent: "n.a", position: 0 };
    const text = `- one\n  - ${NOTE}:: see [[two]]\n- two\n  - ${NOTE}:: [[one]], [[three]]\n  - three`;
    const [one, two, three] = present(await mutations.addTree(text, "tana", place), "a paste").ids;
    expect([one, two].map((id) => nodeOf(id ?? "")?.props[NOTE])).toEqual([
      [{ t: "str", v: `see [[${two}|two]]` }],
      [{ t: "str", v: `[[${one}|one]], [[${three}|three]]` }],
    ]);
    expect(await mutations.undo()).toBe(true);
    expect(graph()).toEqual(before);
    expect(await mutations.redo()).toBe(true);
    await invokeLocal({ id: "node.update", input: { id: "n.b", text: `see [[${one}]]` } });
    expect(await mutations.undo()).toBe(true);
    // What stays names the others, so they stay too.
    expect(new Set(inTrash())).toEqual(new Set([one, two, three]));
    expect(told).toEqual([]);
  });

  it("is kept whole where someone has written in it since", async () => {
    const [first = "", second = "", third = ""] = await paste();
    await invokeLocal({ id: "node.update", input: { id: second, text: "their words" } });
    await invokeLocal({ id: "node.add", input: { id: "n.theirs", text: "", parent: third } });
    expect(await mutations.undo()).toBe(true);
    // Each is judged alone, those under a row before it.
    expect(new Set(inTrash())).toEqual(new Set([second, third]));
    expect(nodeOf(second)?.text).toBe("their words");
    expect(nodeOf(third)?.children).toEqual(["n.theirs"]);
    expect(nodeOf(first)).toBeUndefined();
    expect(await mutations.redo()).toBe(true);
    expect(nodeOf(first)?.children.slice(0, 2)).toEqual([second, third]);
    expect(inTrash()).toEqual([]);
  });

  it("goes for good as an empty row, with the value it was made with, and else is kept", async () => {
    const madeWith = [{ field: NOTE, value: { t: "str" as const, v: "a value" } }];
    const make = async () =>
      present(await mutations.createEmptyNode("n.a", null, { tags: [], props: madeWith }), "a row");
    const [dropped, deleted, kept] = [await make(), await make(), await make()];
    await dropEmptyRow(dropped, madeWith);
    expect(await mutations.deleteNode(deleted, undefined, madeWith)).toBe(true);
    expect([nodeOf(dropped), nodeOf(deleted), inTrash()]).toEqual([undefined, undefined, []]);
    // Nobody says what this one was made with.
    expect(await mutations.deleteNode(kept)).toBe(true);
    expect(inTrash()).toEqual([kept]);
  });

  it("redo prunes the blank with its starting values without putting it in Trash", async () => {
    const madeWith = [{ field: NOTE, value: { t: "str" as const, v: "a value" } }];
    const id = present(
      await mutations.createEmptyNode("n.a", null, { tags: [], props: madeWith }),
      "a row",
    );
    const before = graph();
    await mutations.setNodeText("n.b", "later");
    await dropEmptyRow(id, madeWith);
    const after = graph();
    expect(await mutations.undo()).toBe(true);
    expect(graph()).toEqual(before);
    expect(await mutations.redo()).toBe(true);
    expect(graph()).toEqual(after);
    expect(inTrash()).toEqual([]);
  });

  it("goes for good as a draft that was made into something, and comes back empty", async () => {
    const draft = present(await mutations.createEmptyNode("n.a", null), "a row");
    await mutations.updateNodeContent(draft, "> status");
    expect(await mutations.consumeDraft(draft)).toBe(true);
    expect([nodeOf(draft), inTrash()]).toEqual([undefined, []]);
    expect(await mutations.undo()).toBe(true);
    expect(nodeOf(draft)?.text).toBe("");
  });
});

/** Each gesture on a row, `to` naming another. */
const GESTURES = {
  trash: (id: string) => toTrash(id),
  under: (id: string, to: string) => mutations.moveNodes([id], { parent: to }),
  top: (id: string) => mutations.moveNodes([id], { parent: null }),
  text: (id: string, to: string) => mutations.updateNodeContent(id, `${id} ${to}`),
  delete: (id: string) => mutations.deleteNode(id),
  paste: (id: string) => mutations.addTree("- one\n  - two", "md", { parent: id, position: 0 }),
} as const;
const gesture = fc.record({
  kind: fc.constantFrom<(keyof typeof GESTURES)[]>(
    "trash",
    "trash",
    "under",
    "top",
    "text",
    "delete",
    "paste",
  ),
  id: fc.constantFrom(...ROWS),
  to: fc.constantFrom(...ROWS),
});

const runs = fc.array(gesture, { minLength: 1, maxLength: 8 });

/** Switch Trash on or off, as the person does in Settings. */
const switchTrash = (on: boolean) =>
  invokeLocal({
    id: "node.update",
    input: {
      id: extensionNodeId("core"),
      force: true,
      setProps: [{ field: SYSTEM_IDS.trashEnabledField, value: { t: "bool", v: on } }],
    },
  });

it("makes no delete again for good that was made before Trash was on", async () => {
  let kept = 0;
  await fc.assert(
    fc.asyncProperty(runs, async (run) => {
      open(false);
      for (const { kind, id, to } of run)
        if (nodeOf(id) !== undefined) await GESTURES[kind](id, to);
      const gone = ROWS.filter((id) => nodeOf(id) === undefined);
      told.length = 0;
      while (await mutations.undo());
      expect(await switchTrash(true)).toMatchObject({ status: "succeeded" });
      while (await mutations.redo());
      expect(told).toEqual([]);
      // What went for good then is in Trash now, by itself or under what it went with.
      expect(gone.map((id) => [id, rootOf(id) !== undefined])).toEqual(
        gone.map((id) => [id, true]),
      );
      kept += gone.length;
    }),
    { numRuns: 60 },
  );
  expect(kept).toBeGreaterThan(10);
}, 60_000);

it("takes back and makes again any run of gestures over Trash", async () => {
  let trashed = 0;
  await fc.assert(
    fc.asyncProperty(runs, fc.boolean(), async (run, trashOn) => {
      open(trashOn);
      const began = graph();
      for (const { kind, id, to } of run)
        if (nodeOf(id) !== undefined) await GESTURES[kind](id, to);
      const ended = besidesPlaces();
      trashed += ROWS.filter((id) => rootOf(id) !== undefined).length;
      told.length = 0;
      while (await mutations.undo());
      expect(told).toEqual([]);
      expect(graph()).toEqual(began);
      while (await mutations.redo());
      expect(told).toEqual([]);
      expect(besidesPlaces()).toEqual(ended);
      for (const id of ROWS)
        if (rootOf(id) === undefined) expect(trashProvenanceOf(nodeOf(id))).toBeUndefined();
    }),
    { numRuns: 50 },
  );
  expect(trashed).toBeGreaterThan(30);
}, 60_000);

/**
 * A forest of up to nine rows, written in any order: each under a row before
 * it in the outline, or at the top, with the rows a person deletes, one after
 * another, and the order a view lists them in there.
 */
const forest = fc.integer({ min: 2, max: 9 }).chain((size) =>
  fc.record({
    above: fc.array(fc.nat(), { minLength: size, maxLength: size }),
    written: fc.shuffledSubarray(
      Array.from({ length: size }, (_, i) => i),
      { minLength: size },
    ),
    deleted: fc.shuffledSubarray(
      Array.from({ length: size }, (_, i) => i),
      { minLength: 2 },
    ),
    listed: fc.array(fc.nat(), { minLength: size, maxLength: size }),
  }),
);

/** `forest`'s rows in the order they are written: row `i` is under row `above[i] % (i + 1) - 1`, or at the top. */
function grown({ above, written }: { above: readonly number[]; written: readonly number[] }) {
  const parents = above.map((n, i) => (n % (i + 1)) - 1);
  return written.map((i) =>
    row(
      `r${i}`,
      `x${i}`,
      ...parents.flatMap((parent, child) => (parent === i ? [`r${child}`] : [])),
    ),
  );
}

/** The page over a store that keeps what is deleted and holds `forest`'s rows. */
function openForest(rows_: Parameters<typeof grown>[0]) {
  resetOutlineStore();
  const nodes = [...trashNodes(true), ...grown(rows_)];
  useGraphStore.getState().hydrateFromWire(nodes, 1, "fixtures");
}

it("restores several in whatever order a view lists them, and takes that back", async () => {
  let nested = 0;
  await fc.assert(
    fc.asyncProperty(forest, async (rows_) => {
      openForest(rows_);
      const live = graph();
      for (const i of rows_.deleted)
        if (rootOf(`r${i}`) === undefined) await mutations.deleteNode(`r${i}`);
      const before = graph();
      const roots = present(nodeOf(trash), "Trash").children;
      const from = roots.map((id) => trashProvenanceOf(nodeOf(id))?.from ?? "");
      nested += from.filter((id) => roots.includes(id)).length;
      const listed = roots.toSorted(
        (a, b) => (rows_.listed[Number(a.slice(1))] ?? 0) - (rows_.listed[Number(b.slice(1))] ?? 0),
      );
      expect(await restoreNodes(mutations, listed)).toBe(true);
      expect(graph()).toEqual(live);
      expect(await mutations.undo()).toBe(true);
      expect(graph()).toEqual(before);
      expect(await mutations.redo()).toBe(true);
      expect(graph()).toEqual(live);
    }),
    { numRuns: 60 },
  );
  expect(nested).toBeGreaterThan(5);
}, 60_000);

it("restores all that is in Trash in one step, also what has no place left there", async () => {
  let lost = 0;
  await fc.assert(
    fc.asyncProperty(forest, fc.nat(), async (rows_, which) => {
      openForest(rows_);
      for (const i of rows_.deleted)
        if (rootOf(`r${i}`) === undefined) await mutations.deleteNode(`r${i}`);
      const roots = present(nodeOf(trash), "Trash").children;
      const from = new Set(roots.map((id) => trashProvenanceOf(nodeOf(id))?.from ?? ""));
      // One place, of those with nothing under them now, is gone for good since.
      const places = rows_.above
        .map((_, i) => `r${i}`)
        .filter(
          (id) => from.has(id) && rootOf(id) === undefined && nodeOf(id)?.children.length === 0,
        );
      const gone = places[which % Math.max(1, places.length)];
      if (gone !== undefined) {
        lost += 1;
        const nodes = useGraphStore.getState().wireNodes.filter(({ id }) => id !== gone);
        useGraphStore.getState().hydrateFromWire(
          nodes.map((node) => ({ ...node, children: node.children.filter((id) => id !== gone) })),
          1,
          "fixtures",
        );
      }
      const before = besidesPlaces();
      expect(await restoreNodes(mutations, roots)).toBe(true);
      expect(present(nodeOf(trash), "Trash").children).toEqual([]);
      expect(await mutations.undo()).toBe(true);
      // What had no place says now that it was where the restore put it.
      expect(besidesPlaces()).toEqual(before);
    }),
    { numRuns: 60 },
  );
  expect(lost).toBeGreaterThan(5);
}, 60_000);

it("takes back one move of several rows, whatever order they are written in", async () => {
  await fc.assert(
    fc.asyncProperty(forest, async (rows_) => {
      openForest(rows_);
      const live = graph();
      const ids = rows_.deleted.map((i) => `r${i}`);
      const outermost = ids.filter(
        (id) => !ids.some((other) => other !== id && isUnder({ parentOf }, id, other)),
      );
      await toTrash(...outermost);
      const after = besidesPlaces();
      expect(await mutations.undo()).toBe(true);
      expect(graph()).toEqual(live);
      expect(await mutations.redo()).toBe(true);
      expect(besidesPlaces()).toEqual(after);
    }),
    { numRuns: 60 },
  );
}, 60_000);
