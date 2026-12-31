import { describe, expect, it } from "vitest";
import { bundledSeed } from "@kb/bundled";
import { TAG_IDS } from "@kb/tags";
import { SHORTCUT_IDS } from "@kb/keybindings";
import { SYSTEM_IDS, viewOptionId } from "@kb/model";
import type { WireNode } from "@kb/contracts";
import { type OutlineNode, schemaOf } from "@kb/ui-sdk";
import { NODE_NAMES } from "@/fixtures/node-names";
import {
  browsePalette,
  buildPaletteIndex,
  offersCommand,
  paletteIndexOf,
  searchPalette,
  withNodeCommands,
  withPlaces,
  withRecent,
  type PaletteIndex,
} from "@/lib/palette-index";

const ISO = "2026-08-08T00:00:00.000Z";

function node(id: string, text: string, props: WireNode["props"] = {}): WireNode {
  return {
    id,
    text,
    props,
    children: [],
    createdAt: ISO,
    updatedAt: ISO,
  };
}

const COMMAND: WireNode["props"] = {
  [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.command }],
};

/** `node`, last edited `minutes` after the others. */
const edited = (one: WireNode, minutes: number): WireNode => ({
  ...one,
  updatedAt: new Date(Date.parse(ISO) + minutes * 60_000).toISOString(),
});

/** Every candidate `index` holds, in its order. */
const entriesOf = (index: PaletteIndex) => [
  ...index.nodeCommands,
  ...index.commands,
  ...index.removals,
  ...index.nodes(),
  ...index.system(),
];

const idsOf = (index: PaletteIndex, query: string) => searchPalette(index, query).map((r) => r.id);

/** The labels and notes the rows of `query` show. */
const shown = (rows: ReturnType<typeof searchPalette>) =>
  rows.map((row) => (row.kind === "item" ? [row.label, row.note] : [row.name]));

/**
 * The queries of two or three words a person asked kb's own store, and the
 * start of the name of the node each meant.
 */
const ASKED: readonly (readonly [query: string, means: string])[] = [
  ["search index", "GAP: search is a substring scan, no text index"],
  ["canvas delete", "C canvas professionalism overhaul"],
  ["delete canvas", "C canvas professionalism overhaul"],
  ["graph edges", "GAP: the extension dependency graph has no command"],
  ["sqlite store", "GAP: no SQLite index behind the store port"],
  ["query builder results", "Query builder: a query that comes back"],
  ["reference sort", "GAP: tables and boards sort, filter and group references"],
  ["backdrop contrast", "Make head-band-contrast.e2e.ts cheaper"],
  ["day shortcut", "GAP: Day stepping has no default shortcut"],
  ["undo canvas", "GAP: ⌘Z in an open canvas undoes edits"],
  ["view migrate", "GAP: views.migrate keeps a second list"],
  ["board columns", "GAP: a board wider than its pane"],
  ["field locked", "GAP: locked field rows render read-only"],
  ["canvas camera document", "GAP: canvas camera lives on the canvas document"],
  ["tag color", "kb reskin W8b"],
  ["git merge conflict", "GAP: a merge's conflicts are returned"],
  ["theme graph", "GAP: graph themes are a closed set"],
];

describe("palette index", () => {
  it("keeps template source rows out of typed search and the template page in Recent", () => {
    const index = buildPaletteIndex([
      { ...node(TAG_IDS.templates, "Templates"), children: ["page"] },
      { ...node("page", "Trip template"), children: ["heading"] },
      { ...node("heading", "Notes"), children: ["source"] },
      node("source", "ZephyrDraftOnly"),
      node("copy", "ZephyrDraftOnly"),
    ]);
    expect(idsOf(index, "ZephyrDraftOnly")).toEqual(["copy"]);
    expect(idsOf(index, "Trip template")).toEqual([]);
    expect(browsePalette(index, ["page"], []).map((row) => row.id)).toEqual(["page"]);
  });

  it("offers the commands, the person's nodes and kb's own apart", () => {
    const nodes = [
      node(SYSTEM_IDS.field, "sys.field"),
      node(SYSTEM_IDS.command, "sys.command"),
      node(SYSTEM_IDS.cmdAddNode, "Add node", COMMAND),
      node("tag.todo", "todo", { [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }] }),
      node("n.1", "Ship palette"),
    ];
    const index = buildPaletteIndex(nodes);
    expect(index.commands.map(({ id }) => id)).toEqual([SYSTEM_IDS.cmdAddNode]);
    expect(index.nodes().map(({ id }) => id)).toEqual(["tag.todo", "n.1"]);
    expect(index.system().map(({ id }) => id)).toEqual([SYSTEM_IDS.field, SYSTEM_IDS.command]);
  });

  it("offers nothing in Trash, among its nodes, its commands or the last stood at", () => {
    const index = withRecent(
      buildPaletteIndex([
        { ...node(SYSTEM_IDS.trash, "Trash"), children: ["n.gone", "cmd.gone"] },
        { ...node("n.gone", "Shelf plan"), children: ["n.under"] },
        node("n.under", "Shelf under it"),
        node("cmd.gone", "Shelf command", COMMAND),
        node("n.live", "Shelf"),
      ]),
      ["n.gone", "n.live"],
    );
    expect(idsOf(index, "shelf")).toEqual(["n.live"]);
    const lead = browsePalette(index, ["n.gone", "n.live"], []);
    expect(lead.flatMap((row) => (row.kind === "item" ? [row.id] : []))).toEqual(["n.live"]);
  });

  it("goes to Trash for its name, before it puts the open page there, and names no view of it", () => {
    const view = (id: string, text: string) =>
      node(id, text, { [SYSTEM_IDS.viewField]: [{ t: "ref", v: viewOptionId("outline.table") }] });
    const index = withNodeCommands(
      buildPaletteIndex([
        ...bundledSeed(ISO),
        // A view a person named is one to open; one no node shows is found by its kind.
        view("n.saved", "Trash by month"),
        view("n.stray", ""),
        node("n.page", "Shelf plan"),
      ]),
      [
        { id: "node.open", label: "Open the trash panel", removes: false },
        { id: "node.delete", label: "Move to Trash", removes: true },
      ],
      "Shelf plan",
    );
    expect(idsOf(index, "trash")).toEqual([
      "n.saved",
      "node.open",
      SYSTEM_IDS.cmdGoTrash,
      "node.delete",
    ]);
    expect(idsOf(index, "table")).toContain("n.stray");
    expect(index.node(`view.${SYSTEM_IDS.trash}`)).toBeNull();
  });

  it("puts the node each query means first, and has every one of them in its rows", () => {
    const index = buildPaletteIndex(NODE_NAMES.map((name, i) => node(`n.${i}`, name)));
    const places = ASKED.map(([query, means]) =>
      searchPalette(index, query).findIndex(
        (row) => row.kind === "item" && row.label.startsWith(means),
      ),
    );
    expect(places).not.toContain(-1);
    expect(places.filter((place) => place === 0).length).toBeGreaterThanOrEqual(14);
  });

  it("breaks a tie by command, then by the nodes last stood at, then by the last edit", () => {
    const index = withRecent(
      buildPaletteIndex([
        node("n.old", "Kitchen shelf"),
        edited(node("n.new", "Kitchen table"), 5),
        node("n.stood", "Kitchen lamp"),
        node("sys.cmd.kitchen", "Kitchen timer", COMMAND),
      ]),
      ["n.gone", "n.stood"],
    );
    expect(idsOf(index, "kitchen")).toEqual(["sys.cmd.kitchen", "n.stood", "n.new", "n.old"]);
  });

  it("ranks every match before it cuts the list, at 20 rows", () => {
    const many = Array.from({ length: 40 }, (_, i) => node(`n.${i}`, `The alpha plan ${i}`));
    const index = buildPaletteIndex([...many, node("n.alpha", "Alpha")]);
    const ids = idsOf(index, "alpha");
    expect(ids).toHaveLength(20);
    expect(ids[0]).toBe("n.alpha");
  });

  it("leaves kb's own nodes out, but for a query for one, or that nothing else answers", () => {
    const kbs = node("sys.view.graph.neighbourhood", "Neighbourhood");
    const mine = node("n.1", "The neighbours' party");
    expect(idsOf(buildPaletteIndex([kbs, mine]), "neigh")).toEqual(["n.1"]);
    expect(idsOf(buildPaletteIndex([kbs, mine]), "sys.view")).toEqual([kbs.id]);
    expect(idsOf(buildPaletteIndex([kbs]), "neigh")).toEqual([kbs.id]);
  });

  it("finds a node by its id pasted, and by none of the few letters many ids share", () => {
    const id = "01M9K1JG70AE5JT9JMXKHNM4DA";
    const index = buildPaletteIndex([node(id, "Kitchen shelf"), node("n.1", "Table")]);
    expect(idsOf(index, id)).toEqual([id]);
    expect(idsOf(index, id.slice(-6))).toEqual([id]);
    expect(idsOf(index, "01M9K")).toEqual([]);
  });

  it("lists a node by its title and finds it by its title or its text", () => {
    const nodes = [
      node("f.who", "who", { [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }] }),
      node("t.task", "task", {
        [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
        [SYSTEM_IDS.tagTitleField]: [{ t: "str", v: "[[sys.f.node.text]] for [[f.who]]" }],
      }),
      node("n.ann", "Ann"),
      node("n.notes", "Write the notes", {
        [SYSTEM_IDS.typeField]: [{ t: "ref", v: "t.task" }],
        "f.who": [{ t: "ref", v: "n.ann" }],
      }),
    ];
    const index = buildPaletteIndex(nodes);
    const titled = (query: string) => searchPalette(index, query).find((h) => h.id === "n.notes");
    expect(titled("for ann")).toMatchObject({ label: "Write the notes for Ann" });
    expect(titled("write the notes")).toMatchObject({ label: "Write the notes for Ann" });
  });

  it("finds a document by the words of its text, and shows the line that holds them", () => {
    const nodes = [
      node("t.doc", "document", {
        [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
        [SYSTEM_IDS.tagDocumentField]: [{ t: "bool", v: true }],
      }),
      node("n.shelf", "Shelf"),
      node("n.doc", "# House plan\n\nThe hall.\nA **new** [[n.shelf|shelf]] over the sink.", {
        [SYSTEM_IDS.typeField]: [{ t: "ref", v: "t.doc" }],
      }),
    ];
    const rows = searchPalette(buildPaletteIndex(nodes), "new shelf plan");
    expect(rows).toMatchObject([
      {
        id: "n.doc",
        label: "House plan",
        matches: [[6, 10]],
        hint: "A new shelf over the sink.",
        hintMatches: [
          [2, 5],
          [6, 11],
        ],
      },
    ]);
  });

  it("lists a node command once, in the place of the global command it is", () => {
    // A node command a key binds is a command node too (Copy as… on
    // Mod-Shift-C): one act, one row, so no two rows share an id.
    const command = node("sys.cmd.both", "Both", COMMAND);
    const faced = node("sys.cmd.faced", "Faced", COMMAND);
    const index = withNodeCommands(
      buildPaletteIndex([command, faced, node("n1", "Check up with Rob")]),
      [
        { id: "sys.cmd.both", label: "Both", removes: false },
        { id: "node.face", label: "Face", faceOf: "sys.cmd.faced", removes: false },
      ],
      "Fixture root",
    );
    expect(index.nodeCommands.map(({ id, note }) => [id, note])).toEqual([
      ["sys.cmd.both", "Fixture root"],
      ["node.face", "Fixture root"],
    ]);
    expect(index.commands).toEqual([]);
  });

  it("knows each command it lists or finds from a node to open", () => {
    const index = withNodeCommands(
      buildPaletteIndex([...bundledSeed(ISO), node("n.1", "Filter coffee")]),
      [
        { id: "node.filter", label: "Filter…", faceOf: SYSTEM_IDS.cmdViewFilter, removes: false },
        { id: "node.delete", label: "Delete node", removes: true },
      ],
      "Fixture root",
    );
    const browsed = browsePalette(index, ["n.1"], []);
    // Every one of them, so what is past the first few can be browsed to.
    expect(browsed).toHaveLength(1 + index.commands.length);
    const nodes = (rows: ReturnType<typeof searchPalette>) =>
      rows.filter(({ id }) => !offersCommand(index, id)).map(({ id }) => id);
    expect(nodes(browsed)).toEqual(["n.1"]);
    expect(nodes(searchPalette(index, "filter"))).toEqual(["n.1"]);
    expect(idsOf(index, "filter")).toContain("node.filter");
    expect(idsOf(index, "delete")).toEqual(["node.delete"]);
    expect(offersCommand(index, "node.delete")).toBe(true);
  });

  it("opens on the nodes last stood at, then its commands, and names no other node", () => {
    let named = 0;
    const counting = (one: WireNode): WireNode => ({
      ...one,
      get text() {
        named += 1;
        return one.text;
      },
    });
    const recent = Array.from({ length: 10 }, (_, i) => node(`n.${i}`, `Recent ${i}`));
    const nodes = [
      ...recent,
      ...Array.from({ length: 30 }, (_, i) => node(`sys.cmd.${i}`, `Command ${i}`, COMMAND)),
      counting(node("n.other", "Check up with Rob")),
    ];
    // The page has the rows of a snapshot before a palette opens on it.
    schemaOf({ wireNodes: nodes });
    named = 0;
    const index = buildPaletteIndex(nodes);
    const lead = { id: "menu", label: "Commands for Today…" };
    const ids = browsePalette(index, ["n.gone", ...recent.map(({ id }) => id)], [lead]).map(
      ({ id }) => id,
    );
    expect(ids).toHaveLength(8 + 1 + 30);
    expect(ids.slice(0, 10)).toEqual([
      ...recent.slice(0, 8).map(({ id }) => id),
      "menu",
      "sys.cmd.0",
    ]);
    expect(named).toBe(0);
    expect(idsOf(index, "rob")).toEqual(["n.other"]);
    const once = named;
    searchPalette(index, "check");
    expect(named).toBe(once);
  });

  it("indexes a snapshot once, so the palette opened again names nothing", () => {
    const nodes = [node("n1", "Check up with Rob")];
    expect(paletteIndexOf(nodes)).toBe(paletteIndexOf(nodes));
    expect(idsOf(paletteIndexOf([node("n2", "Check up with Ann")]), "ann")).toEqual(["n2"]);
  });

  it("reads each of 50,000 names once for a letter typed", () => {
    // A keystroke's cost is how many candidates it matches, which no load can change.
    const index = buildPaletteIndex([
      node(SYSTEM_IDS.cmdAddNode, "Add node", COMMAND),
      ...Array.from({ length: 50_000 }, (_, i) =>
        node(`01BENCH${String(i).padStart(20, "0")}`, `node ${i}`),
      ),
    ]);
    let reads = 0;
    const counted = index.nodes().map((entry) => ({
      id: entry.id,
      get label() {
        reads += 1;
        return entry.label;
      },
    }));
    const keystroke = { ...index, nodes: () => counted };
    searchPalette(keystroke, "node 1");
    // Kept as read: the next letter reads only the rows it shows.
    const first = reads;
    expect(first).toBeLessThanOrEqual(counted.length + 2 * 20);
    expect(shown(searchPalette(keystroke, "node 1234")).at(0)).toEqual(["node 1234", undefined]);
    expect(reads - first).toBeLessThanOrEqual(2 * 20);
  });
});

describe("where a row's node lives", () => {
  const outline = (
    id: string,
    text: string,
    more: Partial<Pick<OutlineNode, "parentId" | "tags" | "props" | "updatedAt">> = {},
  ): OutlineNode => ({
    id,
    text,
    parentId: null,
    children: [],
    collapsed: true,
    props: {},
    tags: [],
    createdAt: ISO,
    updatedAt: ISO,
    ...more,
  });

  it("is its parent, else its first tag; a tag or a field is one; a command says nothing", () => {
    const nodes = [
      outline("n.day", "Fri, Dec 25"),
      outline("n.milk", "Buy milk", { parentId: "n.day" }),
      outline("n.ann", "Buy Ann a gift", {
        tags: [{ id: "t.todo", name: "todo", state: "live", color: undefined } as never],
      }),
      outline("n.lone", "Buy time"),
      outline("t.buy", "Buy", {
        parentId: "n.day",
        props: { [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }] },
      }),
      outline("sys.cmd.buy", "Buy now", { parentId: "n.day", props: COMMAND }),
    ];
    const index = buildPaletteIndex(nodes.map((n) => node(n.id, n.text, n.props)));
    const rows = withPlaces(
      searchPalette(index, "buy"),
      index,
      new Map(nodes.map((n) => [n.id, n])),
    );
    expect(Object.fromEntries(shown(rows))).toEqual({
      Buy: "tag",
      "Buy now": undefined,
      "Buy milk": "Fri, Dec 25",
      "Buy Ann a gift": "todo",
      "Buy time": undefined,
    });
  });

  it("tells two of one name in one place apart by when each was edited", () => {
    const nodes = [
      outline("n.day", "Fri, Dec 25"),
      outline("n.1", "Call Ann", { parentId: "n.day" }),
      outline("n.2", "Call Ann", { parentId: "n.day", updatedAt: "2026-08-09T00:00:00.000Z" }),
      outline("n.3", "Call Ann", { parentId: "n.1" }),
    ];
    const index = buildPaletteIndex(nodes.map((n) => node(n.id, n.text)));
    const notes = shown(
      withPlaces(searchPalette(index, "call"), index, new Map(nodes.map((n) => [n.id, n]))),
    ).map(([, note]) => note);
    expect(new Set(notes).size).toBe(3);
    expect(notes.filter((note) => note?.startsWith("Fri, Dec 25 · Aug") === true)).toHaveLength(2);
    expect(notes).toContain("Call Ann");
  });
});

it("keeps registered surface intents out of global browsing and search", () => {
  const nodes = bundledSeed(ISO);
  const commands = nodes.filter((row) => row.props[SHORTCUT_IDS.commandContext] !== undefined);
  expect(commands).toHaveLength(132);
  const index = buildPaletteIndex(nodes);
  const listed = new Set(entriesOf(index).map(({ id }) => id));
  for (const command of commands) {
    expect(listed.has(command.id)).toBe(false);
    expect(idsOf(index, command.text)).not.toContain(command.id);
  }
  const listedCommands = index.commands.map(({ id }) => id);
  expect(listedCommands).toContain(SYSTEM_IDS.cmdAddNode);
  expect(listedCommands).toContain(SYSTEM_IDS.cmdExpandAll);
});
