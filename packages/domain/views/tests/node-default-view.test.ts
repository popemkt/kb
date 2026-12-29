/**
 * The view a seeded node opens in while it names none of its own (DESIGN.md →
 * View nodes): a view's key says which nodes it is that of (`defaultFor`), and
 * nothing stores it. Trash opens in the collections family's table this way,
 * and in the outline's list while that family is off. No view a node names
 * can keep it from opening.
 */
import { describe, expect, test } from "bun:test";
import { Result } from "effect";
import {
  hostViewIds,
  present,
  SYSTEM_IDS,
  viewIdOfOption,
  viewOptionOf,
  type NodeId,
  type NodeProps,
} from "@kb/model";
import { foldSeed, systemSeedNodes, type SeedSource } from "@kb/seed";
import { BUNDLED_DECLARATIONS, bundledSeed } from "@kb/bundled";
import { decodeFrameConfig, OutlineSnippetView, resolveNodeView, viewCatalogOf } from "@kb/views";

const AT = "2026-12-28T00:00:00.000Z";
const { trash, viewsField, viewField } = SYSTEM_IDS;

/** The bundled catalog with the family `off` switched off. */
const catalogWithout = (off: string) =>
  viewCatalogOf(
    BUNDLED_DECLARATIONS.filter(({ name }) => name !== off).flatMap(({ views }) => views ?? []),
  );
const catalog = catalogWithout("none");
const table = present(catalog.keyOf("outline.table"), "the collections family provides a table");
const ref = (v: string) => [{ t: "ref" as const, v }];

/** The bundled seed as a graph, with `extra` nodes over it. */
function graphOf(extra: Record<NodeId, NodeProps> = {}) {
  const graph = new Map<NodeId, { props: NodeProps; text?: string }>(
    bundledSeed(AT).map((node) => [node.id, node]),
  );
  for (const [id, props] of Object.entries(extra)) graph.set(id, { props, text: id });
  return graph;
}

function open(graph: ReturnType<typeof graphOf>, node: NodeId, on = catalog) {
  const warnings: string[] = [];
  const target = Result.getOrThrow(
    resolveNodeView(
      { node },
      on,
      (id) => graph.get(id),
      (warning) => warnings.push(warning),
    ),
  );
  return { target, warnings };
}

const source = (name: string, defaultFor: Record<NodeId, NodeProps>): SeedSource => ({
  name,
  label: name,
  views: [{ key: { id: `${name}.page`, label: name, defaultFor } }],
});

describe("the view a seeded node opens in", () => {
  test("Trash's is a table of where each node was, since when and who refers to it", () => {
    expect(decodeFrameConfig(table.defaultFor[trash], () => {}).display).toEqual([
      SYSTEM_IDS.trashFromField,
      SYSTEM_IDS.trashAtField,
      SYSTEM_IDS.nodeReferrersField,
    ]);
  });

  test("no node of the seed stores it, so no store holds a view that can be removed", () => {
    const seed = bundledSeed(AT);
    expect(seed.find(({ id }) => id === trash)?.props).toEqual({});
    expect(seed.flatMap((node) => hostViewIds(node))).toEqual([]);
  });

  test("a view a person names on the node comes first", () => {
    const graph = graphOf({
      [trash]: { [viewsField]: ref("v.mine") },
      "v.mine": { [viewField]: ref(OutlineSnippetView.option) },
    });
    const { target } = open(graph, trash);
    expect([target.key, "viewNode" in target && target.viewNode]).toEqual([
      OutlineSnippetView,
      "v.mine",
    ]);
  });

  const core: SeedSource = { name: "core", label: "Core", seed: systemSeedNodes };
  test.each([
    [
      "a node two views are the default of",
      [source("a", { [trash]: {} }), source("b", { [trash]: {} })],
      /the default view of sys\.trash is provided twice \(a, b\)/,
    ],
    ["a node nobody seeds", [source("a", { "n.mine": {} })], /which the seed does not hold/],
  ])("%s does not fold", (_what, sources, refusal) => {
    expect(() => foldSeed([core, ...sources], AT)).toThrow(refusal);
  });
});

/** A node that names one view of its own, for each view kb seeds an option of, and one that is gone. */
const shownIn = graphOf(
  Object.fromEntries([
    ...bundledSeed(AT)
      .filter(({ id }) => viewIdOfOption(id) !== null)
      .flatMap(({ id }) => [
        [`v.${id}`, { [viewField]: ref(id) }],
        [`n.${id}`, { [viewsField]: ref(`v.${id}`) }],
      ]),
    ["n.gone", { [viewsField]: ref("v.gone") }],
  ]),
);

test.each(["none", ...BUNDLED_DECLARATIONS.map(({ name }) => name)])(
  "with the family %s off, every node opens in a view this host holds",
  (off) => {
    const on = catalogWithout(off);
    const closed = [...shownIn.keys()].filter((id) => open(shownIn, id, on).target.key === null);
    expect(closed).toEqual([]);
  },
);

test("only a view that is broken is reported as it is passed over, not one whose family is off", () => {
  const option = present(viewOptionOf(shownIn.get("v.sys.view.outline.table")), "its view");
  expect(open(shownIn, `n.${option}`, catalogWithout("collections")).warnings).toEqual([]);
  expect(open(shownIn, "n.gone").warnings).toEqual(["v.gone is no view node"]);
});
