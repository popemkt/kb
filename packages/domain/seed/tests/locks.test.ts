import { describe, expect, test } from "bun:test";
import { SYSTEM_IDS, fieldShowOf, seededField } from "@kb/model";
import { ensureSystemSeed, foldSeed, systemSeedNodes, type SeedSource } from "../src/index.ts";

const AT = "2026-12-15T00:00:00.000Z";
const LEGACY_IDS = [
  SYSTEM_IDS.lockTag,
  SYSTEM_IDS.lockHolderField,
  SYSTEM_IDS.lockKeepsField,
  SYSTEM_IDS.lockKeepsNode,
  SYSTEM_IDS.lockKeepsChildren,
  SYSTEM_IDS.lockKeepsFields,
  SYSTEM_IDS.lockKeepsValues,
  SYSTEM_IDS.lockFieldsField,
  SYSTEM_IDS.lockEditField,
  SYSTEM_IDS.locksField,
  SYSTEM_IDS.locksTaggedField,
  SYSTEM_IDS.locksValuesField,
];
const CORE: SeedSource = {
  name: "core",
  label: "Core",
  seed: systemSeedNodes,
  retires: LEGACY_IDS.map((from) => ({ from })),
};

describe("lock seed and retirement", () => {
  test("core seeds the two hidden lock fields and no #311 lock nodes", () => {
    const fold = foldSeed([CORE], AT);
    const byId = new Map(fold.nodes.map((node) => [node.id, node] as const));
    for (const fieldId of [SYSTEM_IDS.lockField, SYSTEM_IDS.extensionLocksField]) {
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
      ...foldSeed([CORE], AT).nodes.filter(
        (node) => node.id !== SYSTEM_IDS.lockField && node.id !== SYSTEM_IDS.extensionLocksField,
      ),
      {
        id: SYSTEM_IDS.lockTag,
        text: "lock",
        props: {},
        children: [],
        createdAt: AT,
        updatedAt: AT,
      },
      {
        id: SYSTEM_IDS.locksTaggedField,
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
          [SYSTEM_IDS.locksTaggedField]: [{ t: "ref" as const, v: SYSTEM_IDS.lockTag }],
        },
        children: [],
        createdAt: AT,
        updatedAt: AT,
      },
    ];
    const result = ensureSystemSeed(oldStore, foldSeed([CORE], AT));
    const byId = new Map(result.nodes.map((node) => [node.id, node] as const));
    expect(result.seeded).toBe(true);
    expect(byId.has(SYSTEM_IDS.lockTag)).toBe(false);
    expect(byId.has(SYSTEM_IDS.locksTaggedField)).toBe(false);
    expect(byId.get("n.old")?.props[SYSTEM_IDS.locksTaggedField]).toBeUndefined();
    expect(byId.has(SYSTEM_IDS.lockField)).toBe(true);
    expect(byId.has(SYSTEM_IDS.extensionLocksField)).toBe(true);
    // A second open writes nothing.
    expect(ensureSystemSeed(result.nodes, foldSeed([CORE], AT)).seeded).toBe(false);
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
    const fold = foldSeed([CORE, kitty], AT);
    const byId = new Map(fold.nodes.map((node) => [node.id, node] as const));
    expect(byId.has("sys.f.kitty.amount")).toBe(true);
    expect(byId.has("sys.tag.kitty.expense")).toBe(true);
    expect([...byId.keys()].some((id) => id.startsWith("sys.lock."))).toBe(false);
  });
});
