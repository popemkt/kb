/**
 * The creation record: one hidden system field on a node, answering who made
 * it and whether someone else has changed it since (DESIGN.md → Data model →
 * write protection). A merge keeps the more careful answer.
 */
import { describe, expect, test } from "bun:test";
import {
  canonicalJson,
  creationOf,
  mergeNodeSets,
  parseDay,
  present,
  SYSTEM_IDS,
  type KbNode,
} from "../src/index.ts";

const AT = "2026-01-01T00:00:00.000Z";

const node = (id: string, text: string, props: KbNode["props"] = {}): KbNode => ({
  id,
  text,
  props,
  children: [],
  createdAt: AT,
  updatedAt: AT,
});

const recorded = (id: string, text: string, by: string, changed: boolean): KbNode =>
  node(id, text, {
    [SYSTEM_IDS.creationField]: [{ t: "str", v: canonicalJson({ by, changed }) }],
  });

const creationFieldOf = (found: KbNode | undefined) => found?.props[SYSTEM_IDS.creationField];

const DAY = present(parseDay("2026-01-02"), "test day");
const merge = (base: readonly KbNode[], ours: readonly KbNode[], theirs: readonly KbNode[]) =>
  mergeNodeSets(base, ours, theirs, DAY);

describe("the creation record", () => {
  test("reads who created a node and whether others changed it", () => {
    expect(creationOf(recorded("n.a", "A", "kitty", false))).toEqual({
      by: "kitty",
      changed: false,
    });
    expect(creationOf(recorded("n.a", "A", "kitty", true))).toEqual({
      by: "kitty",
      changed: true,
    });
    expect(creationOf(node("n.a", "A"))).toBeNull();
  });

  test("refuses a malformed or wrongly typed record", () => {
    expect(
      creationOf(
        node("n.a", "A", {
          [SYSTEM_IDS.creationField]: [{ t: "str", v: "not json" }],
        }),
      ),
    ).toBeNull();
    expect(
      creationOf(
        node("n.a", "A", {
          [SYSTEM_IDS.creationField]: [{ t: "str", v: '{"by":5,"changed":false}' }],
        }),
      ),
    ).toBeNull();
    expect(
      creationOf(
        node("n.a", "A", {
          [SYSTEM_IDS.creationField]: [{ t: "num", v: 1 }],
        }),
      ),
    ).toBeNull();
  });
});

describe("merging the creation record", () => {
  test("the same creator keeps changed true when either side has it", () => {
    const base = [recorded("n.a", "A", "kitty", false)];
    const ours = [recorded("n.a", "A", "kitty", true)];
    const theirs = [recorded("n.a", "A", "kitty", false)];
    const result = merge(base, ours, theirs);
    expect(result.conflicts).toEqual([]);
    expect(creationOf(result.nodes[0])).toEqual({ by: "kitty", changed: true });

    const both = merge(
      base,
      [recorded("n.a", "A", "kitty", false)],
      [recorded("n.a", "A", "kitty", true)],
    );
    expect(both.conflicts).toEqual([]);
    expect(creationOf(both.nodes[0])).toEqual({ by: "kitty", changed: true });
  });

  test("a record on one side only is kept, marked changed", () => {
    const bare = [node("n.a", "A")];
    const byKitty = [recorded("n.a", "A", "kitty", false)];
    for (const result of [merge(bare, byKitty, bare), merge(bare, bare, byKitty)]) {
      expect(result.conflicts).toEqual([]);
      expect(creationOf(result.nodes[0])).toEqual({ by: "kitty", changed: true });
    }
  });

  test("disagreeing creators leave the origin unknown rather than pick one", () => {
    const base = [node("n.a", "A")];
    const ours = [recorded("n.a", "A", "kitty", false)];
    const theirs = [recorded("n.a", "A", "rival", false)];
    const result = merge(base, ours, theirs);
    expect(result.conflicts).toEqual([]);
    expect(creationFieldOf(result.nodes[0])).toBeUndefined();
    expect(creationOf(result.nodes[0])).toBeNull();
  });

  test("two sides that differ only in the record do not conflict", () => {
    const base = [recorded("n.a", "A", "kitty", false)];
    const ours = [recorded("n.a", "A", "kitty", true)];
    const theirs = [recorded("n.a", "A", "kitty", false)];
    expect(merge(base, ours, theirs).conflicts).toEqual([]);
    expect(merge(base, ours, [recorded("n.a", "A", "kitty", true)]).conflicts).toEqual([]);
  });
});
