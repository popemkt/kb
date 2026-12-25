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
});
