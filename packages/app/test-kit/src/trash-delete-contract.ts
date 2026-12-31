/**
 * What a delete does, over every store backend (DESIGN.md → Removal): that
 * nothing is lost where Trash is on but what held nothing, that a delete is
 * final where it is off, and who may say which it is. The properties of being
 * in Trash are beside these (`trash-contract.ts`).
 */
import { expect } from "bun:test";
import { Effect, Predicate } from "effect";
import fc from "fast-check";
import { z } from "zod";
import {
  FIELD_TYPE_OPTION_IDS,
  SYSTEM_IDS,
  TRASH_FIELDS,
  extensionNodeId,
  present,
  seenOf,
  writesOf,
  type DomainError,
  type KbNode,
  type NodeId,
  type PropValue,
} from "@kb/model";
import { nodeDeleteDef } from "@kb/operations";
import { plainNode } from "./store-session.ts";
import {
  NAMES,
  NOTHING,
  PERSON,
  TODAY,
  compared,
  planted,
  ref,
  restored,
  saidOf,
  succeeded,
  type Property,
  type World,
} from "./trash-world.ts";

const { trash, typeField, refTargetField, weakField, trashEnabledField } = SYSTEM_IDS;
const str = (v: string): PropValue => ({ t: "str", v });

/** Who asks: an agent over MCP, or the person. */
const AGENT = { actor: "agent" } as const;
type Asker = typeof AGENT | typeof PERSON;

/** What an answer says became of the nodes it took away, by id. */
type Outcome = z.infer<typeof nodeDeleteDef.outputSchema>["outcome"];
const outcomesOf = (removed: unknown): ReadonlyMap<NodeId, Outcome> =>
  new Map(
    z
      .array(nodeDeleteDef.outputSchema)
      .parse(removed)
      .map(({ id, outcome }) => [id, outcome]),
  );
/** What an answer of `node.delete` says became of `id`. */
const outcomeOf = (removed: unknown, id: NodeId): Outcome =>
  present(outcomesOf([removed]).get(id), "what became of it");
/** The part of an answer that says it, of a batch or a merge. */
const removedOf = (output: unknown): unknown =>
  Predicate.isObject(output) ? output["removed"] : undefined;

type DeleteInput = Readonly<Record<string, unknown>> & { readonly id: NodeId };

/** Each way to ask for a delete; the answer is what became of the node. */
const DELETES: Readonly<
  Record<
    string,
    (world: World, input: DeleteInput, by: Asker) => Effect.Effect<Outcome, DomainError>
  >
> = {
  "an action": (world, input, by) =>
    world
      .call({ id: "node.delete", input, ...by })
      .pipe(Effect.map((receipt) => outcomeOf(succeeded(receipt), input.id))),
  "a batch": (world, input, by) =>
    world
      .call({
        id: "node.batch",
        input: { calls: [{ action: "node.delete", input }] },
        ...by,
      })
      .pipe(
        Effect.map((receipt) =>
          present(outcomesOf(removedOf(succeeded(receipt))).get(input.id), "what became of it"),
        ),
      ),
};

/** Every node but `less`, without the stamp of its last write. */
const unstamped = (nodes: ReadonlyMap<NodeId, KbNode>, ...less: readonly NodeId[]) =>
  compared(new Map([...nodes].filter(([id]) => !less.includes(id))), true).nodes;

/** What a delete puts in Trash is whole: every node as it was, at the top of Trash, and only its place written. */
const aDeleteLosesNothing = Effect.fn("trashContract.deleted")(function* (world: World) {
  let run = 0;
  for (const remove of Object.values(DELETES))
    for (const [name, by, made] of [
      ["row", AGENT, undefined],
      ["first", AGENT, { text: "first" }],
      ["top", PERSON, undefined],
      ["list", AGENT, undefined],
      // It was made with these words, and there is something under it now.
      ["row", PERSON, { text: "row" }],
      ["first", PERSON, { text: "first of all" }],
    ] as const) {
      const { id } = yield* planted(world, `deleted-${++run}`);
      const was = yield* world.stored;
      const from = world.parentOf(id(name));
      const rank = present(present(was.get(id(name)), name).order, "a stored node has a rank");
      const outcome = yield* remove(world, { id: id(name), made }, by);
      expect(outcome).toBe("trashed");
      const now = yield* world.stored;
      expect(present(now.get(trash), "Trash").children[0]).toBe(id(name));
      const gone = present(now.get(id(name)), name);
      expect(saidOf(gone)).toEqual([TODAY, from, rank]);
      // The one that moved, less its place, and the two lists it left and joined, less it.
      const placed = (nodes: ReadonlyMap<NodeId, KbNode>) =>
        [id(name), trash, ...(from === null ? [] : [from])].map((each) => {
          const { text, props, children } = present(nodes.get(each), each);
          return {
            text,
            props: Object.entries(props).filter(([field]) => !TRASH_FIELDS.includes(field)),
            children: children.filter((child) => child !== id(name)),
          };
        });
      expect(placed(now)).toEqual(placed(was));
      const others = [id(name), trash, ...(from === null ? [] : [from])];
      expect(unstamped(now, ...others)).toEqual(unstamped(was, ...others));
      // And a restore gives it back.
      yield* restored(world, id(name));
      expect(unstamped(yield* world.stored)).toEqual(unstamped(was));
    }
});

/** A row, what else is planted for it, and what a person made it with. */
interface Row {
  readonly row?: Partial<Pick<KbNode, "text" | "props">>;
  /** Under it, by text. */
  readonly under?: readonly string[];
  /** Nodes beside it, which may name it. */
  readonly beside?: (id: NodeId) => readonly KbNode[];
  readonly made?: { readonly text?: string; readonly props?: readonly unknown[] };
  /** What becomes of it when an agent deletes it, and when a person does. */
  readonly agent: "trashed" | "deleted";
  readonly person: "trashed" | "deleted";
}
/** Fields of the person's own: one for words, one for nodes. */
const [NOTE, LINK] = ["f.contract-note", "f.contract-link"];
const FIELDS: readonly KbNode[] = [
  plainNode(NOTE, "a note"),
  {
    ...plainNode(LINK, "a link"),
    props: { [SYSTEM_IDS.fieldTypeField]: [ref(FIELD_TYPE_OPTION_IDS.ref)] },
  },
];
const note = (...values: string[]): KbNode["props"] => ({ [NOTE]: values.map(str) });
const madeNote = (value: string) => ({ props: [{ field: NOTE, value: str(value) }] });

const GONE = { agent: "deleted", person: "deleted" } as const;
const KEPT = { agent: "trashed", person: "trashed" } as const;
/** `made` is a person's to say: from an agent it would be a way to delete for good. */
const TAKEN_BACK = { agent: "trashed", person: "deleted" } as const;

/** Each part of what a row can keep, one case each. */
const ROWS: Readonly<Record<string, Row>> = {
  "nothing at all": GONE,
  "blanks for a text": { row: { text: "  " }, ...GONE },
  "only a tag": { row: { props: { [typeField]: [ref("n-tag")] } }, ...GONE },
  "only the node a reference row shows": {
    row: { props: { [refTargetField]: [ref("n-tag")] } },
    ...GONE,
  },
  "a text": { row: { text: "words" }, ...KEPT },
  "a value": { row: { props: note("a value") }, ...KEPT },
  "a row under it, though that is empty": { under: [""], ...KEPT },
  "someone's mention of it": {
    beside: (id) => [plainNode(`${id}-by`, `see [[${id}]]`)],
    ...KEPT,
  },
  "a value that names it": {
    beside: (id) => [{ ...plainNode(`${id}-by`, "by"), props: { [LINK]: [ref(id)] } }],
    ...KEPT,
  },
  "a member, being a tag": {
    beside: (id) => [{ ...plainNode(`${id}-by`, "by"), props: { [typeField]: [ref(id)] } }],
    ...KEPT,
  },
  "values, being a field": {
    beside: (id) => [{ ...plainNode(`${id}-by`, "by"), props: { [id]: [str("a value")] } }],
    ...KEPT,
  },
  "the text it was made with": { row: { text: "- [ ]" }, made: { text: "- [ ]" }, ...TAKEN_BACK },
  "the value it was made with": {
    row: { props: note("a value") },
    made: madeNote("a value"),
    ...TAKEN_BACK,
  },
  "the text and the tag it was made with": {
    row: { text: "a", props: { [typeField]: [ref("n-tag")] } },
    made: { text: "a", props: [{ field: typeField, value: ref("n-tag") }] },
    ...TAKEN_BACK,
  },
  "a tag beside the text it was made with": {
    row: { text: "a", props: { [typeField]: [ref("n-tag")] } },
    made: { text: "a" },
    ...KEPT,
  },
  "another text than it was made with": { row: { text: "a, b" }, made: { text: "a" }, ...KEPT },
  "another value than it was made with": {
    row: { props: note("another") },
    made: madeNote("a value"),
    ...KEPT,
  },
  "a value beside the one it was made with": {
    row: { props: note("a value", "another") },
    made: madeNote("a value"),
    ...KEPT,
  },
  "a row under what it was made with": {
    row: { text: "a" },
    under: ["notes"],
    made: { text: "a" },
    ...KEPT,
  },
  "a mention of what it was made with": {
    row: { text: "a" },
    made: { text: "a" },
    beside: (id) => [plainNode(`${id}-by`, `see [[${id}]]`)],
    ...KEPT,
  },
};

/** What holds nothing is deleted where Trash is on, each part of holding something keeps a row, and what a row was made with is a person's to say. */
const onlyWhatHoldsNothingGoes = Effect.fn("trashContract.holds")(function* (world: World) {
  yield* world.write({
    upserts: [...FIELDS, plainNode("n-tag", "a tag")],
    deletes: [],
  });
  let run = 0;
  for (const [holds, { row, under = [], beside, made, agent, person }] of Object.entries(ROWS))
    for (const [how, remove] of Object.entries(DELETES))
      for (const [by, becomes] of [
        [AGENT, agent],
        [PERSON, person],
      ] as const) {
        const id = `n-holds-${++run}`;
        const rows = under.map((text, i) => plainNode(`${id}-${i}`, text));
        const node = { ...plainNode(id, ""), ...row, children: rows.map((each) => each.id) };
        yield* world.write({ upserts: [node, ...rows, ...(beside?.(id) ?? [])], deletes: [] });
        const said = yield* remove(world, { id, made }, by);
        const now = (yield* world.stored).get(id);
        const became = now === undefined ? "deleted" : "trashed";
        expect([holds, how, by.actor, became]).toEqual([holds, how, by.actor, becomes]);
        expect(said).toBe(becomes);
        if (now !== undefined)
          expect(now).toMatchObject({ text: node.text, children: node.children });
      }
  // A system node holds a place for kb, however empty; its owner's force puts it in Trash.
  const seat = plainNode("sys.contract.seat", "");
  yield* world.write({ upserts: [seat], deletes: [] }, { systemWrites: "system" });
  succeeded(yield* world.call({ id: "node.delete", input: { id: seat.id, force: true } }));
  expect(world.parentOf(seat.id)).toBe(trash);
});

/** Deleting what holds something and is in Trash already, or what is not there, writes nothing, whether Trash is on or off. */
const aDeleteGoesNoFurther = Effect.fn("trashContract.again")(function* (world: World) {
  const { id } = yield* planted(world, "again");
  const was = yield* world.stored;
  for (const on of [true, false]) {
    yield* world.setTrash(on);
    const { head } = world.ctx.log;
    for (const name of ["old", "nested", "deep"])
      for (const remove of Object.values(DELETES))
        expect(yield* remove(world, { id: id(name) }, PERSON)).toBe("trashed");
    expect(world.ctx.log.head).toBe(head);
  }
  expect(succeeded(yield* world.call({ id: "node.delete", input: { id: "n-none" } }))).toEqual({
    id: "n-none",
    outcome: "absent",
  });
  const core = extensionNodeId("core");
  expect(unstamped(yield* world.stored, core)).toEqual(unstamped(was, core));
  // One that holds nothing is worth nothing there either.
  for (const on of [true, false]) {
    yield* world.setTrash(on);
    yield* world.write({ upserts: [plainNode("n-empty", "")], deletes: [] });
    yield* world.write(world.movedTx("n-empty", trash));
    expect(yield* present(DELETES["an action"], "a way")(world, { id: "n-empty" }, AGENT)).toBe(
      "deleted",
    );
  }
});

/** Where Trash is off a delete is final, and what is in Trash is as it was. */
const aDeleteIsFinal = Effect.fn("trashContract.final")(function* (world: World) {
  let run = 0;
  for (const remove of Object.values(DELETES))
    for (const by of [AGENT, PERSON]) {
      const { id, roots } = yield* planted(world, `final-${++run}`);
      // One in Trash names what goes: it is not written for it.
      const other = present(world.nodeOf(id("other")), "other");
      yield* world.write({
        upserts: [{ ...other, text: `see [[${id("row")}]]` }],
        deletes: [],
      });
      const kept = [trash, ...roots, id("nested"), id("deep"), id("plain")];
      const held = (nodes: ReadonlyMap<NodeId, KbNode>) => kept.map((each) => nodes.get(each));
      const was = yield* world.stored;
      const outcome = yield* remove(world, { id: id("row") }, by);
      expect(outcome).toBe("deleted");
      const now = yield* world.stored;
      expect(NAMES.filter((name) => !now.has(id(name)))).toEqual(["row", "under", "leaf"]);
      expect(held(now)).toEqual(held(was));
      expect(present(now.get(id("list")), "list").children).toEqual([id("first"), id("last")]);
    }
});

/** A step of random work over rows named by number: a delete of a row, words that name another, or a move under it. */
type Step =
  | { readonly kind: "delete"; readonly row: number; readonly made: boolean }
  | { readonly kind: "write"; readonly row: number; readonly names: number | null }
  | { readonly kind: "move"; readonly row: number; readonly to: number };
const ROW_COUNT = 5;
const aRow = fc.nat({ max: ROW_COUNT - 1 });
const aStep: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 3,
    arbitrary: fc.record({ kind: fc.constant("delete"), row: aRow, made: fc.boolean() }),
  },
  {
    weight: 2,
    arbitrary: fc.record({ kind: fc.constant("write"), row: aRow, names: fc.option(aRow) }),
  },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("move"), row: aRow, to: aRow }) },
);

/** What each row says after `steps`, its rows named by `id`: what a delete says it was made with. */
const wordsAfter = (
  steps: readonly Step[],
  id: (row: number) => NodeId,
): ReadonlyMap<number, string> =>
  new Map(
    steps.flatMap((step): [number, string][] => {
      if (step.kind !== "write") return [];
      return [[step.row, step.names === null ? "words" : `[[${id(step.names)}]]`]];
    }),
  );

/** The call a step makes after `before`, its rows named by `id`. */
const callOf = (step: Step, before: readonly Step[], id: (row: number) => NodeId) => {
  const input = { id: id(step.row) };
  if (step.kind === "delete") {
    const text = wordsAfter(before, id).get(step.row) ?? "";
    return { action: "node.delete", input: step.made ? { ...input, made: { text } } : input };
  }
  if (step.kind === "move")
    return { action: "node.update", input: { ...input, parent: id(step.to) } };
  return { action: "node.update", input: { ...input, text: wordsAfter([step], id).get(step.row) } };
};

/** `steps` as they are taken: deletes that follow one another are taken together, and every other step alone. */
const inTurns = (steps: readonly Step[]): Step[][] => {
  const turns: Step[][] = [];
  for (const [at, step] of steps.entries()) {
    const last = turns.at(-1);
    if (last !== undefined && step.kind === "delete" && steps[at - 1]?.kind === "delete")
      last.push(step);
    else turns.push([step]);
  }
  return turns;
};

/** Rows that name each other, and one more that is under one of them. */
const RING: readonly Step[] = [
  { kind: "write", row: 0, names: 1 },
  { kind: "write", row: 1, names: 2 },
  { kind: "write", row: 2, names: 0 },
  { kind: "move", row: 3, to: 2 },
];
/** A row that is kept and one that goes for good; a ring that goes together; and one that stays, held by one row more. */
const BOTH_WAYS: readonly (readonly Step[])[] = [
  [
    { kind: "write", row: 0, names: null },
    { kind: "delete", row: 0, made: false },
    { kind: "delete", row: 1, made: false },
  ],
  [...RING, ...[0, 1, 2, 3].map((row): Step => ({ kind: "delete", row, made: true }))],
  [
    ...RING,
    { kind: "write", row: 4, names: 0 },
    ...[3, 1, 0, 2].map((row): Step => ({ kind: "delete", row, made: true })),
  ],
];

/**
 * No delete leaves a reference to a node that is gone, whatever was written
 * and deleted before it, nor takes a row that says more than it was made with.
 * A batch of calls leaves what the calls leave one by one, each judged on what
 * those before it left, but for deletes that follow one another: they are
 * judged together, so rows that only name each other go.
 */
const noDeleteLeavesAReferenceToNothing = Effect.fn("trashContract.dangling")(function* (
  world: World,
) {
  const became = { trashed: 0, deleted: 0, together: 0 };
  let run = 0;
  const alike = Effect.fn("trashContract.alike")(function* (steps: readonly Step[]) {
    run += 1;
    const named =
      (way: string) =>
      (row: number): NodeId =>
        `n-${way}-${run}-${row}`;
    const [alone, batched] = [named("alone"), named("batched")];
    const rows = Array.from({ length: ROW_COUNT }, (_, row) => row);
    yield* world.write({
      upserts: [alone, batched].flatMap((id) => rows.map((row) => plainNode(id(row), ""))),
      deletes: [],
    });
    const callsOf = (turn: readonly Step[], before: readonly Step[], id: typeof alone) => ({
      id: "node.batch",
      input: { calls: turn.map((step) => callOf(step, before, id)) },
      ...PERSON,
    });
    // Turn by turn, keeping those that landed: a write of what is gone is refused, and a batch would be whole.
    const landed: Step[] = [];
    for (const turn of inTurns(steps)) {
      const was = yield* world.stored;
      const [step] = turn;
      const names = step?.kind === "write" ? step.names : null;
      if (names !== null && !was.has(alone(names))) continue;
      // Two runs of deletes with a refused step between them would be one in the batch.
      if (step?.kind === "delete" && landed.at(-1)?.kind === "delete") continue;
      const receipt = yield* world.call(callsOf(turn, landed, alone));
      if (receipt.status === "failed") continue;
      const said = wordsAfter(landed, alone);
      landed.push(...turn);
      if (step?.kind !== "delete") continue;
      const now = yield* world.stored;
      const gone = rows.filter((row) => was.has(alone(row)) && !now.has(alone(row)));
      const takenBack = new Set(
        turn.flatMap((one) => (one.kind === "delete" && one.made ? [one.row] : [])),
      );
      expect(gone.filter((row) => said.has(row) && !takenBack.has(row))).toEqual([]);
      became.deleted += gone.length;
      became.trashed += turn.filter(({ row }) => now.has(alone(row))).length;
      if (gone.some((row) => said.get(row)?.startsWith("[[") === true)) became.together += 1;
    }
    if (landed.length > 0) {
      const calls = landed.map((step, at) => callOf(step, landed.slice(0, at), batched));
      succeeded(yield* world.call({ id: "node.batch", input: { calls }, ...PERSON }));
    }
    const now = yield* world.stored;
    // Each wrote only the names of nodes that were there, so one that names nothing now is a delete's doing.
    const dangling = [alone, batched]
      .flatMap((id) => rows.map((row) => now.get(id(row))))
      .flatMap((node) => (node === undefined ? [] : [...world.ctx.index.refersTo(node)]))
      .filter((name) => !now.has(name));
    expect(dangling).toEqual([]);
    const left = (id: (row: number) => NodeId) =>
      rows.map((row) => {
        const node = now.get(id(row));
        if (node === undefined) return null;
        const { text, props, children } = node;
        const parent = world.parentOf(node.id);
        // A copy's ids and ranks are its own.
        const { [SYSTEM_IDS.trashRankField]: _rank, ...held } = props;
        return JSON.stringify([text, held, children, parent]).replaceAll(/n-(alone|batched)-/g, "");
      });
    expect(left(batched)).toEqual(left(alone));
    return left(alone);
  });
  const [, ring, held] = yield* Effect.forEach(BOTH_WAYS, alike);
  expect(ring?.slice(0, 4)).toEqual([null, null, null, null]);
  // Nothing named the one under it, so that went first.
  expect(held?.map((row) => row !== null)).toEqual([true, true, true, false, true]);
  const running = Effect.runPromiseWith(yield* Effect.context());
  yield* Effect.promise(() =>
    fc.assert(
      fc.asyncProperty(fc.array(aStep, { minLength: 2, maxLength: 8 }), (steps) =>
        running(alike(steps)).then(() => undefined),
      ),
      { numRuns: 15 },
    ),
  );
  expect(Object.values(became).every((times) => times > 0)).toBe(true);
});

/** A row named by its text, but for what is said `over` it. */
const row = (name: string, over: Partial<KbNode> = {}): KbNode => ({
  ...plainNode(`n-${name}`, name),
  ...over,
});

/** A merge's source goes as a delete's does: what it leaves behind holds nothing, or it is kept with its own text. */
const aMergeKeepsWhatItCannotTake = Effect.fn("trashContract.merged")(function* (world: World) {
  yield* world.write({
    upserts: [
      ...FIELDS,
      row("into"),
      row("plain", { children: ["n-kid"] }),
      row("kid"),
      row("valued", { props: note("a value") }),
      row("named"),
      row("by", { text: "see [[n-named]]" }),
      row("names", { text: "[[n-gone]]" }),
      row("itself", { text: "[[n-itself]]" }),
      row("old", { children: ["n-old-kid"], props: note("a value") }),
      row("old-kid"),
    ],
    deletes: [],
  });
  yield* world.write(world.movedTx("n-old", trash));
  for (const [name, becomes] of [
    ["plain", undefined],
    ["names", undefined],
    ["valued", trash],
    ["named", trash],
    // The one that took it in names it now.
    ["itself", trash],
    // It was there already, and stays, less what the other took.
    ["old", trash],
  ] as const) {
    const id = `n-${name}`;
    const { text } = present(world.nodeOf(id), id);
    const merge = { id: "node.merge", input: { id, into: "n-into" }, ...AGENT };
    const outcome = outcomeOf(removedOf(succeeded(yield* world.call(merge))), id);
    expect([name, outcome]).toEqual([name, becomes === undefined ? "deleted" : "trashed"]);
    const now = (yield* world.stored).get(id);
    expect([name, now?.text]).toEqual([name, becomes && text]);
    if (now !== undefined) expect(world.parentOf(id)).toBe(becomes ?? null);
    expect(now?.children ?? []).toEqual([]);
    expect(present(world.nodeOf("n-into"), "into").text.endsWith(text)).toBe(true);
  }
  expect(["n-kid", "n-old-kid"].map(world.parentOf)).toEqual(["n-into", "n-into"]);
});

/**
 * A page that says what it saw deletes nothing that was changed since, and
 * puts nothing away that it meant to drop for being empty. What it puts in
 * Trash is there as it is by then: nothing of it is lost.
 */
const aStaleViewLosesNothing = Effect.fn("trashContract.stale")(function* (world: World) {
  yield* world.write({ upserts: [plainNode("n-page", "a page")], deletes: [] });
  const cases = {
    "empty, and written in since": { was: "", saw: "goes", since: "text", stays: true },
    "empty, and written under since": { was: "", saw: "goes", since: "child", stays: true },
    "words, and others since": { was: "words", saw: "moves", since: "text", stays: false },
    "words, and a row under them since": {
      was: "words",
      saw: "moves",
      since: "child",
      stays: false,
    },
    "words that were to go for good": { was: "words", saw: "goes", since: "text", stays: true },
  } as const;
  for (const [at, [title, { was, saw, since, stays }]] of Object.entries(cases).entries()) {
    const id = `n-stale-${at}`;
    const stale = plainNode(id, was);
    const page = present(world.nodeOf("n-page"), "the page");
    yield* world.write({ upserts: [stale, { ...page, children: [id] }], deletes: [] });
    const gone = saw === "goes" ? { upserts: [], deletes: [id] } : world.movedTx(id, trash);
    const seen = seenOf(writesOf(gone, world.nodeOf));
    const theirs = plainNode(`${id}-theirs`, "theirs");
    const written =
      since === "text"
        ? [{ ...stale, text: "theirs" }]
        : [{ ...stale, children: [theirs.id] }, theirs];
    yield* world.write({ upserts: written, deletes: [] });
    const receipt = yield* world.call({ id: "node.delete", input: { id }, seen, ...PERSON });
    expect([title, receipt.status]).toEqual([title, stays ? "failed" : "succeeded"]);
    if (stays) expect(receipt).toMatchObject({ code: "conflict" });
    expect([title, world.parentOf(id)]).toEqual([title, stays ? "n-page" : trash]);
    const now = yield* world.stored;
    expect([now.get(id)?.text, now.get(theirs.id)?.text]).toContain("theirs");
  }
});

/** The session planned to discard an empty row, but another writer got there first. */
const onlyWhileEmpty = Effect.fn("trashContract.onlyWhileEmpty")(function* (world: World) {
  for (const [i, remove] of Object.values(DELETES).entries()) {
    const id = `n-empty-${i}`;
    const blank = plainNode(id, "");
    yield* world.write({ upserts: [blank], deletes: [] });
    // Bypass the session so the condition must hold on the store it reloads.
    yield* world.ctx.store.commitEffect(
      { upserts: [{ ...blank, text: "PEER" }], deletes: [] },
      { at: blank.updatedAt },
    );
    const outcome = yield* remove(world, { id, when: "empty", made: {} }, PERSON);
    expect(outcome).toBe("kept");
    const inverse = yield* world.call({
      id: "node.putBack",
      input: { nodes: [blank], parent: null, when: "absent" },
      ...PERSON,
    });
    expect(succeeded(inverse)).toEqual({ ids: [] });
    expect((yield* world.stored).get(id)?.text).toBe("PEER");
    expect(world.parentOf(id)).toBeNull();
  }
});

/** A checkbox, as a write takes its value. */
const flag = (field: NodeId, v: boolean) => [{ field, value: { t: "bool", v } }];

/**
 * A script deletes what its subject holds, and it goes where any delete goes;
 * it deletes nothing else, and does not say itself that a row goes to Trash.
 */
const aScriptDeletesWhatItsSubjectHolds =
  (becomes: Outcome): Property[2] =>
  (world) =>
    Effect.gen(function* () {
      const { id } = yield* planted(world, "script");
      const grant = { reads: "subject", actions: ["node.delete", "node.update"] } as const;
      const asks = (action: string, input: DeleteInput) =>
        world.call({ id: action, input, script: { subject: id("list"), grant } });
      const was = yield* world.stored;
      for (const [action, input] of [
        ["node.delete", { id: id("held") }],
        ["node.update", { id: id("row"), parent: trash }],
      ] as const)
        expect([action, yield* asks(action, input)]).toMatchObject([
          action,
          { status: "failed", code: "forbidden" },
        ]);
      expect(unstamped(yield* world.stored)).toEqual(unstamped(was));
      // What a row was made with is not a script's to say.
      for (const name of ["row", "first"]) {
        const input = { id: id(name), made: { text: name } };
        expect(outcomeOf(succeeded(yield* asks("node.delete", input)), id(name))).toBe(becomes);
      }
      const now = yield* world.stored;
      expect(present(now.get(id("list")), "list").children).toEqual([id("last")]);
      const there = becomes === "trashed";
      expect(["row", "under", "first"].map((name) => now.has(id(name)))).toEqual([
        there,
        there,
        there,
      ]);
      expect(present(now.get(trash), "Trash").children.includes(id("row"))).toBe(there);
    });

/** What decides what is kept is a person's to change, by any write and with any force. */
const onlyAPersonChangesWhatIsKept = Effect.fn("trashContract.settings")(function* (world: World) {
  yield* world.write({ upserts: [...FIELDS], deletes: [] });
  const core = extensionNodeId("core");
  const writes: Readonly<
    Record<string, { readonly id: string; readonly input: Readonly<Record<string, unknown>> }>
  > = {
    "Trash off": {
      id: "node.update",
      input: { id: core, setProps: flag(trashEnabledField, false) },
    },
    "Trash unsaid": {
      id: "node.update",
      input: { id: core, unsetProps: [{ field: trashEnabledField }] },
    },
    "a field that keeps nothing": {
      id: "node.update",
      input: { id: NOTE, setProps: flag(weakField, true) },
    },
    "one that did, and no longer does not": {
      id: "node.update",
      input: { id: SYSTEM_IDS.trashFromField, unsetProps: [{ field: weakField }] },
    },
    "a new field that keeps nothing": {
      id: "node.add",
      input: { text: "a field", parent: null, props: flag(weakField, true) },
    },
  };
  for (const [title, { id, input }] of Object.entries(writes))
    for (const force of [false, true]) {
      const forced = { ...input, force };
      const was = yield* world.stored;
      for (const call of [
        { id, input: forced },
        { id: "node.batch", input: { calls: [{ action: id, input }], force } },
      ]) {
        const receipt = yield* world.call({ ...call, ...AGENT });
        // Unforced, a system node's own refusal may come first.
        const codes = force ? ["approval_required"] : ["approval_required", "forbidden"];
        expect(receipt.status).toBe("failed");
        if (receipt.status === "failed")
          expect(codes, `${title}: ${receipt.message}`).toContain(receipt.code);
      }
      expect(unstamped(yield* world.stored)).toEqual(unstamped(was));
    }
  // An agent's other writes are its own to make, and a person's answer is enough.
  for (const { id, input } of Object.values(writes))
    succeeded(
      yield* world.call({
        id,
        input: { ...input, force: true },
        ...AGENT,
        approved: true,
      }),
    );
  expect(saidOf(world.nodeOf(core))).toEqual(NOTHING);
});

/** The properties of a delete, each with the setting of the store it is asked of. */
export const DELETE_PROPERTIES: readonly Property[] = [
  ["a delete loses nothing of what it puts in Trash", "on", aDeleteLosesNothing],
  ["only what holds nothing is deleted for good", "on", onlyWhatHoldsNothingGoes],
  ["a delete of what is in Trash goes no further", "on", aDeleteGoesNoFurther],
  ["a delete is final, and leaves Trash as it was", "off", aDeleteIsFinal],
  // Phase 7b of the plan turns Trash on for a store that does not say, and this line with it.
  ["a delete is final where nobody said", "unset", aDeleteIsFinal],
  [
    "no delete leaves a reference to nothing, alone or in a batch",
    "on",
    noDeleteLeavesAReferenceToNothing,
  ],
  ["a merge keeps in Trash what it cannot take", "on", aMergeKeepsWhatItCannotTake],
  ["what was changed since it was seen is not lost", "on", aStaleViewLosesNothing],
  ["automatic cleanup keeps a row written in since", "off", onlyWhileEmpty],
  ["automatic cleanup keeps a row written in since", "on", onlyWhileEmpty],
  [
    "a script deletes what its subject holds, into Trash",
    "on",
    aScriptDeletesWhatItsSubjectHolds("trashed"),
  ],
  [
    "a script deletes what its subject holds, for good",
    "off",
    aScriptDeletesWhatItsSubjectHolds("deleted"),
  ],
  ["only a person changes what is kept", "on", onlyAPersonChangesWhatIsKept],
];
