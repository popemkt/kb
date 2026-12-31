import { SYSTEM_IDS, fieldShowOf, seededField } from "@kb/model";
import { lockRecords, BUNDLED_DECLARATIONS } from "@kb/bundled";
import { describe, expect, test } from "bun:test";
import { ensureSystemSeed, foldSeed, type SeedSource } from "../src/index.ts";

const AT = "2026-12-15T00:00:00.000Z";
const LEGACY_IDS = [
  lockRecords.ids.lockTag,
  lockRecords.ids.lockHolderField,
  lockRecords.ids.lockKeepsField,
  lockRecords.ids.lockKeepsNode,
  lockRecords.ids.lockKeepsChildren,
  lockRecords.ids.lockKeepsFields,
  lockRecords.ids.lockKeepsValues,
  lockRecords.ids.lockFieldsField,
  lockRecords.ids.lockEditField,
  lockRecords.ids.locksField,
  lockRecords.ids.locksTaggedField,
  lockRecords.ids.locksValuesField,
];
describe("lock seed and retirement", () => {
  test("the lock family seeds the hidden lock fields and no #311 lock nodes", () => {
    const fold = foldSeed(BUNDLED_DECLARATIONS, AT);
    const byId = new Map(fold.nodes.map((node) => [node.id, node] as const));
    for (const fieldId of [lockRecords.ids.lockField, lockRecords.ids.extensionLocksField]) {
      expect(byId.get(fieldId)).toBeDefined();
      expect(fieldShowOf(byId.get(fieldId)?.props), fieldId).toBe("never");
    }
    for (const retired of LEGACY_IDS) {
      expect(byId.has(retired), retired).toBe(false);
      expect(
        fold.retired.some((row) => row.from === retired),
        retired,
      ).toBe(true);
    }
  });

  test("ensureSystemSeed seeds the new fields and retires the old lock model from an existing store", () => {
    const oldStore = [
      ...foldSeed(BUNDLED_DECLARATIONS, AT).nodes.filter(
        (node) =>
          node.id !== lockRecords.ids.lockField && node.id !== lockRecords.ids.extensionLocksField,
      ),
      {
        id: lockRecords.ids.lockTag,
        text: "lock",
        props: {},
        children: [],
        createdAt: AT,
        updatedAt: AT,
      },
      {
        id: lockRecords.ids.locksTaggedField,
        text: "locks tagged",
        props: {},
        children: [],
        createdAt: AT,
        updatedAt: AT,
      },
      {
        id: "n.old",
        text: "Old",
        props: {
          [lockRecords.ids.locksTaggedField]: [{ t: "ref" as const, v: lockRecords.ids.lockTag }],
        },
        children: [],
        createdAt: AT,
        updatedAt: AT,
      },
    ];
    const result = ensureSystemSeed(oldStore, foldSeed(BUNDLED_DECLARATIONS, AT));
    const byId = new Map(result.nodes.map((node) => [node.id, node] as const));
    expect(result.seeded).toBe(true);
    expect(byId.has(lockRecords.ids.lockTag)).toBe(false);
    expect(byId.has(lockRecords.ids.locksTaggedField)).toBe(false);
    expect(byId.get("n.old")?.props[lockRecords.ids.locksTaggedField]).toBeUndefined();
    expect(byId.has(lockRecords.ids.lockField)).toBe(true);
    expect(byId.has(lockRecords.ids.extensionLocksField)).toBe(true);
    // A second open writes nothing.
    expect(ensureSystemSeed(result.nodes, foldSeed(BUNDLED_DECLARATIONS, AT)).seeded).toBe(false);
  });

  test("a family's seeded fields and tags still fold without deriving lock nodes", () => {
    const kitty: SeedSource = {
      name: "kitty",
      label: "Kitty",
      seed: (at) => [
        seededField("sys.f.kitty.amount", "amount", "number", at, { one: true }),
        {
          id: "sys.tag.kitty.expense",
          text: "expense",
          props: {
            [SYSTEM_IDS.typeField]: [{ t: "ref" as const, v: SYSTEM_IDS.tag }],
          },
          children: [],
          createdAt: at,
          updatedAt: at,
        },
      ],
    };
    const fold = foldSeed([...BUNDLED_DECLARATIONS, kitty], AT);
    const byId = new Map(fold.nodes.map((node) => [node.id, node] as const));
    expect(byId.has("sys.f.kitty.amount")).toBe(true);
    expect(byId.has("sys.tag.kitty.expense")).toBe(true);
    expect([...byId.keys()].some((id) => id.startsWith("sys.lock."))).toBe(false);
  });
});
