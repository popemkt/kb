import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import {
  canonicalJson,
  present,
  seenError,
  seenOf,
  TEXT_CHANGED,
  type KbNode,
  type NodeWrite,
  type PropValue,
  type Seen,
  StoreState,
  SYSTEM_IDS,
} from "@kb/model";

const node = (id: string, over: Partial<KbNode> = {}): KbNode => ({
  id,
  text: "a row",
  props: {},
  children: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...over,
});
const deleted = (before: KbNode) => ({ before, after: undefined });
const written = (before: KbNode, text: string) => ({ before, after: { ...before, text } });
/** What refuses `writes` over the nodes they are made on, and `others` beside them. */
const refused = (seen: Seen, writes: readonly NodeWrite[], ...others: readonly KbNode[]) =>
  seenError(
    seen,
    {
      upserts: writes.flatMap(({ after }) => after ?? []),
      deletes: writes.flatMap(({ before, after }) =>
        after === undefined && before ? [before.id] : [],
      ),
    },
    StoreState.of([...writes.flatMap(({ before }) => before ?? []), ...others]),
  );

const value: fc.Arbitrary<PropValue> = fc.oneof(
  fc.string().map((v) => ({ t: "str" as const, v })),
  fc.integer().map((v) => ({ t: "num" as const, v })),
  fc.constantFrom("n.a", "n.b").map((v) => ({ t: "ref" as const, v })),
);
const content = fc.record({
  text: fc.string({ unit: "grapheme" }),
  props: fc.dictionary(fc.constantFrom("f.a", "f.b"), fc.array(value, { maxLength: 2 })),
});
const held = ({ text, props }: Pick<KbNode, "text" | "props">) =>
  canonicalJson([
    text,
    Object.fromEntries(Object.entries(props).filter(([, values]) => values.length > 0)),
  ]);

describe("what a write saw", () => {
  test("is judged the same exactly when the text, and for a deleted node its values, are", () => {
    fc.assert(
      fc.property(content, content, (a, b) => {
        const was = node("n", a);
        // Another place, other children and another time are no other content.
        const now = node("n", { ...b, children: ["n.kid"], order: "k", updatedAt: "later" });
        const gone = present(seenOf([deleted(was)]), "what it takes the place of");
        expect(refused(gone, [deleted(now)]) === null).toBe(held(a) === held(b));
        expect(refused(gone, [deleted({ ...now, ...a })])).toBeNull();
        const typed = present(
          seenOf([written(was, `${a.text}, and more`)]),
          "what it takes the place of",
        );
        const changed = a.text === b.text ? null : { id: "n", message: TEXT_CHANGED };
        expect(refused(typed, [written(now, `${b.text}!`)])).toEqual(changed);
      }),
    );
  });

  test("says which node stays, and why", () => {
    const seen = present(
      seenOf([deleted(node("n.a")), deleted(node("n.b"))]),
      "what it takes the place of",
    );
    const start = "a row whose words are more than a refus👩‍👧";
    const long = `${start} says of it`;
    expect(refused(seen, [deleted(node("n.a")), deleted(node("n.b", { text: long }))])).toEqual({
      id: "n.b",
      message: `“${start}…” was changed after you last saw it, so it was not deleted.`,
    });
    expect(refused(seen, [deleted(node("n.a")), deleted(node("n.c", { text: "" }))])).toEqual({
      id: "n.c",
      message: "A row was added after you last saw it, so it was not deleted.",
    });
  });

  test("a row the caller puts in Trash goes there, also from under one that goes, and no further", () => {
    const [over, row] = [node("n.over", { children: ["n.row"] }), node("n.row")];
    const trash = node(SYSTEM_IDS.trash);
    const filled = { ...trash, children: ["n.row"] };
    const seen = present(
      seenOf([deleted(over), written(row, row.text), { before: trash, after: filled }]),
      "what it takes the place of",
    );
    const theirs = { ...row, text: "theirs" };
    expect(refused(seen, [deleted(over), { before: trash, after: filled }], theirs)).toBeNull();
    // Someone switched Trash off since, so the same delete is final.
    expect(refused(seen, [deleted(over), deleted(theirs)])).toEqual({
      id: "n.row",
      message:
        "“theirs” was to go to Trash, and by now it would be gone for good, so it was not deleted.",
    });
    // One it did not name was put there by someone else since.
    const added = node("n.added");
    const both = { ...trash, children: ["n.row", "n.added"] };
    const wide = { ...over, children: ["n.row", "n.added"] };
    expect(refused(seen, [deleted(wide), { before: trash, after: both }], row, added)?.id).toBe(
      "n.added",
    );
  });

  test("a text written as it was read replaces no other one", () => {
    const seen = present(seenOf([written(node("n"), "a row")]), "what it takes the place of");
    expect(refused(seen, [written(node("n"), "a row")])).toBeNull();
    expect(refused(seen, [written(node("n", { text: "theirs" }), "a row")])).toEqual({
      id: "n",
      message: TEXT_CHANGED,
    });
  });

  test("takes away no value that its field did not hold, and any it did", () => {
    const values = fc.uniqueArray(fc.constantFrom("a", "b", "c", "d"), { maxLength: 3 });
    const holds = (vs: readonly string[]) =>
      node("n", { props: vs.length === 0 ? {} : { "f.a": vs.map((v) => ({ t: "str", v })) } });
    fc.assert(
      fc.property(values, values, values, values, (was, own, now, lands) => {
        fc.pre(String(was) !== String(own));
        const seen = present(seenOf([{ before: holds(was), after: holds(own) }]), "a change");
        const taken = now.filter((v) => !lands.includes(v));
        // Its text and its other fields are not judged: this write does not touch them.
        const before = { ...holds(now), text: "theirs" };
        const other = { "f.b": [{ t: "num" as const, v: 1 }] };
        const after = { ...before, props: { ...holds(lands).props, ...other } };
        const why = refused(seen, [{ before, after }]);
        expect(why === null).toBe(taken.every((v) => was.includes(v)));
        if (why !== null) expect(why).toMatchObject({ id: "n", field: "f.a" });
      }),
    );
  });

  test("says which field changed by its name, one it saw empty too", () => {
    const status = (v?: string) =>
      node("n", { props: v === undefined ? {} : { "f.status": [{ t: "str", v }] } });
    const seen = present(seenOf([{ before: status(), after: status("mine") }]), "a change");
    const field = node("f.status", { text: "status" });
    const taking = { before: status("theirs"), after: status("mine") };
    expect(refused(seen, [taking], field)).toEqual({
      id: "n",
      field: "f.status",
      message: "The value of “status” was changed after you last saw it, so it stays.",
    });
    // Written again as it was, it says every value it had.
    const again = present(seenOf([{ before: status("a"), after: status("a") }]), "a change");
    expect(refused(again, [{ before: status("theirs"), after: status("a") }])).not.toBeNull();
    expect(refused(again, [{ before: status("a"), after: status() }])).toBeNull();
  });

  test("asks nothing of a node that is made, only placed, or already gone", () => {
    const made = { before: undefined, after: node("n.new") };
    const moved = { before: node("n.a"), after: node("n.a", { order: "k" }) };
    const above = { before: node("n.c"), after: node("n.c", { children: ["n.a"] }) };
    expect(seenOf([made, moved, above, { before: undefined, after: undefined }])).toBeUndefined();
    const seen = present(
      seenOf([deleted(node("n.a")), deleted(node("n.b"))]),
      "what it takes the place of",
    );
    expect(refused(seen, [made, moved])).toBeNull();
  });

  test("lets go to Trash what it never saw, but not a row it said goes, or one in it", () => {
    const trash = node(SYSTEM_IDS.trash);
    const row = node("n.row", { text: "", children: ["n.kid"] });
    const kid = node("n.kid", { text: "a kid" });
    const joined = { before: trash, after: { ...trash, children: ["n.row"] } };
    const move = [joined, { before: row, after: row }];
    const other = present(seenOf([deleted(node("n.a"))]), "a delete");
    expect(refused(other, move, kid)).toBeNull();
    // It was empty, and to go: what is in it now was filed since.
    const dropped = present(seenOf([deleted(node("n.row", { text: "" }))]), "a delete");
    expect(refused(dropped, move, kid)).toEqual({
      id: "n.kid",
      message: "“a kid” was added after you last saw it, so it was not deleted.",
    });
    const worded = { ...row, text: "words", children: [] };
    expect(refused(dropped, [joined, { before: worded, after: worded }])).toEqual({
      id: "n.row",
      message: "“words” was changed after you last saw it, so it was not deleted.",
    });
  });

  test("names each row of a large subtree in few bytes", () => {
    const rows = Array.from({ length: 5_000 }, (_, i) =>
      deleted(
        node(`01MANR3W6CE90Y9A5KABV${String(i).padStart(5, "0")}`, { text: `row ${i}`.repeat(9) }),
      ),
    );
    expect(JSON.stringify(seenOf(rows)).length).toBeLessThan(5_000 * 50);
  });
});
