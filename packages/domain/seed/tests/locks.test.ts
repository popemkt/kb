import { describe, expect, test } from "bun:test";
import {
  SYSTEM_IDS,
  extensionNodeId,
  fieldShowOf,
  lockNodeId,
  lockOf,
  locksOn,
  seededField,
  seededTag,
  valueLocksOf,
} from "@kb/model";
import { ensureSystemSeed, foldSeed, systemSeedNodes, type SeedSource } from "../src/index.ts";

const AT = "2026-12-15T00:00:00.000Z";
const CORE: SeedSource = { name: "core", label: "Core", seed: systemSeedNodes };

describe("lock seed and declaration fold", () => {
  test("core seeds the lock tag, option set and tucked lock fields", () => {
    const fold = foldSeed([CORE], AT);
    const byId = new Map(fold.nodes.map((node) => [node.id, node] as const));

    expect(byId.get(SYSTEM_IDS.lockTag)).toBeDefined();
    expect(byId.get(SYSTEM_IDS.lockKeepsField)?.children).toEqual([
      SYSTEM_IDS.lockKeepsNode,
      SYSTEM_IDS.lockKeepsChildren,
      SYSTEM_IDS.lockKeepsFields,
      SYSTEM_IDS.lockKeepsValues,
    ]);
    for (const fieldId of [
      SYSTEM_IDS.lockHolderField,
      SYSTEM_IDS.lockKeepsField,
      SYSTEM_IDS.lockFieldsField,
      SYSTEM_IDS.lockEditField,
      SYSTEM_IDS.locksField,
      SYSTEM_IDS.locksTaggedField,
      SYSTEM_IDS.locksValuesField,
    ]) {
      expect(fieldShowOf(byId.get(fieldId)?.props), fieldId).toBe("tucked");
    }
  });

  test("folds a declaration's locks under its extension node and attaches them to its own tags and fields", () => {
    const EXPENSE = "sys.tag.kitty.expense";
    const AMOUNT = "sys.f.kitty.amount";
    const EXT_ID = "sys.f.kitty.externalId";
    const kitty: SeedSource = {
      name: "kitty",
      label: "Kitty",
      seed: (at) => [
        seededField(AMOUNT, "amount", "number", at, { one: true }),
        seededField(EXT_ID, "external id", "text", at, { one: true }),
        seededTag(EXPENSE, "expense", [AMOUNT], at),
      ],
      locks: {
        expense: {
          keeps: ["node", "fields", "values"],
          fields: [AMOUNT],
          tags: [EXPENSE],
          edit: "edit",
        },
        external: {
          keeps: ["values"],
          values: [EXT_ID],
        },
      },
    };
    const fold = foldSeed([CORE, kitty], AT);
    const byId = new Map(fold.nodes.map((node) => [node.id, node] as const));
    const nodeOf = (id: string) => byId.get(id);

    const expLockId = lockNodeId("kitty", "expense");
    const extLockId = lockNodeId("kitty", "external");
    expect(byId.get(extensionNodeId("kitty"))?.children).toContain(expLockId);
    expect(byId.get(extensionNodeId("kitty"))?.children).toContain(extLockId);
    expect(fold.owners.get(expLockId)).toBe("kitty");
    expect(lockOf(expLockId, nodeOf)).toEqual({
      id: expLockId,
      holder: extensionNodeId("kitty"),
      keeps: ["node", "fields", "values"],
      fields: [AMOUNT],
      edit: "ext.kitty.edit",
    });

    const sampleExpense = {
      id: "n.1",
      text: "Coffee",
      props: { [SYSTEM_IDS.typeField]: [{ t: "ref" as const, v: EXPENSE }] },
      children: [],
      createdAt: AT,
      updatedAt: AT,
    };
    expect(locksOn(sampleExpense, nodeOf).map((lock) => lock.id)).toEqual([expLockId]);
    expect(valueLocksOf(EXT_ID, nodeOf).map((lock) => lock.id)).toEqual([extLockId]);
  });

  test("refuses locking another family's tag or field, values without keeps.values, or non-local edit", () => {
    const foreignTag: SeedSource = {
      name: "rogue",
      label: "Rogue",
      locks: { steal: { keeps: ["node"], tags: [SYSTEM_IDS.ontologyTag] } },
    };
    expect(() => foldSeed([CORE, foreignTag], AT)).toThrow(/does not seed/);

    const foreignField: SeedSource = {
      name: "rogue",
      label: "Rogue",
      locks: { steal: { keeps: ["values"], values: [SYSTEM_IDS.descriptionField] } },
    };
    expect(() => foldSeed([CORE, foreignField], AT)).toThrow(/does not seed/);

    const badValues: SeedSource = {
      name: "bad",
      label: "Bad",
      seed: (at) => [seededField("sys.f.bad.x", "x", "text", at)],
      locks: { x: { keeps: ["node"], values: ["sys.f.bad.x"] } },
    };
    expect(() => foldSeed([CORE, badValues], AT)).toThrow(/keeping "values"/);

    const badEdit: SeedSource = {
      name: "bad",
      label: "Bad",
      locks: { x: { keeps: ["node"], edit: "ext.other.hack" } },
    };
    expect(() => foldSeed([CORE, badEdit], AT)).toThrow(/local action id/);

    const badScopeField: SeedSource = {
      name: "bad",
      label: "Bad",
      locks: { x: { keeps: ["values"], fields: ["sys.f.bad.typo"] } },
    };
    expect(() => foldSeed([CORE, badScopeField], AT)).toThrow(/unknown field/);
  });

  test("ensureSystemSeed propagates lock declaration upgrades while keeping person-edited labels", () => {
    const EXPENSE = "sys.tag.kitty.expense";
    const AMOUNT = "sys.f.kitty.amount";
    const CATEGORY = "sys.f.kitty.category";
    const v1: SeedSource = {
      name: "kitty",
      label: "Kitty",
      seed: (at) => [
        seededField(AMOUNT, "amount", "number", at, { one: true }),
        seededField(CATEGORY, "category", "text", at, { one: true }),
        seededTag(EXPENSE, "expense", [AMOUNT, CATEGORY], at),
      ],
      locks: {
        expense: {
          keeps: ["node"],
          tags: [EXPENSE],
          edit: "editV1",
        },
      },
    };
    const v1Fold = foldSeed([CORE, v1], AT);
    const expLockId = lockNodeId("kitty", "expense");
    const renamedStore = v1Fold.nodes.map((node) =>
      node.id === expLockId ? { ...node, text: "My custom lock label" } : node,
    );

    const v2: SeedSource = {
      ...v1,
      locks: {
        expense: {
          keeps: ["node", "fields", "values"],
          fields: [AMOUNT, CATEGORY],
          tags: [EXPENSE],
          edit: "editV2",
        },
        extra: {
          keeps: ["children"],
          tags: [EXPENSE],
        },
      },
    };
    const v2Fold = foldSeed([CORE, v2], AT);
    const upgraded = ensureSystemSeed(renamedStore, v2Fold);
    expect(upgraded.seeded).toBe(true);

    const byId = new Map(upgraded.nodes.map((node) => [node.id, node] as const));
    const nodeOf = (id: string) => byId.get(id);
    // Person's label on the lock node survives the upgrade.
    expect(byId.get(expLockId)?.text).toBe("My custom lock label");
    // Updated keeps, fields scope, and edit action propagated.
    expect(lockOf(expLockId, nodeOf)).toEqual({
      id: expLockId,
      holder: extensionNodeId("kitty"),
      keeps: ["node", "fields", "values"],
      fields: [AMOUNT, CATEGORY],
      edit: "ext.kitty.editV2",
    });
    // New lock attachment grew onto the already-seeded tag alongside the earlier one.
    expect(
      byId.get(EXPENSE)?.props[SYSTEM_IDS.locksTaggedField]?.map((v) => (v.t === "ref" ? v.v : "")),
    ).toEqual([expLockId, lockNodeId("kitty", "extra")]);

    // Second open is a no-op (opens unwritten).
    const again = ensureSystemSeed(upgraded.nodes, v2Fold);
    expect(again.seeded).toBe(false);
  });
});
