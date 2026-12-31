/**
 * The creation record: two hidden system fields on a node (`sys.f.createdBy`
 * ref + `sys.f.changedByOthers` checkbox), answering who made it and whether
 * someone else has changed it since (DESIGN.md → Data model → write
 * protection). A merge keeps the more careful answer.
 */
import { describe, expect, test } from "bun:test";
import {
  SYSTEM_IDS,
  StoreState,
  creationChangesOf,
  creationOf,
  extensionNodeId,
  isEmptyRow,
  mergeNodeSets,
  parseDay,
  present,
  type KbNode,
} from "../src/index.ts";

const AT = "2026-01-01T00:00:00.000Z";
const { createdByField: CREATED_BY, changedByOthersField: CHANGED_BY_OTHERS } = SYSTEM_IDS;
const KITTY = extensionNodeId("kitty");
const RIVAL = extensionNodeId("rival");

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
    [CREATED_BY]: [{ t: "ref", v: by }],
    ...(changed ? { [CHANGED_BY_OTHERS]: [{ t: "bool", v: true }] } : {}),
  });

const DAY = present(parseDay("2026-01-02"), "test day");
const merge = (base: readonly KbNode[], ours: readonly KbNode[], theirs: readonly KbNode[]) =>
  mergeNodeSets(base, ours, theirs, DAY, []);

describe("the creation record", () => {
  test("reads who created a node (any node id) and whether others changed it", () => {
    expect(creationOf(recorded("n.a", "A", KITTY, false))).toEqual({
      by: KITTY,
      changed: false,
    });
    expect(creationOf(recorded("n.a", "A", KITTY, true))).toEqual({
      by: KITTY,
      changed: true,
    });
    // The model shapes it as "created by <node>", without requiring an extension id.
    expect(creationOf(recorded("n.a", "A", "n.maker", false))).toEqual({
      by: "n.maker",
      changed: false,
    });
    expect(
      creationOf(
        node("n.a", "A", {
          [CREATED_BY]: [{ t: "ref", v: KITTY }],
          [CHANGED_BY_OTHERS]: [{ t: "bool", v: false }],
        }),
      ),
    ).toEqual({ by: KITTY, changed: false });
    expect(creationOf(node("n.a", "A"))).toBeNull();
  });

  test("treats malformed creator as unknown and doubtful changed flag as changed", () => {
    expect(
      creationOf(
        node("n.a", "A", {
          [CREATED_BY]: [{ t: "str", v: KITTY }],
        }),
      ),
    ).toBeNull();
    expect(
      creationOf(
        node("n.a", "A", {
          [CREATED_BY]: [
            { t: "ref", v: KITTY },
            { t: "ref", v: RIVAL },
          ],
        }),
      ),
    ).toBeNull();
    expect(
      creationOf(
        node("n.a", "A", {
          [CREATED_BY]: [{ t: "ref", v: "" }],
        }),
      ),
    ).toBeNull();
    expect(
      creationOf(
        node("n.a", "A", {
          [CREATED_BY]: [{ t: "ref", v: KITTY }],
          [CHANGED_BY_OTHERS]: [{ t: "str", v: "not-a-bool" }],
        }),
      ),
    ).toEqual({ by: KITTY, changed: true });
  });

  test("a blank row carrying only its creation record still counts as empty", () => {
    expect(isEmptyRow(recorded("n.blank", "", KITTY, false))).toBe(true);
    expect(isEmptyRow(recorded("n.blank", "   ", KITTY, true))).toBe(true);
  });

  test("creationChangesOf keeps changedByOthers only when an extension creates a node", () => {
    const empty = StoreState.of([]);
    // Extension creating a new node with changedByOthers: true keeps the mark, ignoring any forged creator.
    const copied = node("n.copy", "Copied", {
      [CREATED_BY]: [{ t: "ref", v: RIVAL }],
      [CHANGED_BY_OTHERS]: [{ t: "bool", v: true }],
    });
    expect(
      creationChangesOf({ upserts: [copied], deletes: [] }, empty, { actor: KITTY }).get("n.copy"),
    ).toEqual({ by: KITTY, changed: true });

    // Person creating a new node with changedByOthers: true gets no record.
    expect(
      creationChangesOf({ upserts: [copied], deletes: [] }, empty, { actor: null }).get("n.copy"),
    ).toBeNull();

    // Existing untouched node ignores caller-supplied changedByOthers: true (no content changed).
    const existing = recorded("n.held", "Held", KITTY, false);
    const before = StoreState.of([existing]);
    const markedOnly = recorded("n.held", "Held", KITTY, true);
    expect(
      creationChangesOf({ upserts: [markedOnly], deletes: [] }, before, { actor: KITTY }).get(
        "n.held",
      ),
    ).toEqual({ by: KITTY, changed: false });

    // markedChanged also marks a newly created node (migrations).
    const fresh = node("n.mig", "Migrated");
    expect(
      creationChangesOf({ upserts: [fresh], deletes: [] }, empty, {
        actor: KITTY,
        markedChanged: new Set(["n.mig"]),
      }).get("n.mig"),
    ).toEqual({ by: KITTY, changed: true });
  });
});

describe("merging the creation record", () => {
  test("the same creator keeps changed true when either side has it", () => {
    const base = [recorded("n.a", "A", KITTY, false)];
    const ours = [recorded("n.a", "A", KITTY, true)];
    const theirs = [recorded("n.a", "A", KITTY, false)];
    const result = merge(base, ours, theirs);
    expect(result.conflicts).toEqual([]);
    expect(creationOf(result.nodes[0])).toEqual({ by: KITTY, changed: true });

    const both = merge(
      base,
      [recorded("n.a", "A", KITTY, false)],
      [recorded("n.a", "A", KITTY, true)],
    );
    expect(both.conflicts).toEqual([]);
    expect(creationOf(both.nodes[0])).toEqual({ by: KITTY, changed: true });
  });

  test("a record on one side only is kept, marked changed, even when base had it", () => {
    const bare = [node("n.a", "A")];
    const byKitty = [recorded("n.a", "A", KITTY, false)];
    for (const result of [merge(bare, byKitty, bare), merge(bare, bare, byKitty)]) {
      expect(result.conflicts).toEqual([]);
      expect(creationOf(result.nodes[0])).toEqual({ by: KITTY, changed: true });
    }
    // Missing case: a person deletes the node on one side and re-makes the
    // same id without a record while the other side left it untouched.
    const remade = [{ ...node("n.a", "Person's text"), updatedAt: "2026-01-02T00:00:00.000Z" }];
    for (const result of [merge(byKitty, byKitty, remade), merge(byKitty, remade, byKitty)]) {
      expect(result.conflicts).toEqual([]);
      expect(result.nodes[0]?.text).toBe("Person's text");
      expect(creationOf(result.nodes[0])).toEqual({ by: KITTY, changed: true });
    }
  });

  test("disagreeing creators leave the origin unknown rather than pick one", () => {
    const base = [node("n.a", "A")];
    const ours = [recorded("n.a", "A", KITTY, false)];
    const theirs = [recorded("n.a", "A", RIVAL, false)];
    const result = merge(base, ours, theirs);
    expect(result.conflicts).toEqual([]);
    expect(result.nodes[0]?.props[CREATED_BY]).toBeUndefined();
    expect(result.nodes[0]?.props[CHANGED_BY_OTHERS]).toBeUndefined();
    expect(creationOf(result.nodes[0])).toBeNull();
  });

  test("two sides that differ only in the record do not conflict", () => {
    const base = [recorded("n.a", "A", KITTY, false)];
    const ours = [recorded("n.a", "A", KITTY, true)];
    const theirs = [recorded("n.a", "A", KITTY, false)];
    expect(merge(base, ours, theirs).conflicts).toEqual([]);
    expect(merge(base, ours, [recorded("n.a", "A", KITTY, true)]).conflicts).toEqual([]);
  });
});
