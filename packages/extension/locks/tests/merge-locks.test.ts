/**
 * Locks merge per holder, independently of content and of one another:
 * independent holders on two sides both survive without a conflict, and two
 * incompatible changes to one holder's lock protect what either protects and
 * report the conflict.
 */
import { lockMerge } from "../src/lock-merge.ts";
import {
  extensionNodeId,
  type KbNode,
  type PropValue,
  mergeNodeSets as mergeOnDay,
} from "@kb/model";
import { encodePlacedLock, placedLocksOf } from "../src/lock-record.ts";
import type { LockDeclaration } from "@kb/contracts";
import { LOCK_IDS } from "../src/ids.ts";
import { describe, expect, test } from "bun:test";

const TODAY = { year: 2026, month: 12, day: 28 };
const AT1 = "2026-01-01T00:00:00.000Z";
const AT2 = "2026-02-01T00:00:00.000Z";
const KITTY = extensionNodeId("kitty");

const node = (
  id: string,
  text: string,
  updatedAt = AT1,
  props: Record<string, PropValue[]> = {},
): KbNode => ({
  id,
  text,
  props,
  children: [],
  createdAt: AT1,
  updatedAt,
});

const lockProps = (holder: string, parts: readonly string[], fields: readonly string[] = []) => ({
  [LOCK_IDS.lockField]: [
    {
      t: "str" as const,
      v: encodePlacedLock({
        holder,
        parts: parts as never,
        fields,
      }),
    },
  ],
});

const declaration = (decl: LockDeclaration): PropValue[] => [{ t: "str", v: JSON.stringify(decl) }];

describe("mergeNodeSets merges locks per holder", () => {
  test("independent locks from two holders both survive, with no conflict", () => {
    const base = node("n.lock", "Note");
    const ours = node("n.lock", "Note", AT1, lockProps("people", ["node"]));
    const theirs = node("n.lock", "Note", AT2, lockProps(KITTY, ["values"]));

    const merged = mergeOnDay([base], [ours], [theirs], TODAY, [lockMerge]);
    const entries = placedLocksOf(merged.nodes.find((item) => item.id === "n.lock"));
    expect(entries.map((entry) => entry.holder).toSorted()).toEqual(["people", KITTY].toSorted());
    expect(entries.find((entry) => entry.holder === "people")?.parts).toEqual(["node"]);
    expect(entries.find((entry) => entry.holder === KITTY)?.parts).toEqual(["values"]);
    expect(merged.conflicts).toEqual([]);
  });

  test("a one-sided unlock survives a later content change, and competing coverage survives an unlock", () => {
    const base = node("n", "Note", AT1, lockProps("people", ["node"]));
    const unlocked = node("n", "Note");
    const changed = node("n", "Edited", AT2, base.props);
    const clean = mergeOnDay([base], [unlocked], [changed], TODAY, [lockMerge]);
    expect(clean.conflicts).toEqual([]);
    expect(clean.nodes[0]?.text).toBe("Edited");
    expect(placedLocksOf(clean.nodes[0])).toEqual([]);
    const wider = node("n", "Note", AT2, lockProps("people", ["node", "children"]));
    const conflict = mergeOnDay([base], [unlocked], [wider], TODAY, [lockMerge]);
    expect(conflict.conflicts).toEqual([{ id: "n", reason: "modified-both-lock" }]);
    expect(placedLocksOf(conflict.nodes[0])[0]?.parts).toEqual(["node", "children"]);
  });

  test("one holder changed on two sides protects the union and reports the conflict", () => {
    const base = node("n.lock", "Note", AT1, lockProps(KITTY, ["node"]));
    const ours = node("n.lock", "Note", AT1, lockProps(KITTY, ["node", "values"]));
    const theirs = node("n.lock", "Note", AT2, lockProps(KITTY, ["node", "children"]));

    const merged = mergeOnDay([base], [ours], [theirs], TODAY, [lockMerge]);
    const entries = placedLocksOf(merged.nodes.find((item) => item.id === "n.lock"));
    expect(entries).toEqual([{ holder: KITTY, parts: ["node", "children", "values"], fields: [] }]);
    expect(merged.conflicts).toHaveLength(1);
    expect(merged.conflicts[0]?.id).toBe("n.lock");
  });

  test("both sides changing the same holder's declaration protect the union and report", () => {
    const tagA = "sys.tag.kitty.a";
    const tagB = "sys.tag.kitty.b";
    const tagC = "sys.tag.kitty.c";
    const base = node(KITTY, "Kitty", AT1, {
      [LOCK_IDS.extensionLocksField]: declaration({
        tags: { [tagA]: { parts: ["node"] } },
      }),
    });
    const ours = node(KITTY, "Kitty", AT1, {
      [LOCK_IDS.extensionLocksField]: declaration({
        tags: { [tagA]: { parts: ["node"] }, [tagB]: { parts: ["node"] } },
      }),
    });
    const theirs = node(KITTY, "Kitty", AT2, {
      [LOCK_IDS.extensionLocksField]: declaration({
        tags: { [tagA]: { parts: ["node"] }, [tagC]: { parts: ["node"] } },
      }),
    });

    const merged = mergeOnDay([base], [ours], [theirs], TODAY, [lockMerge]);
    const mergedNode = merged.nodes.find((item) => item.id === KITTY);
    const text = mergedNode?.props[LOCK_IDS.extensionLocksField]?.[0];
    const parsed = text?.t === "str" ? JSON.parse(text.v) : null;
    expect(Object.keys(parsed.tags).toSorted()).toEqual([tagA, tagB, tagC].toSorted());
    expect(merged.conflicts).toHaveLength(1);
    expect(merged.conflicts[0]?.id).toBe(KITTY);
  });

  test("refuses to merge a node carrying an unreadable lock or duplicate holder entries", () => {
    const unknownLock = {
      [LOCK_IDS.lockField]: [{ t: "str" as const, v: '{"holder":"people","parts":["future"]}' }],
    };
    const base = node("n.future", "Note", AT1, unknownLock);
    const ours = node("n.future", "Note", AT1, unknownLock);
    const theirs = node("n.future", "Edited", AT2, unknownLock);
    expect(() => mergeOnDay([base], [ours], [theirs], TODAY, [lockMerge])).toThrow(
      /n\.future.*lock/,
    );

    const duplicateHolder = {
      [LOCK_IDS.lockField]: [
        {
          t: "str" as const,
          v: encodePlacedLock({ holder: "people", parts: ["node"], fields: [] }),
        },
        {
          t: "str" as const,
          v: encodePlacedLock({ holder: "people", parts: ["children"], fields: [] }),
        },
      ],
    };
    const dupBase = node("n.dup", "Dup", AT1, duplicateHolder);
    const dupTheirs = node("n.dup", "Dup edited", AT2, duplicateHolder);
    expect(() => mergeOnDay([dupBase], [dupBase], [dupTheirs], TODAY, [lockMerge])).toThrow(
      /n\.dup.*lock/,
    );
  });
});
