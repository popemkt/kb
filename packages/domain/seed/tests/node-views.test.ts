/**
 * The view a seeded node opens in (DESIGN.md → View nodes), as data: a
 * declaration names one of the view nodes it seeds for a node any family
 * seeds (`nodeViews`), and the fold writes it as the node's `sys.f.views`,
 * the field a person names the views of a node of their own in. Trash opens
 * in a table this way (DESIGN.md → Removal).
 */
import { describe, expect, test } from "bun:test";
import { bundledSeed } from "@kb/bundled";
import {
  isSysPrefixed,
  present,
  refValuesOf,
  SYSTEM_IDS,
  trashedIn,
  viewIdOfOption,
  viewOptionId,
  viewOptionOf,
  type KbNode,
  type NodeId,
} from "@kb/model";
import { foldSeed, systemSeedNodes, type SeedSource } from "../src/index.ts";

const AT = "2026-12-28T00:00:00.000Z";
const CORE: SeedSource = { name: "core", label: "Core", seed: systemSeedNodes };
const { trash, viewsField, viewField } = SYSTEM_IDS;

const node = (id: NodeId, props: KbNode["props"] = {}): KbNode => ({
  id,
  text: id,
  props,
  children: [],
  createdAt: AT,
  updatedAt: AT,
});

/** A source that seeds `<name>.table`, a view node, and `<name>.note`, which is none. */
const source = (name: string, nodeViews: NonNullable<SeedSource["nodeViews"]>): SeedSource => ({
  name,
  label: name,
  nodeViews,
  seed: () => [
    node(`${name}.table`, { [viewField]: [{ t: "ref", v: viewOptionId("tables.table") }] }),
    node(`${name}.note`),
  ],
});
const viewsOf = (nodes: readonly KbNode[], id: NodeId) =>
  refValuesOf(
    nodes.find((each) => each.id === id),
    viewsField,
  );

describe("the view a seeded node opens in", () => {
  test("the fold writes the view node its family names, on a node another family seeds", () => {
    const { nodes } = foldSeed([CORE, source("tables", { [trash]: "tables.table" })], AT);
    expect(viewsOf(nodes, trash)).toEqual(["tables.table"]);
  });

  const refused: [string, SeedSource[], RegExp][] = [
    [
      "a node two families claim",
      [source("a", { [trash]: "a.table" }), source("b", { [trash]: "b.table" })],
      /the view of sys\.trash is provided twice \(a, b\)/,
    ],
    [
      "another family's view node",
      [source("a", { [trash]: "b.table" }), source("b", {})],
      /seeds no such view node/,
    ],
    ["a node that is no view", [source("a", { [trash]: "a.note" })], /seeds no such view node/],
    ["a node nobody seeds", [source("a", { "n.mine": "a.table" })], /which the seed does not hold/],
  ];
  test.each(refused)("%s does not fold", (_what, sources, refusal) => {
    expect(() => foldSeed([CORE, ...sources], AT)).toThrow(refusal);
  });

  test("Trash opens in a table that says where each was, since when and who refers to it, and is not in Trash", () => {
    const seed = bundledSeed(AT);
    const nodes = new Map(seed.map((each) => [each.id, each]));
    const [id = "none", ...others] = viewsOf(seed, trash);
    const view = present(nodes.get(id), "the view of Trash");
    expect(others).toEqual([]);
    expect(viewIdOfOption(present(viewOptionOf(view), "its view type"))).toBe("outline.table");
    expect(refValuesOf(view, SYSTEM_IDS.viewDisplayField)).toEqual([
      SYSTEM_IDS.trashFromField,
      SYSTEM_IDS.trashAtField,
      SYSTEM_IDS.nodeReferrersField,
    ]);
    // A person sorts it and sizes its columns as any view of theirs.
    expect(isSysPrefixed(id)).toBe(false);
    expect(trashedIn(nodes).has(id)).toBe(false);
    // Its family's own to find: no list a person reads shows it.
    expect(seed.filter(({ children }) => children.includes(id)).map((each) => each.id)).toEqual([
      "sys.extension.collections",
    ]);
  });
});
