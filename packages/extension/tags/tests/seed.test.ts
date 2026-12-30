import { test, expect } from "bun:test";
import { type KbNode, SYSTEM_IDS, refValuesOf } from "@kb/model";
import { tagsExtension } from "../src/index.ts";
import { foldSeed, systemSeedNodes } from "@kb/seed";
const coreExtension = { name: "core", label: "Core", seed: systemSeedNodes };

const fields = (seed: readonly KbNode[], id: string) =>
  refValuesOf(
    seed.find((n) => n.id === id),
    SYSTEM_IDS.fieldsField,
  );

test("settings belong to tags and keep their places in the two core templates", () => {
  const { nodes, owners } = foldSeed([coreExtension, tagsExtension]);
  const core = foldSeed([coreExtension]).nodes;
  for (const [kind, field, after] of [
    [SYSTEM_IDS.tag, "sys.f.tag.childTag", SYSTEM_IDS.extendsField],
    [SYSTEM_IDS.field, "sys.f.fillFrom", SYSTEM_IDS.pinnedField],
  ] as const) {
    expect(owners.get(field)).toBe("tags");
    expect(core.some((n) => n.id === field)).toBe(false);
    const minimal = fields(core, kind);
    expect(minimal).not.toContain(field);
    expect(minimal).toContain(after);
    expect(fields(nodes, kind)).toEqual(minimal.toSpliced(minimal.indexOf(after) + 1, 0, field));
  }
});
