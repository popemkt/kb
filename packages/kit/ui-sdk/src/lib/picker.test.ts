/**
 * The one node picker's contract (`lib/picker`): matching, ranking,
 * query-only filtering, create rows, and what a row shows of a name. Every
 * picker surface — value pickers, text triggers, palette steps — meets this
 * one contract.
 */
import { describe, expect, it } from "vitest";
import {
  CREATE_ROW_ID,
  labelRuns,
  matchCandidate,
  orderCandidates,
  pickerRows,
  readQuery,
  type PickerCandidate,
  type PickerQuery,
} from "./picker";

const ids = (rows: ReturnType<typeof pickerRows>) => rows.map((r) => r.id);

/** Candidates by their names, each its own id. */
const named = (...labels: readonly string[]): PickerCandidate[] =>
  labels.map((label) => ({ id: `n.${label}`, label }));

/** The names `query` offers of `labels`, in order; the create row is "+ <name>". */
const offered = (labels: readonly string[], query: string, more: Partial<PickerQuery> = {}) =>
  pickerRows(named(...labels), { query, ...more }).map((row) =>
    row.kind === "create" ? `+ ${row.name}` : row.label,
  );

/** What `query` matches of `label`, as the letters it marks. */
const marked = (label: string, query: string): string[] | null => {
  const [row] = pickerRows(named(label), { query });
  return row?.kind === "item" ? row.matches.map(([from, to]) => label.slice(from, to)) : null;
};

/** Where the node `id` is. */
const place = (id: string) => (id === "n.1" ? "Kitchen shelf" : "Fri, Dec 25");

/** The rows of candidates with nothing typed. */
const rowsOf = (candidates: readonly PickerCandidate[]) => pickerRows(candidates, { query: "" });

const rankOf = (label: string, id: string, query: string) =>
  matchCandidate({ id, label }, readQuery(query))?.rank ?? null;

/** Long notes of this repository's own store, which a short name's letters are strewn over. */
const NOTES = [
  "Idea (later, owner 2026-10-17): kernel lifecycle hooks like Claude Code mods — before-write (veto/transform), after-commit (react), before/after action, session start; each a kernel point with a contract suite, landing with its first consumer (e.g. trace's label suggestions).",
  "Idea (later, owner 2026-11-25): ping other instances on commit. Today another process's commit is noticed through directory events, bounded by STORE_CHANGES_POLL (1 s), because a long-lived sqlite connection's WAL writes raise no event.",
  "medium/medium: shape labels wrap over several lines (a textarea that grows), not a one-line input cut off with an ellipsis",
  "Make head-band-contrast.e2e.ts cheaper: it is 495 s of the macOS render shards' ~1,360 s, the longest file in the critical path of every PR. Each case photographs the band in four looks over every backdrop",
  "GAP: search is a substring scan, no text index",
];

describe("the ranks of a match", () => {
  it.each([
    ["the name", "due", "x", "exact"],
    ["the name in another case", " DUE ", "x", "exact"],
    ["the name but for its accents", "Dué", "x", "unaccented"],
    ["the start of the name", "Due date", "x", "start"],
    ["the start of a word", "Over due", "x", "wordStart"],
    ["a word start past an earlier place inside a word", "Subdued, due", "x", "wordStart"],
    ["the last word of an id", "Other", "ex.f.due", "id"],
    ["a place inside a word", "Subdued", "x", "within"],
    ["the initials of words that follow one another", "Daily User Edits", "x", "initials"],
    ["letters that sit close together", "view.saved-query", "x", "compact"],
  ] as const)("%s", (_, label, id, rank) => {
    expect(rankOf(label, id, "due")).toBe(rank);
  });

  it("finds every word of the query, in any order, the closer together the better", () => {
    expect(rankOf("GAP: search is a substring scan, no text index", "x", "index search")).toBe(
      "wordStarts",
    );
    expect(rankOf("Research the reindexing", "x", "index search")).toBe("words");
    expect(rankOf("GAP: search is a substring scan", "x", "index search")).toBeNull();
    expect(
      offered(["Kitchen: a new shelf", "Shelf of the kitchen", "Kitchen shelf"], "shelf kit"),
    ).toEqual(["Kitchen shelf", "Shelf of the kitchen", "Kitchen: a new shelf"]);
  });

  it("starts a word anywhere in a script that puts no spaces between them", () => {
    expect(rankOf("東京タワー計画", "x", "タワー")).toBe("wordStart");
  });

  it("puts them in that order, a tie in the source's", () => {
    const labels = [
      "Daily User Edits",
      "Subdued",
      "Over due",
      "Due soon",
      "Due date",
      "Dué",
      "due",
    ];
    expect(offered(labels, "due")).toEqual([
      "due",
      "Dué",
      "Due soon",
      "Due date",
      "Over due",
      "Subdued",
      "Daily User Edits",
    ]);
  });

  it("reads a query's words however they are spaced", () => {
    expect(offered(["Kitchen shelf"], "  kitchen   sh ")).toEqual(["Kitchen shelf"]);
  });

  it("ignores accents either way, a stroke among them", () => {
    expect(marked("Đà Nẵng trip", "da nang")).toEqual(["Đà Nẵng"]);
    expect(marked("Cafe", "café")).toEqual(["Cafe"]);
    // Accents written as letters of their own, after an emoji that is two units long.
    const apart = "🎄 Café Alice".normalize("NFD");
    expect(marked(apart, "cafe")).toEqual(["Café".normalize("NFD")]);
    expect(marked(apart, "alice")).toEqual(["Alice"]);
  });

  it("matches by label or id last segment, never sys.tag.* prefixes or a part of a ULID", () => {
    const tags: PickerCandidate[] = [
      { id: "sys.tag.calendar", label: "calendar" },
      { id: "ex.tag.task", label: "task" },
      { id: "sys.tag.status-option", label: "status-option" },
    ];
    expect(ids(pickerRows(tags, { query: "ta" }))).toEqual([
      "ex.tag.task",
      "sys.tag.status-option",
    ]);
    // A ULID is named by one pasted, six letters of it at least.
    expect(rankOf("Notes", "01KZFW1A5BT06QS7V6X6EBQMZ4", "ebqmz")).toBeNull();
    expect(rankOf("Notes", "01KZFW1A5BT06QS7V6X6EBQMZ4", "6ebqmz")).toBe("id");
    expect(rankOf("Notes", "01KZFW1A5BT06QS7V6X6EBQMZ4", "01KZFW1A5BT06QS7V6X6EBQMZ4")).toBe("id");
    // A single-character query never matches by id alone.
    expect(rankOf("Other", "n.alpha", "a")).toBeNull();
    // A dotted query like `sys.` still reaches system ids.
    expect(rankOf("calendar", "sys.tag.calendar", "sys.")).toBe("id");
    expect(ids(pickerRows(tags, { query: "sys." }))).toEqual([
      "sys.tag.calendar",
      "sys.tag.status-option",
    ]);
    // The id's last segment still matches when query >= 2 chars.
    expect(rankOf("Other", "n.alpha", "al")).toBe("id");
  });
});

describe("a match beside the name", () => {
  const plan: PickerCandidate = {
    id: "n.plan",
    label: "House plan",
    hint: "What we mean to do",
    body: "House plan\nThe hall\nA new shelf in the hall, custom made",
  };
  const row = (query: string) => pickerRows([plan], { query })[0];

  it("finds the words in the body, and shows the line that says what the name does not", () => {
    expect(row("shelf plan")).toMatchObject({
      matches: [[6, 10]],
      hint: "A new shelf in the hall, custom made",
      hintMatches: [[6, 11]],
    });
    expect(row("hall shelf")).toMatchObject({
      hintMatches: [
        [6, 11],
        [19, 23],
      ],
    });
    // The name answers alone: the description stands.
    expect(row("house")).toMatchObject({ hint: "What we mean to do" });
    expect(row("house")).not.toHaveProperty("hintMatches");
    // A word is found where it starts one, and each has to be somewhere.
    expect(row("tom")).toBeUndefined();
    expect(row("shelf garage")).toBeUndefined();
  });

  it("ranks after a name that has the words, and before a guess", () => {
    const shelves = [{ id: "n.a", label: "Bookshelf" }, plan, { id: "n.b", label: "A shelf" }];
    expect(ids(pickerRows(shelves, { query: "shelf" }))).toEqual(["n.b", "n.plan", "n.a"]);
  });

  it("is any query, for a candidate that takes it: after the names, before the guesses", () => {
    const commands: PickerCandidate[] = [
      { id: "search", label: "Search everything…", takesQuery: true },
      { id: "add", label: "Add chart" },
      { id: "art", label: "Art" },
    ];
    expect(ids(pickerRows(commands, { query: "art" }))).toEqual(["art", "search", "add"]);
    expect(ids(pickerRows(commands, { query: "kitchen" }))).toEqual(["search"]);
    expect(ids(pickerRows(commands, { query: "" }))).toEqual(["search", "add", "art"]);
  });
});

describe("a guess", () => {
  it("is the query inside a word, all of it or one of its words", () => {
    expect(offered(["Custom fields", "Tomorrow"], "tom", { canCreate: true })).toEqual([
      "Tomorrow",
      "+ tom",
      "Custom fields",
    ]);
    expect(offered(["Custom fields"], "field tom", { canCreate: true })).toEqual([
      "+ field tom",
      "Custom fields",
    ]);
  });

  it("is words a line apart or more, which a long note holds of most sentences", () => {
    expect(rankOf(NOTES[0] ?? "", "x", "session with Claude")).toBe("strewn");
    expect(offered(NOTES, "session with Claude", { canCreate: true })).toEqual([
      "+ session with Claude",
      NOTES[0],
    ]);
  });

  it("takes three letters: the initials of words in a row, or letters close together", () => {
    expect(offered(["Daily Updates", "Captured URL", "view.saved-query"], "du")).toEqual([]);
    expect(rankOf("Binary assets & VCS", "x", "bav")).toBe("initials");
    expect(marked("Binary assets & VCS", "bav")).toEqual(["B", "a", "V"]);
    expect(rankOf("Data pipeline", "x", "dpi")).toBe("compact");
    expect(marked("Data pipeline", "dapi")).toEqual(["Da", "pi"]);
  });

  it("is never letters strewn across a name, nor initials with a word between them", () => {
    expect(rankOf("Action failures remain localized", "x", "zara")).toBeNull();
    expect(rankOf("Binary files, assets & VCS", "x", "bav")).toBeNull();
    for (const query of ["alice", "recipe"]) expect(offered(NOTES, query)).toEqual([]);
  });

  it("puts the closer letters first", () => {
    expect(offered(["daunted", "module"], "due")).toEqual(["module", "daunted"]);
  });
});

describe("the create row", () => {
  it("offers to create a name nothing is called, trimmed", () => {
    expect(pickerRows(named("Beta"), { query: " Delta ", canCreate: true })).toEqual([
      { kind: "create", id: CREATE_ROW_ID, name: "Delta" },
    ]);
    // Not for a name a candidate already has, whatever its case.
    expect(offered(["Gamma alpha", "Alpha"], "alpha", { canCreate: true })).toEqual([
      "Alpha",
      "Gamma alpha",
    ]);
    // Not for an empty query, and not where minting is not allowed.
    expect(offered(["Beta"], "", { canCreate: true })).toEqual(["Beta"]);
    expect(offered(["Beta"], "Delta")).toEqual([]);
  });

  it("creates a name that differs from one held only in its accents", () => {
    expect(offered(["Má", "Mango"], "ma", { canCreate: true })).toEqual(["Má", "Mango", "+ ma"]);
  });

  it.each(["alice", "recipe", "Stan", "Eve Stan"])(
    "is the first row for %j over long notes",
    (query) => {
      expect(offered(NOTES, query, { canCreate: true })[0]).toBe(`+ ${query}`);
    },
  );

  it("follows the names that match and leads the guesses", () => {
    expect(
      offered(["view.saved-query", "Subdued", "Over due"], "due", { canCreate: true }),
    ).toEqual(["Over due", "+ due", "Subdued", "view.saved-query"]);
    expect(offered(["view.saved-query", "due"], "due", { canCreate: true })).toEqual([
      "due",
      "view.saved-query",
    ]);
  });

  it("is not offered for the name of a node the picker leaves out", () => {
    const but = { canCreate: true, leaveOut: (id: string) => id === "n.Alpha" };
    expect(offered(["Alpha", "Alpha notes"], "alpha", but)).toEqual(["Alpha notes"]);
    expect(offered(["Alpha", "Alpha notes"], "alp", but)).toEqual(["Alpha notes", "+ alp"]);
  });

  it("is beside the limit, which guesses fill only what is left of", () => {
    const labels = ["module", "due one", "due two"];
    expect(offered(labels, "due", { canCreate: true, limit: 2 })).toEqual([
      "due one",
      "due two",
      "+ due",
    ]);
    expect(offered(labels, "due", { canCreate: true, limit: 3 })).toEqual([
      "due one",
      "due two",
      "+ due",
      "module",
    ]);
  });
});

describe("the rows", () => {
  it("an empty query keeps the source's order, up to the limit", () => {
    expect(offered(["Beta", "Alpha", "Gamma"], "")).toEqual(["Beta", "Alpha", "Gamma"]);
    expect(offered(["Beta", "Alpha", "Gamma"], "", { limit: 2 })).toEqual(["Beta", "Alpha"]);
  });

  it("offers a node with no name for an id match alone", () => {
    const nodes: PickerCandidate[] = [
      { id: "01KZKJSDK13P6M6TSQYD8DYXSN", label: "" },
      { id: "n.anchor", label: " " },
      { id: "n.b", label: "Beta" },
    ];
    expect(ids(pickerRows(nodes, { query: "" }))).toEqual(["n.b"]);
    expect(ids(pickerRows(nodes, { query: "anchor" }))).toEqual(["n.anchor"]);
  });

  it("marks what is already picked, and keeps it pickable", () => {
    const rows = pickerRows(named("Alpha", "Beta"), { query: "", selected: new Set(["n.Alpha"]) });
    expect(rows.map((r) => r.kind === "item" && r.selected)).toEqual([true, false]);
  });

  it("carries glyph and note through to item rows", () => {
    const rows = pickerRows([{ id: "ex.tag.task", label: "task", glyph: "#", note: "3 nodes" }], {
      query: "ta",
    });
    expect(rows).toEqual([
      {
        kind: "item",
        id: "ex.tag.task",
        label: "task",
        glyph: "#",
        note: "3 nodes",
        disabled: false,
        matches: [[0, 2]],
        selected: false,
      },
    ]);
  });

  it("carries a node's description through as the row's hint, and no hint when it has none", () => {
    const rows = pickerRows(
      [
        { id: "t.meeting", label: "meeting", hint: "People in a room at a time" },
        { id: "t.task", label: "task", hint: null },
      ],
      { query: "" },
    );
    expect(rows.map((row) => (row.kind === "item" ? row.hint : undefined))).toEqual([
      "People in a room at a time",
      undefined,
    ]);
    expect(rows[1]).not.toHaveProperty("hint");
  });

  it("notes where a node is when another offered has its name, and only then", () => {
    const nodes: PickerCandidate[] = [
      { id: "n.1", label: "Salt", place },
      { id: "n.2", label: "salt", place },
      { id: "n.3", label: "Salt", place, note: "would cycle" },
      { id: "n.4", label: "Pepper", place },
    ];
    const notes = (query: string, limit?: number) =>
      pickerRows(nodes, { query, ...(limit === undefined ? {} : { limit }) }).map((row) =>
        row.kind === "item" ? row.note : row.name,
      );
    expect(notes("")).toEqual(["Kitchen shelf", "Fri, Dec 25", "would cycle", undefined]);
    // The other is not offered: nothing to tell apart.
    expect(notes("salt", 1)).toEqual([undefined]);
  });
});

describe("the order a picker offers with nothing typed", () => {
  const pool: PickerCandidate[] = [
    { id: "sys.tag.calendar", label: "calendar" },
    { id: "ex.tag.task", label: "task" },
    { id: "ex.tag.person", label: "person" },
    { id: "ex.tag.project", label: "project" },
  ];
  const order = (o: Parameters<typeof orderCandidates>[1]) => ids(rowsOf(orderCandidates(pool, o)));

  it("a declared order wins outright, and hides nothing", () => {
    expect(
      order({
        declared: ["ex.tag.person", "ex.tag.task"],
        recent: ["ex.tag.project"],
        emptyQuery: "recent-or-used",
      }),
    ).toEqual(["ex.tag.person", "ex.tag.task", "sys.tag.calendar", "ex.tag.project"]);
  });

  it("otherwise the recently picked first, each where it was first named, then the most used, then the source's order", () => {
    expect(
      order({
        recent: ["ex.tag.project", "ex.tag.person", "ex.tag.project"],
        uses: new Map([["ex.tag.task", 5]]),
      }),
    ).toEqual(["ex.tag.project", "ex.tag.person", "ex.tag.task", "sys.tag.calendar"]);
    expect(order({})).toEqual(pool.map(({ id }) => id));
  });

  it.each(["Task", " Task "])("keeps the exact tag %j ahead of 12 more-used prefixes", (label) => {
    const prefixes = Array.from({ length: 12 }, (_, i) => ({
      id: `ex.tag.task-${i}`,
      label: `Task type ${i}`,
    }));
    const ordered = orderCandidates([...prefixes, { id: "ex.tag.task", label }], {
      uses: new Map(prefixes.map(({ id }) => [id, 10])),
      emptyQuery: "recent-or-used",
    });
    const rows = pickerRows(ordered, { query: " TASK ", limit: 12, canCreate: true });
    expect(ids(rows)).toEqual(["ex.tag.task", ...prefixes.slice(0, 11).map(({ id }) => id)]);
  });

  it("empty query returns recents first, then by use count, then (only matching) the rest", () => {
    const ordered = orderCandidates(pool, {
      recent: ["ex.tag.project"],
      uses: new Map([
        ["ex.tag.task", 5],
        ["ex.tag.person", 2],
      ]),
      emptyQuery: "recent-or-used",
    });
    expect(ids(rowsOf(ordered))).toEqual(["ex.tag.project", "ex.tag.task", "ex.tag.person"]);
    // The unused candidate still appears when the query matches its label.
    expect(ids(pickerRows(ordered, { query: "cal" }))).toEqual(["sys.tag.calendar"]);
  });

  it("finds an unused candidate by its words run together, as its id spells them", () => {
    const ordered = orderCandidates([{ id: "sys.f.days.timeZone", label: "time zone" }], {
      emptyQuery: "recent-or-used",
    });
    expect(ids(pickerRows(ordered, { query: "timezone" }))).toEqual(["sys.f.days.timeZone"]);
  });

  it("requires a label match for an unused candidate with a renamed label", () => {
    const ordered = orderCandidates([{ id: "sys.tag.calendar", label: "Schedule" }], {
      emptyQuery: "recent-or-used",
    });
    expect(ids(pickerRows(ordered, { query: "cal" }))).toEqual([]);
    expect(ids(pickerRows(ordered, { query: "sched" }))).toEqual(["sys.tag.calendar"]);
    expect(ids(pickerRows(ordered, { query: "sys." }))).toEqual(["sys.tag.calendar"]);
  });

  it("does not offer to create a name that already belongs to a hidden candidate", () => {
    const ordered = orderCandidates(pool, { emptyQuery: "recent-or-used" });
    expect(ids(pickerRows(ordered, { query: "calendar", canCreate: true }))).toEqual([
      "sys.tag.calendar",
    ]);
    expect(ids(pickerRows(ordered, { query: "sprint", canCreate: true }))).toEqual([CREATE_ROW_ID]);
  });
});

describe("what a row shows of a name", () => {
  const shown = (label: string, query: string, letters = 32) => {
    const [row] = pickerRows(named(label), { query });
    return labelRuns(label, row?.kind === "item" ? row.matches : [], letters)
      .map((run) => (run.matched ? `<${run.text}>` : run.text))
      .join("");
  };

  it("splits into matched and unmatched runs", () => {
    expect(
      labelRuns(
        "Data pipeline",
        [
          [0, 2],
          [5, 7],
        ],
        32,
      ),
    ).toEqual([
      { text: "Da", matched: true, from: 0 },
      { text: "ta ", matched: false, from: 2 },
      { text: "pi", matched: true, from: 5 },
      { text: "peline", matched: false, from: 7 },
    ]);
  });

  it("starts a name whose match a row would cut off just before the match", () => {
    expect(
      shown("Make head-band-contrast.e2e.ts cheaper: it is 495 s of the render", "render"),
    ).toBe("…495 s of the <render>");
    // A row with room for the match shows the name from its start.
    expect(shown("Repair the broken edges of a drawing", "drawing", 40)).toBe(
      "Repair the broken edges of a <drawing>",
    );
    // The match shows as it is: the name shows from its start.
    expect(shown("Make head-band-contrast cheaper", "contrast")).toBe(
      "Make head-band-<contrast> cheaper",
    );
    // One long word has no word to start at: it starts at the match.
    expect(shown(`${"x".repeat(40)}render`, "render")).toBe("…<render>");
  });

  it("starts a name matched by a long query from its start at its start", () => {
    const name = "A very long name that a person types out in full, word by word";
    expect(shown(name, name)).toBe(`<${name}>`);
  });
});
