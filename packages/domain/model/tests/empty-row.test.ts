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
    const madeWith = [{ field: "f.status", value: doing }];
    expect(isEmptyRow(row({ props: { "f.status": [doing] } }), madeWith)).toBe(true);
    // Taken away again, it holds nothing.
    expect(isEmptyRow(row(), madeWith)).toBe(true);

    const done: PropValue = { t: "ref", v: "o.done" };
    expect(isEmptyRow(row({ props: { "f.status": [done] } }), madeWith)).toBe(false);
    expect(isEmptyRow(row({ props: { "f.status": [doing, done] } }), madeWith)).toBe(false);
    expect(isEmptyRow(row({ props: { "f.next": [doing] } }), madeWith)).toBe(false);
    expect(isEmptyRow(row({ text: "a", props: { "f.status": [doing] } }), madeWith)).toBe(false);
  });
});
