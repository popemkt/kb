import { describe, expect, test } from "bun:test";
import { isEmptyRow, SYSTEM_IDS, type PropValue } from "@kb/model";

const row = (
  over: {
    readonly text?: string;
    readonly children?: string[];
    readonly props?: Record<string, PropValue[]>;
  } = {},
) => ({ text: "", children: [], props: {}, ...over });

describe("an empty row", () => {
  test("has no text but spaces, no child and no value but its tags", () => {
    expect(isEmptyRow(row())).toBe(true);
    expect(isEmptyRow(row({ text: " \n" }))).toBe(true);
    expect(isEmptyRow(row({ props: { "f.owner": [] } }))).toBe(true);
    const tagged = { [SYSTEM_IDS.typeField]: [{ t: "ref", v: "tag.task" }] satisfies PropValue[] };
    expect(isEmptyRow(row({ props: tagged }))).toBe(true);

    expect(isEmptyRow(row({ text: "a" }))).toBe(false);
    expect(isEmptyRow(row({ children: ["n.a"] }))).toBe(false);
    expect(isEmptyRow(row({ props: { "f.owner": [{ t: "str", v: "" }] } }))).toBe(false);
  });

  test("is not filled by a value it was made with, and is by any other", () => {
    const doing: PropValue = { t: "ref", v: "o.doing" };
    const made = { props: [{ field: "f.status", value: doing }] };
    expect(isEmptyRow(row({ props: { "f.status": [doing] } }), made)).toBe(true);
    // Taken away again, it holds nothing.
    expect(isEmptyRow(row(), made)).toBe(true);

    const done: PropValue = { t: "ref", v: "o.done" };
    expect(isEmptyRow(row({ props: { "f.status": [done] } }), made)).toBe(false);
    expect(isEmptyRow(row({ props: { "f.status": [doing, done] } }), made)).toBe(false);
    expect(isEmptyRow(row({ props: { "f.next": [doing] } }), made)).toBe(false);
    expect(isEmptyRow(row({ text: "a", props: { "f.status": [doing] } }), made)).toBe(false);
  });

  test("is not filled by the text it was made with, and is by any other", () => {
    expect(isEmptyRow(row({ text: ">due soon" }), { text: ">due soon" })).toBe(true);
    // Its text taken away again, it holds nothing.
    expect(isEmptyRow(row(), { text: ">due soon" })).toBe(true);
    expect(isEmptyRow(row({ text: ">due sooner" }), { text: ">due soon" })).toBe(false);
    expect(isEmptyRow(row({ text: "a", children: ["n.a"] }), { text: "a" })).toBe(false);
    // A tag put on those words since is about them.
    const value: PropValue = { t: "ref", v: "tag.task" };
    const tagged = row({ text: "a", props: { [SYSTEM_IDS.typeField]: [value] } });
    expect(isEmptyRow(tagged, { text: "a" })).toBe(false);
    const props = [{ field: SYSTEM_IDS.typeField, value }];
    expect(isEmptyRow(tagged, { text: "a", props })).toBe(true);
  });
});
