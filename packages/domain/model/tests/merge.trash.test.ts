/**
 * Trash in a merge (DESIGN.md → Merge → Trash in a merge): each row of the
 * plan's table (docs/research/2026-12-27-trash-plan.md, section 4), both ways
 * round, over a node with two levels under it, and the cases its rules are
 * worded for.
 *
 * Red case: a merge that holds the three fields of a root for content, and
 * asks of what one side deleted only whether that very node was changed. A
 * node put in Trash here and there is then a conflict or loses its day, one
 * restored here and cleaned up there comes back without what was under it,
 * and work on one side goes into Trash without a word.
 */
import { describe, expect, test } from "bun:test";
import { mergeNodeSets } from "../src/merge.ts";
import { SYSTEM_IDS, type NodeId } from "../src/model.ts";
import { trashProvenanceOf } from "../src/trash.ts";
import { Clone, REF_FIELD, TRASH, WEAK_FIELD } from "./trash-clone.ts";

/** The day every merge here is made on, and the days before it that something was put in Trash. */
const TODAY = { year: 2026, month: 12, day: 27 };
const OCTOBER = "2026-10-05";
const NOVEMBER = "2026-11-20";

const [HOME, SHELF, PLAN, STEP, DETAIL, NOTE] = [
  "01KHOME",
  "01KSHELF",
  "01KPLAN",
  "01KSTEP",
  "01KDETAIL",
  "01KNOTE",
] as const;

/** Home holds Plan › Step › Detail; Shelf and Note stand beside it. */
const LIVE = new Clone().with((store) => {
  store.add(HOME, "Home", null);
  store.add(SHELF, "Shelf", null);
  store.add(NOTE, "Note", null);
  store.add(PLAN, "Plan", HOME);
  store.add(STEP, "Step", PLAN);
  store.add(DETAIL, "Detail", STEP);
});
/** The same, with Plan in Trash since October. */
const TRASHED = LIVE.with((store) => store.trash(PLAN, OCTOBER));

/** What a person sees of `nodes` under `parent`: each node on its line, a root in Trash with where it was. */
function outline(store: Clone, parent: NodeId | null, depth = 0): string[] {
  const under =
    parent === null
      ? store.nodes.filter((node) => store.parentOf(node.id) === null).map((node) => node.id)
      : store.get(parent).children;
  return under.flatMap((id) => {
    const node = store.get(id);
    const was = trashProvenanceOf(node);
    const from = was?.from === null ? "the top level" : was?.from;
    const line =
      was === undefined ? node.text : `${node.text} (since ${was.at}, was under ${from})`;
    return [`${"  ".repeat(depth)}${line}`, ...outline(store, id, depth + 1)];
  });
}

interface Merge {
  /** What each clone holds, changed from `base`. */
  readonly base: Clone;
  readonly one: (store: Clone) => void;
  readonly other: (store: Clone) => void;
}

function merge({ base, one, other }: Merge) {
  const [ours, theirs] = [base.with(one).nodes, base.with(other).nodes];
  const { nodes, conflicts } = mergeNodeSets(base.nodes, ours, theirs, TODAY, []);
  const store = new Clone(nodes);
  return {
    store,
    home: outline(store, HOME),
    trash: outline(store, TRASH),
    conflicts: conflicts.map(({ id, reason }) => `${id}: ${reason}`).toSorted(),
  };
}

type Outcome = ReturnType<typeof merge>;

/** A case that comes out the same whichever side is ours. */
function bothWays(name: string, sides: Merge, expected: (outcome: Outcome) => void): void {
  test(`${name}, ours`, () => expected(merge(sides)));
  test(`${name}, theirs`, () => expected(merge({ ...sides, one: sides.other, other: sides.one })));
}

const untouched = () => {};
const trashPlan = (day: string) => (store: Clone) => store.trash(PLAN, day);
const purgePlan = (store: Clone) => store.purge(PLAN);

const WHOLE = ["Plan (since 2026-12-27, was under 01KHOME)", "  Step", "    Detail"];
const WHOLE_SINCE_OCTOBER = ["Plan (since 2026-10-05, was under 01KHOME)", "  Step", "    Detail"];

describe("trashed on one side", () => {
  bothWays(
    "untouched on the other: in Trash since the day of the merge",
    { base: LIVE, one: trashPlan(OCTOBER), other: untouched },
    ({ home, trash, conflicts, store }) => {
      expect(home).toEqual([]);
      expect(trash).toEqual(WHOLE);
      expect(trashProvenanceOf(store.get(PLAN))?.rank).toBe(LIVE.get(PLAN).order ?? "");
      expect(conflicts).toEqual([]);
    },
  );

  const work: readonly [string, (store: Clone) => void, readonly string[], NodeId][] = [
    [
      "edited",
      (store) => store.edit(PLAN, "Plan B"),
      ["Plan B (since 2026-12-27, was under 01KHOME)", "  Step", "    Detail"],
      PLAN,
    ],
    [
      "given a value deep in it",
      (store) => store.set(DETAIL, REF_FIELD, { t: "ref", v: NOTE }),
      WHOLE,
      DETAIL,
    ],
    [
      "written under, deep in it",
      (store) => {
        store.add("01KNEW", "New", DETAIL);
        store.add("01KNEWER", "Newer", "01KNEW");
      },
      [...WHOLE, "      New", "        Newer"],
      DETAIL,
    ],
    [
      "given a node that stood elsewhere",
      (store) => store.move(NOTE, STEP),
      [...WHOLE, "    Note"],
      STEP,
    ],
    [
      "rearranged inside",
      (store) => store.move(DETAIL, PLAN),
      ["Plan (since 2026-12-27, was under 01KHOME)", "  Step", "  Detail"],
      DETAIL,
    ],
  ];
  for (const [name, other, trash, reported] of work)
    bothWays(
      `${name} on the other: in Trash with that work, and reported`,
      { base: LIVE, one: trashPlan(OCTOBER), other },
      (outcome) => {
        expect(outcome.home).toEqual([]);
        expect(outcome.trash).toEqual([...trash]);
        expect(outcome.conflicts).toEqual([`${reported}: deleted-and-modified`]);
      },
    );

  bothWays(
    "with the work the other side did too: in Trash, and nothing is reported",
    {
      base: LIVE,
      one: (store) => {
        store.edit(DETAIL, "Fine detail");
        store.move(PLAN, SHELF);
        store.trash(SHELF, OCTOBER);
      },
      other: (store) => {
        store.edit(DETAIL, "Fine detail");
        store.move(PLAN, SHELF);
      },
    },
    ({ trash, conflicts }) => {
      expect(trash).toEqual([
        "Shelf (since 2026-12-27, was under the top level)",
        "  Plan",
        "    Step",
        "      Fine detail",
      ]);
      expect(conflicts).toEqual([]);
    },
  );

  bothWays(
    "trashed on the other too: in Trash since the later day, no conflict",
    { base: LIVE, one: trashPlan(OCTOBER), other: trashPlan(NOVEMBER) },
    ({ home, trash, conflicts }) => {
      expect(home).toEqual([]);
      expect(trash).toEqual(["Plan (since 2026-11-20, was under 01KHOME)", "  Step", "    Detail"]);
      expect(conflicts).toEqual([]);
    },
  );

  bothWays(
    "in Trash on the other with what it was in: a root of its own, no conflict",
    { base: LIVE, one: trashPlan(OCTOBER), other: (store) => store.trash(HOME, NOVEMBER) },
    ({ trash, conflicts }) => {
      expect(trash.toSorted()).toEqual(
        // Home was live on one side until today; Plan was in Trash on both, since November at the latest.
        [
          "Home (since 2026-12-27, was under the top level)",
          "Plan (since 2026-11-20, was under 01KHOME)",
          "  Step",
          "    Detail",
        ].toSorted(),
      );
      expect(conflicts).toEqual([]);
    },
  );

  bothWays(
    "deleted for good on the other: whole, in Trash, and reported",
    { base: LIVE, one: trashPlan(OCTOBER), other: purgePlan },
    ({ trash, conflicts }) => {
      expect(trash).toEqual(WHOLE);
      expect(conflicts).toEqual(["01KPLAN: deleted-and-modified"]);
    },
  );

  bothWays(
    "edited and trashed, deleted for good on the other: in Trash with the edit, and reported",
    {
      base: LIVE,
      one: (store) => {
        store.edit(PLAN, "Plan B");
        store.trash(PLAN, OCTOBER);
      },
      other: purgePlan,
    },
    ({ trash, conflicts }) => {
      expect(trash).toEqual([
        "Plan B (since 2026-12-27, was under 01KHOME)",
        "  Step",
        "    Detail",
      ]);
      expect(conflicts).toEqual(["01KPLAN: deleted-and-modified"]);
    },
  );

  bothWays(
    "a part of it deleted for good on the other: that part stays in it, and is reported",
    { base: LIVE, one: trashPlan(OCTOBER), other: (store) => store.purge(STEP) },
    ({ trash, conflicts }) => {
      expect(trash).toEqual(WHOLE);
      expect(conflicts).toEqual(["01KSTEP: deleted-and-modified"]);
    },
  );

  const moveAway = (store: Clone) => store.move(PLAN, SHELF);
  test("moved elsewhere on the other: ours is kept, in Trash, and reported as a place", () => {
    const outcome = merge({ base: LIVE, one: trashPlan(OCTOBER), other: moveAway });
    expect(outcome.trash).toEqual(WHOLE);
    expect(outline(outcome.store, SHELF)).toEqual([]);
    expect(outcome.conflicts).toEqual(["01KPLAN: modified-both-position"]);
  });
  test("moved elsewhere on ours: ours is kept, not in Trash, and reported as a place", () => {
    const outcome = merge({ base: LIVE, one: moveAway, other: trashPlan(OCTOBER) });
    expect(outcome.trash).toEqual([]);
    expect(outline(outcome.store, SHELF)).toEqual(["Plan", "  Step", "    Detail"]);
    expect(outcome.store.get(PLAN).props).toEqual({});
    expect(outcome.conflicts).toEqual(["01KPLAN: modified-both-position"]);
  });

  bothWays(
    "a part of it taken out on the other: that part is not in Trash, and nothing is reported",
    { base: LIVE, one: trashPlan(OCTOBER), other: (store) => store.move(STEP, SHELF) },
    ({ trash, conflicts, store }) => {
      expect(trash).toEqual(["Plan (since 2026-12-27, was under 01KHOME)"]);
      expect(outline(store, SHELF)).toEqual(["Step", "  Detail"]);
      expect(conflicts).toEqual([]);
    },
  );
});

describe("in Trash on both sides before", () => {
  bothWays(
    "untouched, and deleted for good on the other: gone, no conflict",
    { base: TRASHED, one: untouched, other: purgePlan },
    ({ store, trash, conflicts }) => {
      expect(trash).toEqual([]);
      for (const id of [PLAN, STEP, DETAIL]) expect(store.has(id)).toBe(false);
      expect(conflicts).toEqual([]);
    },
  );

  bothWays(
    "edited there, deep in it, and deleted for good on the other: whole, with the edit, and reported",
    { base: TRASHED, one: (store) => store.edit(STEP, "Step two"), other: purgePlan },
    ({ trash, conflicts }) => {
      expect(trash).toEqual([
        "Plan (since 2026-12-27, was under 01KHOME)",
        "  Step two",
        "    Detail",
      ]);
      expect(conflicts).toEqual(["01KSTEP: deleted-and-modified"]);
    },
  );

  bothWays(
    "written under there, and deleted for good on the other: whole, and reported",
    { base: TRASHED, one: (store) => store.add("01KNEW", "New", PLAN), other: purgePlan },
    ({ trash, conflicts }) => {
      expect(trash).toEqual([...WHOLE, "  New"]);
      expect(conflicts).toEqual(["01KPLAN: deleted-and-modified"]);
    },
  );

  bothWays(
    "restored, and cleaned up on the other: restored whole, and reported",
    { base: TRASHED, one: (store) => store.restore(PLAN), other: purgePlan },
    ({ home, trash, conflicts, store }) => {
      expect(home).toEqual(["Plan", "  Step", "    Detail"]);
      expect(trash).toEqual([]);
      expect(store.get(PLAN).props).toEqual({});
      expect(conflicts).toEqual(["01KPLAN: deleted-and-modified"]);
    },
  );

  bothWays(
    "restored, and a part of it deleted for good on the other: restored whole, and the part reported",
    { base: TRASHED, one: (store) => store.restore(PLAN), other: (store) => store.purge(STEP) },
    ({ home, conflicts }) => {
      expect(home).toEqual(["Plan", "  Step", "    Detail"]);
      expect(conflicts).toEqual(["01KSTEP: deleted-and-modified"]);
    },
  );

  bothWays(
    "restored, and edited in Trash on the other: restored with the edit, no conflict",
    {
      base: TRASHED,
      one: (store) => store.restore(PLAN),
      other: (store) => store.edit(PLAN, "Plan B"),
    },
    ({ home, trash, conflicts }) => {
      expect(home).toEqual(["Plan B", "  Step", "    Detail"]);
      expect(trash).toEqual([]);
      expect(conflicts).toEqual([]);
    },
  );

  bothWays(
    "moved to two places in Trash: no conflict, the later day's place",
    {
      base: TRASHED.with((store) => {
        store.trash(NOTE, OCTOBER);
        store.trash(SHELF, NOVEMBER);
      }),
      one: (store) => store.move(PLAN, NOTE),
      other: (store) => store.move(PLAN, SHELF),
    },
    ({ store, conflicts }) => {
      expect(outline(store, SHELF)).toEqual(WHOLE_SINCE_OCTOBER);
      expect(conflicts).toEqual([]);
    },
  );

  bothWays(
    "given a node that was live: the day starts again, so nothing live a moment ago is due",
    { base: TRASHED, one: (store) => store.move(NOTE, PLAN), other: untouched },
    ({ trash, conflicts }) => {
      expect(trash).toEqual([...WHOLE, "  Note"]);
      expect(conflicts).toEqual([]);
    },
  );
});

describe("deleted for good on one side, and referred to on the other", () => {
  const query = `[:find ?n :where [?n :f/${REF_FIELD} ?t] [?t :node/id "${STEP}"]]`;
  const ways: readonly [string, (store: Clone) => void][] = [
    ["a mention", (store) => store.edit(NOTE, `Ask about [[${STEP}|the step]]`)],
    ["a reference value", (store) => store.set(NOTE, REF_FIELD, { t: "ref", v: STEP })],
    ["a field's use", (store) => store.set(NOTE, STEP, { t: "str", v: "yes" })],
    ["an id in a query", (store) => store.set(NOTE, SYSTEM_IDS.queryField, { t: "str", v: query })],
    [
      "an id in what nothing reads",
      (store) => store.set(NOTE, "01KCALL", { t: "str", v: `{"input":"line\\n${STEP}"}` }),
    ],
  ];
  for (const [name, refer] of ways) {
    bothWays(
      `by ${name}: whole, in Trash, and the node it names is reported`,
      { base: TRASHED, one: refer, other: purgePlan },
      ({ trash, conflicts }) => {
        expect(trash).toEqual(WHOLE);
        expect(conflicts).toEqual(["01KSTEP: deleted-and-modified"]);
      },
    );
    bothWays(
      `by ${name} it held when it deleted it: gone, and not asked again`,
      {
        base: TRASHED.with(refer),
        one: (store) => store.move(NOTE, SHELF),
        other: purgePlan,
      },
      ({ trash, conflicts }) => {
        expect(trash).toEqual([]);
        expect(conflicts).toEqual([]);
      },
    );
  }

  bothWays(
    "in a second way beside one it held: whole, and reported",
    {
      base: TRASHED.with((store) => store.edit(NOTE, `Ask about [[${STEP}]]`)),
      one: (store) => store.set(NOTE, REF_FIELD, { t: "ref", v: STEP }),
      other: purgePlan,
    },
    ({ trash, conflicts }) => {
      expect(trash).toEqual(WHOLE);
      expect(conflicts).toEqual(["01KSTEP: deleted-and-modified"]);
    },
  );

  bothWays(
    "by a value that does not keep what it names: gone",
    {
      base: TRASHED,
      one: (store) => {
        store.set(NOTE, WEAK_FIELD, { t: "ref", v: PLAN });
        // Where it was is such a value: what came from a place does not keep the place.
        store.move(NOTE, TRASH, 0, NOVEMBER);
        store.set(NOTE, SYSTEM_IDS.trashFromField, { t: "ref", v: PLAN });
      },
      other: purgePlan,
    },
    ({ store, conflicts }) => {
      expect(store.has(PLAN)).toBe(false);
      expect(conflicts).toEqual([]);
    },
  );

  bothWays(
    "what comes back brings what it refers to in turn, each reported",
    {
      base: TRASHED.with((store) => {
        store.set(DETAIL, REF_FIELD, { t: "ref", v: SHELF });
        store.trash(SHELF, OCTOBER);
      }),
      one: (store) => store.edit(NOTE, `See [[${PLAN}]]`),
      other: (store) => {
        store.purge(PLAN);
        store.purge(SHELF);
      },
    },
    ({ store, conflicts }) => {
      for (const id of [PLAN, STEP, DETAIL, SHELF]) expect(store.rootInTrash(id)).toBeDefined();
      expect(conflicts).toEqual([
        "01KPLAN: deleted-and-modified",
        "01KSHELF: deleted-and-modified",
      ]);
    },
  );
});

describe("the day a root is in Trash since", () => {
  bothWays(
    "is the merge's for what one side alone made and put there, so a branch merged late brings nothing due",
    {
      base: LIVE,
      one: (store) => {
        store.add("01KNEW", "New", HOME);
        store.trash("01KNEW", OCTOBER);
      },
      other: (store) => store.edit(NOTE, "Edited"),
    },
    ({ trash, conflicts }) => {
      expect(trash).toEqual(["New (since 2026-12-27, was under 01KHOME)"]);
      expect(conflicts).toEqual([]);
    },
  );

  bothWays(
    "stays as it was for what both sides have there, whatever is written in it",
    {
      base: TRASHED,
      one: (store) => store.add("01KNEW", "New", PLAN),
      other: (store) => store.edit(STEP, "Step two"),
    },
    ({ trash }) =>
      expect(trash).toEqual([
        "Plan (since 2026-10-05, was under 01KHOME)",
        "  Step two",
        "    Detail",
        "  New",
      ]),
  );

  bothWays(
    "leaves with a root that went under another, when the other side takes that one out",
    {
      base: TRASHED.with((store) => store.trash(NOTE, NOVEMBER)),
      one: (store) => store.move(NOTE, PLAN),
      other: (store) => store.restore(PLAN),
    },
    ({ home, trash, store, conflicts }) => {
      expect(home).toEqual(["Plan", "  Step", "    Detail", "  Note"]);
      expect(trash).toEqual([]);
      expect(store.get(NOTE).props).toEqual({});
      expect(conflicts).toEqual([]);
    },
  );

  bothWays(
    "is not made earlier by a hand edit on one side",
    {
      base: TRASHED,
      one: (store) => store.set(PLAN, SYSTEM_IDS.trashAtField, { t: "str", v: "2020-01-01" }),
      other: (store) => store.edit(NOTE, "Edited"),
    },
    ({ trash }) => expect(trash).toEqual(WHOLE_SINCE_OCTOBER),
  );

  bothWays(
    "is the merge's, with the place the other side has it in, when nothing said either",
    {
      base: LIVE,
      one: (store) => {
        store.trash(PLAN, OCTOBER);
        store.set(PLAN, SYSTEM_IDS.trashAtField, { t: "str", v: "not a day" });
        store.set(PLAN, SYSTEM_IDS.trashFromField, { t: "ref", v: SHELF });
      },
      other: untouched,
    },
    ({ trash }) => expect(trash).toEqual(WHOLE),
  );

  bothWays(
    "stays unknown when no side knows it",
    {
      base: TRASHED.with((store) =>
        store.set(PLAN, SYSTEM_IDS.trashAtField, { t: "str", v: "not a day" }),
      ),
      one: untouched,
      other: (store) => store.edit(NOTE, "Edited"),
    },
    ({ trash, store }) => {
      expect(trash).toEqual(["Plan", "  Step", "    Detail"]);
      expect(trashProvenanceOf(store.get(PLAN))).toBeUndefined();
    },
  );

  bothWays(
    "and the place it left are what a side without Trash merges with",
    {
      base: new Clone(LIVE.nodes.filter((node) => node.id !== TRASH)),
      one: (store) => {
        store.add(TRASH, "Trash", null);
        store.trash(PLAN, OCTOBER);
      },
      other: (store) => store.edit(NOTE, "Edited"),
    },
    ({ trash, conflicts, store }) => {
      expect(trash).toEqual(WHOLE);
      expect(store.get(NOTE).text).toBe("Edited");
      expect(conflicts).toEqual([]);
    },
  );
});
