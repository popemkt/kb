/**
 * The graph's seed: the lens fields, and the default "All connections" graph — a
 * view node whose view is the 2D renderer (DESIGN.md → Kinds, roles and
 * options → View nodes). Core's migrations name two of the graph's frozen
 * ids by their spelling; these tests hold the spellings to the graph's.
 */
import { describe, expect, test } from "bun:test";
import {
  PERSPECTIVE_RENDERER_FIELD,
  SYSTEM_IDS,
  cardinalityOf,
  fieldTypeOf,
  present,
  targetQueryOf,
  viewFamilyTargetQuery,
  viewOptionId,
  type KbNode,
} from "@kb/model";
import { ensureSystemSeed } from "@kb/seed";
import { bundledFold, bundledSeed } from "@kb/bundled";
import { GRAPH_IDS } from "@kb/graph";

/** The graph's default perspective's id before it lost its `sys.` prefix. */
const LEGACY_LENS_ALL_MENTIONS = "sys.lens.all-mentions";

function refs(node: KbNode, field: string): string[] {
  return (node.props[field] ?? []).filter((v) => v.t === "ref").map((v) => v.v);
}

/** What a store whose reference-fields option reads `text` calls it once the seed has run. */
function relabelled(text: string): string | undefined {
  const id = "sys.graph.source.references";
  const stored = bundledSeed().map((n) => (n.id === id ? { ...n, text } : n));
  return ensureSystemSeed(stored, bundledFold()).nodes.find((n) => n.id === id)?.text;
}

describe("the graph's seed", () => {
  test("seeds the lens fields, and All connections as a view node naming the 2D renderer", () => {
    const seed = bundledSeed();
    const byId = new Map(seed.map((n) => [n.id, n]));

    for (const id of [
      SYSTEM_IDS.lensQueryField,
      GRAPH_IDS.lensRendererField,
      GRAPH_IDS.lensEdgeKindsField,
      GRAPH_IDS.lensSizeByField,
      GRAPH_IDS.lensEdgeKindsField,
      GRAPH_IDS.lensMaxNodesField,
      GRAPH_IDS.lensClusterByField,
      SYSTEM_IDS.lensFocusField,
      GRAPH_IDS.lensHopsField,
      GRAPH_IDS.lensLabelByField,
      GRAPH_IDS.lensLayoutField,
      GRAPH_IDS.lensSpreadField,
      GRAPH_IDS.lensLinkDistanceField,
      GRAPH_IDS.lensShowLabelsField,
      GRAPH_IDS.lensAutorotateField,
      GRAPH_IDS.lensLabelDensityField,
      GRAPH_IDS.lensThemeField,
      GRAPH_IDS.lensLinkStyleField,
    ]) {
      const field = present(byId.get(id), `lens field ${id}`);
      expect(refs(field, SYSTEM_IDS.typeField)).toEqual([SYSTEM_IDS.field]);
    }

    // The renderer a graph view hosts is one of the renderer views.
    const renderer = present(byId.get(GRAPH_IDS.lensRendererField), "lens.renderer");
    expect(targetQueryOf(renderer)).toBe(viewFamilyTargetQuery("graph.renderer"));
    expect(renderer.children).toEqual([]);

    const graph = present(byId.get(GRAPH_IDS.lensAllMentions), "All connections");
    expect(GRAPH_IDS.lensAllMentions.startsWith("sys.")).toBe(false);
    expect(graph.text).toBe("All connections");
    expect(refs(graph, SYSTEM_IDS.typeField)).toEqual([]);
    expect(refs(graph, SYSTEM_IDS.viewField)).toEqual([viewOptionId("graph.force2d")]);
    expect(graph.props[GRAPH_IDS.lensRendererField]).toBeUndefined();
    expect(refs(graph, GRAPH_IDS.lensClusterByField)).toEqual(["sys.graph.source.parent"]);
    // It stores no kinds, so it draws the one default, typed relations with it.
    expect(graph.props[GRAPH_IDS.lensEdgeKindsField]).toBeUndefined();
  });

  test("the lens fields declare their value type and cardinality", () => {
    const byId = new Map(bundledSeed().map((n) => [n.id, n]));
    const declared = (id: string) => present(byId.get(id), id).props;
    for (const id of [GRAPH_IDS.lensRendererField, GRAPH_IDS.lensLinkDistanceField])
      expect(cardinalityOf(declared(id), () => undefined)).toBe("one");
    expect(cardinalityOf(declared(GRAPH_IDS.lensEdgeKindsField), () => undefined)).toBe("many");
    expect(fieldTypeOf(declared(GRAPH_IDS.lensMaxNodesField), () => undefined)).toBe("number");
  });

  test("no #graph-perspective tag is seeded: a graph is a view node", () => {
    const ids = new Set(bundledSeed().map((n) => n.id));
    expect(ids.has("sys.tag.graph-perspective")).toBe(false);
    expect([...ids].some((id) => id.startsWith("sys.graph.renderer."))).toBe(false);
  });

  test("ensureSystemSeed is idempotent over lens nodes", () => {
    const first = ensureSystemSeed([], bundledFold());
    expect(first.seeded).toBe(true);
    const again = ensureSystemSeed(first.nodes, bundledFold());
    expect(again.seeded).toBe(false);
    expect(again.nodes.length).toBe(first.nodes.length);
  });

  test("the seed fills a lens key a stored perspective lacks, and keeps one it carries", () => {
    // An older store: All connections predates its grouping, and its owner
    // renamed it and chose its kinds.
    const kinds = [{ t: "ref" as const, v: "sys.graph.source.containment" }];
    const seeded = present(
      bundledSeed().find((n) => n.id === GRAPH_IDS.lensAllMentions),
      "All connections",
    );
    const { [GRAPH_IDS.lensClusterByField]: grouping, ...props } = seeded.props;
    const older = {
      ...seeded,
      text: "Contents",
      props: { ...props, [GRAPH_IDS.lensEdgeKindsField]: kinds },
    };
    const stored = bundledSeed().map((n) => (n.id === seeded.id ? older : n));

    const result = ensureSystemSeed(stored, bundledFold());
    const kept = present(
      result.nodes.find((n) => n.id === GRAPH_IDS.lensAllMentions),
      "All connections",
    );
    expect(present(grouping, "the seeded grouping")).toHaveLength(1);
    expect(kept.props[GRAPH_IDS.lensClusterByField]).toEqual(grouping);
    expect(kept.props[GRAPH_IDS.lensEdgeKindsField]).toEqual(kinds);
    expect(kept.text).toBe("Contents");
  });

  test("an option the seed renamed takes its new label, unless a person renamed it", () => {
    expect(relabelled("All reference fields")).toBe("All reference fields but the tag");
    expect(relabelled("Every field")).toBe("Every field");
  });

  test("core's migrations name the graph's ids as the graph spells them", () => {
    expect(bundledFold().retired).toContainEqual({
      from: LEGACY_LENS_ALL_MENTIONS,
      to: GRAPH_IDS.lensAllMentions,
    });
    expect(PERSPECTIVE_RENDERER_FIELD).toBe(GRAPH_IDS.lensRendererField);
  });

  test("migrates legacy sys.lens.all-mentions → lens.all-mentions", () => {
    const at = "2026-08-08T00:00:00.000Z";
    const legacy: KbNode = {
      id: LEGACY_LENS_ALL_MENTIONS,
      text: "All connections (edited)",
      props: { [SYSTEM_IDS.viewField]: [{ t: "ref", v: viewOptionId("graph.tree") }] },
      children: [],
      createdAt: at,
      updatedAt: at,
    };
    const result = ensureSystemSeed([legacy], bundledFold());
    expect(result.seeded).toBe(true);
    expect(result.deletes).toEqual([LEGACY_LENS_ALL_MENTIONS]);
    const byId = new Map(result.nodes.map((n) => [n.id, n]));
    expect(byId.has(LEGACY_LENS_ALL_MENTIONS)).toBe(false);
    const kept = present(byId.get(GRAPH_IDS.lensAllMentions), "All connections");
    expect(kept.text).toBe("All connections (edited)");
    // The owner's renderer survives the seed's fill-absent pass.
    expect(refs(kept, SYSTEM_IDS.viewField)).toEqual([viewOptionId("graph.tree")]);
  });
});
