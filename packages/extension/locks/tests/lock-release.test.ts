import { lockMerge } from "../src/lock-merge.ts";
import { LOCK_PEOPLE, lockReleaseOf } from "../src/lock-record.ts";
import {
  SYSTEM_IDS,
  extensionNodeId,
  StoreState,
  mergeNodeSets,
  parseDay,
  present,
  type KbNode,
} from "@kb/model";
import { holderLockCoverage, lockTxRefusal, locksOn } from "../src/lock.ts";
import { lockMessage as writeRefusalMessage } from "../src/message.ts";
import { LOCK_IDS } from "../src/ids.ts";
import { describe, expect, test } from "bun:test";

const AT = "2026-12-01T00:00:00.000Z";
const LATER = "2026-12-02T00:00:00.000Z";
const TODAY = present(parseDay("2026-12-30"), "valid date");
const KITTY = extensionNodeId("kitty");
const EXPENSE = "sys.tag.kitty.expense";
const RELEASE_FIELD = LOCK_IDS.extensionLockReleaseField;

const mkNode = (
  id: string,
  text: string,
  props: KbNode["props"] = {},
  children: string[] = [],
  updatedAt = AT,
): KbNode => ({ id, text, props, children, createdAt: AT, updatedAt });

const extDecl = (extraProps: KbNode["props"] = {}): KbNode =>
  mkNode(KITTY, "Kitty", {
    [LOCK_IDS.extensionLocksField]: [
      {
        t: "str",
        v: JSON.stringify({ tags: { [EXPENSE]: { parts: ["node"] } } }),
      },
    ],
    ...extraProps,
  });

const graphOf = (nodes: readonly KbNode[]) => {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  return (id: string) => byId.get(id);
};

describe("off keeps locks, release mark deactivates holder", () => {
  test("an extension switched off still enforces locks and refusal names both ways out", () => {
    const exp = mkNode("n.exp", "Coffee", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: EXPENSE }],
    });
    const nodes = [
      mkNode(SYSTEM_IDS.extensionsRoot, "Extensions", {}, [KITTY]),
      extDecl({ [SYSTEM_IDS.extensionEnabledField]: [{ t: "bool", v: false }] }),
      mkNode(EXPENSE, "expense", { [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }] }),
      exp,
    ];
    const nodeOf = graphOf(nodes);
    expect(locksOn(exp, nodeOf)).toHaveLength(1);
    const refusal = lockTxRefusal(
      { upserts: [{ ...exp, text: "Tampered" }], removes: [] },
      nodeOf,
      () => false,
    );
    expect(refusal).not.toBeNull();
    expect(refusal).toMatchObject({
      rule: "kept",
      id: "n.exp",
      holder: KITTY,
      holderState: "off",
    });
    const message = writeRefusalMessage(present(refusal, "refusal"));
    expect(message).toContain("off");
    expect(message).toContain("kb ext release kitty");
  });

  test("a placed lock whose extension node is gone still enforces and refusal names both ways out", () => {
    const note = mkNode("n.orphan", "Orphan", {
      [LOCK_IDS.lockField]: [{ t: "str", v: JSON.stringify({ holder: KITTY, parts: ["node"] }) }],
    });
    const nodeOf = graphOf([note]);
    const refusal = lockTxRefusal(
      { upserts: [{ ...note, text: "Tampered" }], removes: [] },
      nodeOf,
      () => false,
    );
    expect(refusal).toMatchObject({
      rule: "kept",
      id: "n.orphan",
      holder: KITTY,
      holderState: "gone",
    });
    const message = writeRefusalMessage(present(refusal, "refusal"));
    expect(message).toContain("not installed");
    expect(message).toContain("kb ext release kitty");
  });

  test("release mark makes extension locks inactive while person locks stay active", () => {
    const note = mkNode("n.both", "Both", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: EXPENSE }],
      [LOCK_IDS.lockField]: [
        { t: "str", v: JSON.stringify({ holder: KITTY, parts: ["children"] }) },
        { t: "str", v: JSON.stringify({ holder: LOCK_PEOPLE, parts: ["node"] }) },
      ],
    });
    const nodes = [
      mkNode(SYSTEM_IDS.extensionsRoot, "Extensions", {}, [KITTY]),
      extDecl({
        [RELEASE_FIELD]: [{ t: "str", v: JSON.stringify({ at: LATER, count: 1 }) }],
      }),
      mkNode(EXPENSE, "expense", { [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }] }),
      note,
    ];
    const rules = locksOn(note, graphOf(nodes));
    expect(rules.map((r) => r.holder)).toEqual([LOCK_PEOPLE]);
  });
});

test("narrowing every value to one field counts only notes losing a value lock", () => {
  const amount = "sys.f.kitty.amount";
  const extra = "sys.f.kitty.extra";
  const expense = (id: string, field: string) =>
    mkNode(id, id, {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: EXPENSE }],
      [field]: [{ t: "num", v: 5 }],
    });
  const store = StoreState.of([
    mkNode(SYSTEM_IDS.extensionsRoot, "Extensions", {}, [KITTY]),
    extDecl({
      [LOCK_IDS.extensionLocksField]: [
        {
          t: "str",
          v: JSON.stringify({
            tags: { [EXPENSE]: { parts: ["values"] } },
          }),
        },
      ],
    }),
    mkNode(EXPENSE, "Expense", { [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }] }),
    expense("n.amount", amount),
    expense("n.extra", extra),
  ]);
  const lost = holderLockCoverage(KITTY, store, {
    tags: { [EXPENSE]: { parts: ["node", "values"], fields: [amount] } },
  });
  expect(lost.counts).toEqual({ notes: 1, tags: [EXPENSE], fields: [], placed: 0 });
  expect(lost.nodes.map((n) => n.id)).toEqual(["n.extra"]);
  expect(lost.kept?.tags[EXPENSE]).toEqual({ parts: ["values"], fields: [amount] });
});

describe("three-way merge of lock release marks", () => {
  const root = mkNode(SYSTEM_IDS.extensionsRoot, "Extensions", {}, [KITTY]);
  const released = (at: string, count: number) =>
    extDecl({
      [RELEASE_FIELD]: [{ t: "str", v: JSON.stringify({ at, count }) }],
    });
  const merge = (base: KbNode, left: KbNode, right: KbNode) => {
    const { nodes, conflicts } = mergeNodeSets([root, base], [root, left], [root, right], TODAY, [
      lockMerge,
    ]);
    const node = present(
      nodes.find((n) => n.id === KITTY),
      "holder",
    );
    return { conflicts, text: node.text, release: lockReleaseOf(node) };
  };

  test("a one-sided release is independent of later text edits", () => {
    const renamed = { ...extDecl(), text: "Renamed", updatedAt: "2026-12-05T00:00:00.000Z" };
    expect(merge(extDecl(), renamed, released(LATER, 2))).toEqual({
      text: "Renamed",
      conflicts: [],
      release: { at: LATER, count: 2 },
    });
  });

  test("adoption wins over a conflicting release", () => {
    expect(merge(released(AT, 2), extDecl(), released(LATER, 3))).toMatchObject({
      conflicts: [{ id: KITTY, reason: "modified-both-lock" }],
      release: null,
    });
  });

  test("conflicting releases keep the earlier timestamp and larger count", () => {
    expect(merge(extDecl(), released(LATER, 5), released(AT, 2))).toMatchObject({
      conflicts: [{ id: KITTY, reason: "modified-both-lock" }],
      release: { at: AT, count: 5 },
    });
  });

  test("release vs newly added extension, new declaration, or wider declaration stays protected in both directions", () => {
    const budget = "sys.tag.kitty.budget";
    const plainExt = mkNode(KITTY, "Kitty");
    const widerExt = mkNode(KITTY, "Kitty", {
      [LOCK_IDS.extensionLocksField]: [
        {
          t: "str",
          v: JSON.stringify({
            tags: { [EXPENSE]: { parts: ["node"] }, [budget]: { parts: ["node"] } },
          }),
        },
      ],
    });
    const rel = released(LATER, 1);
    const cases: readonly [string, readonly KbNode[], readonly KbNode[], readonly KbNode[]][] = [
      [
        "both copies got the extension after split",
        [mkNode(SYSTEM_IDS.extensionsRoot, "Extensions")],
        [root, extDecl()],
        [root, rel],
      ],
      [
        "both copies got the lock declaration after split",
        [root, plainExt],
        [root, extDecl()],
        [root, rel],
      ],
      [
        "one copy released while the other widened the declaration",
        [root, extDecl()],
        [root, widerExt],
        [root, rel],
      ],
    ];
    for (const [label, baseNodes, protNodes, relNodes] of cases) {
      for (const [dir, ours, theirs] of [
        ["ours protects, theirs releases", protNodes, relNodes],
        ["ours releases, theirs protects", relNodes, protNodes],
      ] as const) {
        const result = mergeNodeSets(baseNodes, ours, theirs, TODAY, [lockMerge]);
        const node = present(
          result.nodes.find((n) => n.id === KITTY),
          `${label} (${dir})`,
        );
        expect(result.conflicts, `${label} (${dir})`).toEqual([
          { id: KITTY, reason: "modified-both-lock" },
        ]);
        expect(lockReleaseOf(node), `${label} (${dir})`).toBeNull();
      }
    }
  });
});

describe("holder state from catalog vs graph", () => {
  const exp = mkNode("n.exp", "Coffee", {
    [SYSTEM_IDS.typeField]: [{ t: "ref", v: EXPENSE }],
  });
  const baseNodes = [
    mkNode(SYSTEM_IDS.extensionsRoot, "Extensions", {}, [KITTY]),
    extDecl({ [SYSTEM_IDS.extensionEnabledField]: [{ t: "bool", v: false }] }),
    mkNode(EXPENSE, "expense", { [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }] }),
    exp,
  ];
  const tryEdit = (catalog?: NonNullable<Parameters<typeof lockTxRefusal>[4]>["catalog"]) =>
    lockTxRefusal(
      { upserts: [{ ...exp, text: "Tampered" }], removes: [] },
      graphOf(baseNodes),
      () => false,
      undefined,
      catalog === undefined ? undefined : { catalog },
    );

  test("catalog distinguishes not installed (even when switched off in graph), off, and not running", () => {
    const gone = tryEdit([]);
    expect(gone).toMatchObject({ holderState: "gone" });
    expect(writeRefusalMessage(present(gone, "gone"))).toContain("not installed");

    const off = tryEdit([{ name: "kitty", enabled: false, selection: { on: false } }]);
    expect(off).toMatchObject({ holderState: "off" });
    expect(writeRefusalMessage(present(off, "off"))).toContain("(currently off). Turn it on");

    const notRunning = tryEdit([{ name: "kitty", enabled: false }]);
    expect(notRunning).toMatchObject({ holderState: "not_running" });
    const msg = writeRefusalMessage(present(notRunning, "notRunning"));
    expect(msg).toContain("installed but not running, see kb ext list");
    expect(msg).not.toContain("Turn it on");
  });
});
