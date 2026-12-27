import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WireNode } from "@kb/contracts";
import { present, SYSTEM_IDS } from "@kb/model";
import { derivedWith, type EdnRunner, UNTAGGED_COLOR } from "@kb/ui-sdk";
import { GraphIndex } from "@kb/ui-test-kit";
import {
  buildTreeForest,
  ALL_EDGE_KINDS,
  DEFAULT_EDGE_KINDS,
  DEFAULT_MAX_NODES,
  type LensPerspective,
  GRAPH_IDS,
  traceOf,
  visibleNodes,
} from "@kb/graph";
import {
  extractLensGraph,
  firstTagOf,
  idsFromQueryRows,
  listPerspectiveNodes,
  parsePerspective,
  resolveClusterKey,
  resolveColor,
  resolveSize,
  buildParentMap,
} from "./graph-lens.ts";

/** The datalog of `nodes`, read as the page reads its query answers. */
function runOver(nodes: ConstructorParameters<typeof GraphIndex>[0]): EdnRunner {
  const index = new GraphIndex(nodes, { derived: derivedWith({}) });
  return (edn) => index.runDatalog(edn);
}

const ISO = "2026-08-08T05:00:00.000Z";

function node(
  partial: Pick<WireNode, "id" | "text"> & Partial<Omit<WireNode, "id" | "text">>,
): WireNode {
  return {
    props: {},
    children: [],
    createdAt: ISO,
    updatedAt: ISO,
    ...partial,
  };
}

function baseGraph(): WireNode[] {
  return [
    node({ id: "sys.field", text: "sys.field" }),
    node({ id: "sys.tag", text: "sys.tag" }),
    node({
      id: "sys.f.type",
      text: "type",
      props: { "sys.f.type": [{ t: "ref", v: "sys.field" }] },
    }),
    // The 2D renderer's view option, in the renderer family: what a graph view names.
    node({ id: "sys.view-family.graph.renderer", text: "Graph renderer" }),
    node({
      id: "sys.view.graph.force2d",
      text: "2D",
      props: {
        [SYSTEM_IDS.viewFamilyField]: [{ t: "ref", v: "sys.view-family.graph.renderer" }],
      },
    }),
    node({
      id: "tag.todo",
      text: "todo",
      props: { "sys.f.type": [{ t: "ref", v: "sys.tag" }] },
    }),
    node({
      id: "tag.note",
      text: "note",
      props: {
        "sys.f.type": [{ t: "ref", v: "sys.tag" }],
        "sys.f.color": [{ t: "str", v: "#ff00aa" }],
      },
    }),
    node({
      id: "n.a",
      text: "Alpha mentions [[n.b|Beta]]",
      props: { "sys.f.type": [{ t: "ref", v: "tag.todo" }] },
      children: ["n.a1"],
    }),
    node({
      id: "n.a1",
      text: "Child of alpha",
      props: { "sys.f.type": [{ t: "ref", v: "tag.note" }] },
    }),
    node({
      id: "n.b",
      text: "Beta",
      props: {
        "sys.f.type": [{ t: "ref", v: "tag.todo" }],
        "field.depends": [{ t: "ref", v: "n.c" }],
      },
    }),
    node({
      id: "n.c",
      text: "Gamma orphan",
    }),
    // A field is scaffolding: the graph elides it, so a trace may start at one the graph does not draw.
    node({
      id: "field.depends",
      text: "Depends on [[n.c|Gamma]]",
      props: { "sys.f.type": [{ t: "ref", v: "sys.field" }] },
    }),
    node({
      id: GRAPH_IDS.lensAllMentions,
      text: "All connections",
      props: {
        [SYSTEM_IDS.viewField]: [{ t: "ref", v: "sys.view.graph.force2d" }],
      },
    }),
  ];
}

function perspective(patch: Partial<LensPerspective> = {}): LensPerspective {
  return {
    id: GRAPH_IDS.lensAllMentions,
    label: "All connections",
    query: "",
    renderer: "sys.view.graph.force2d",
    colorBy: "tag",
    sizeBy: "degree",
    edgeKinds: [...DEFAULT_EDGE_KINDS],
    maxNodes: DEFAULT_MAX_NODES,
    clusterBy: "none",
    focus: null,
    hops: null,
    layout: "force",
    spread: 150,
    linkDistance: 60,
    showLabels: true,
    edgeLabels: false,
    autorotate: false,
    labelDensity: "medium",
    theme: "matte",
    linkStyle: "straight",
    traceFrom: null,
    traceTo: null,
    tracePaths: null,
    ...patch,
  };
}

describe("parsePerspective / listPerspectiveNodes", () => {
  it("lists the view nodes whose view is a renderer, and applies defaults", () => {
    const nodes = baseGraph();
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const listed = listPerspectiveNodes(runOver(nodes), byId);
    expect(listed.map((n) => n.id)).toEqual([GRAPH_IDS.lensAllMentions]);
    expect(listPerspectiveNodes(() => [], byId)).toEqual([]);
    const p = parsePerspective(present(listed[0], "listed perspective"));
    expect(p.renderer).toBe("sys.view.graph.force2d");
    expect(p.edgeKinds).toEqual(DEFAULT_EDGE_KINDS);
    expect(p.colorBy).toBe("tag");
    expect(p.sizeBy).toBe("degree");
    expect(p.maxNodes).toBe(500);
    expect(p.query).toBe("");
    expect(p.clusterBy).toBe("parent");
    expect(p.layout).toBe("force");
  });
});

describe("extractLensGraph", () => {
  let nodes: WireNode[];

  beforeEach(() => {
    nodes = baseGraph();
  });

  it("draws mentions, containment and typed relations by default, and no tag as a link", () => {
    const run = runOver(nodes);
    const g = extractLensGraph(run, nodes, perspective());
    const kinds = new Set(g.edges.map((e) => e.kind));
    expect(kinds.has("mention")).toBe(true);
    expect(kinds.has("child")).toBe(true);
    expect(kinds.has("prop:field.depends")).toBe(true);
    expect(kinds.has("prop:sys.f.type")).toBe(false);
    expect(g.edges).toContainEqual({
      source: "n.a",
      target: "n.b",
      kind: "mention",
      weight: 1,
    });
    expect(g.edges).toContainEqual({
      source: "n.a",
      target: "n.a1",
      kind: "child",
      weight: 1,
    });
  });

  it("smart-elides sys, commands and fields by default, draws a tag as any node; toggle re-includes", () => {
    const run = runOver(nodes);
    const elided = extractLensGraph(run, nodes, perspective());
    const elidedIds = new Set(elided.nodes.map((n) => n.id));
    expect(elidedIds.has("sys.field")).toBe(false);
    expect(elidedIds.has("sys.f.type")).toBe(false);
    expect(elidedIds.has("field.depends")).toBe(false);
    expect(elidedIds.has("tag.todo")).toBe(true);
    expect(elidedIds.has("n.a")).toBe(true);
    expect(elidedIds.has("n.b")).toBe(true);

    const full = extractLensGraph(run, nodes, perspective(), {
      includeSystemNodes: true,
    });
    const fullIds = new Set(full.nodes.map((n) => n.id));
    expect(fullIds.has("sys.field")).toBe(true);
    expect(fullIds.has("field.depends")).toBe(true);
    expect(full.nodes.length).toBeGreaterThan(elided.nodes.length);
  });

  it("a saved trace draws the paths between its ends, and nothing else", () => {
    const run = runOver(nodes);
    const traced = extractLensGraph(
      run,
      nodes,
      perspective({
        edgeKinds: [...ALL_EDGE_KINDS],
        traceFrom: "n.a1",
        traceTo: "n.c",
      }),
    );
    // n.a1 ← n.a → n.b → n.c, ends included, and the tag n.a and n.b carry: a node like any.
    expect(traced.nodes.map((n) => n.id)).toEqual(["n.a", "n.a1", "n.b", "n.c", "tag.todo"]);
    const none = extractLensGraph(
      run,
      nodes,
      perspective({ edgeKinds: ["mention", "child"], traceFrom: "n.a", traceTo: "n.c" }),
    );
    // Under mentions and children alone nothing reaches n.c: no path, no nodes.
    expect(none.nodes).toEqual([]);
  });

  it("a hop bound walks from its focus among what the query names, though it does not name the focus", () => {
    const run = runOver(nodes);
    const near = perspective({ hops: 1, edgeKinds: ["mention", "child", "ref-prop"] });
    const ids = (patch: Partial<LensPerspective>) =>
      extractLensGraph(run, nodes, { ...near, ...patch }).nodes.map((n) => n.id);
    const query =
      '[:find ?id :where [?n :node/id ?id] [?n :f/sys.f.type ?t] [?t :node/id "tag.todo"]]';
    expect(ids({ focus: "n.c", query })).toEqual(["n.b", "n.c"]);
    expect(ids({ focus: "n.gone", query })).toEqual([]);
  });

  it("a saved trace is drawn whole, whatever the hop bound of the graph it was traced in", () => {
    const run = runOver(nodes);
    const traced = perspective({ focus: "n.c", hops: 1, traceFrom: "n.a1", traceTo: "n.b" });
    expect(extractLensGraph(run, nodes, traced).nodes.map((n) => n.id)).toEqual([
      "n.a",
      "n.a1",
      "n.b",
    ]);
  });

  it("a saved trace from a node the graph elides starts there, as the server's trace does", () => {
    const run = runOver(nodes);
    const kinds = ["mention", "child", "ref-prop"] as const;
    const traced = extractLensGraph(
      run,
      nodes,
      perspective({ edgeKinds: [...kinds], traceFrom: "field.depends", traceTo: "n.c" }),
    );
    // The server's graph.trace: the visible nodes, and the ends it is asked for.
    const server = traceOf(nodes, {
      from: "field.depends",
      to: "n.c",
      kinds,
      within: new Set(visibleNodes(nodes, { trashed: new Set() }).map((n) => n.id)),
    });
    expect(server.paths).not.toEqual([]);
    expect(new Set(traced.nodes.map((n) => n.id))).toEqual(
      new Set(server.paths.flatMap((path) => path.nodes)),
    );
    expect(traced.nodes.map((n) => n.id)).toContain("field.depends");
  });

  it("selects only ref-prop edges when configured", () => {
    const run = runOver(nodes);
    const g = extractLensGraph(run, nodes, perspective({ edgeKinds: ["ref-prop"] }));
    expect(g.edges.every((e) => e.kind.startsWith("prop:"))).toBe(true);
    expect(g.edges).toContainEqual({
      source: "n.b",
      target: "n.c",
      kind: "prop:field.depends",
      weight: 1,
    });
  });

  it("filters nodes by lens.query EDN", () => {
    const run = runOver(nodes);
    const g = extractLensGraph(
      run,
      nodes,
      perspective({
        query:
          '[:find ?id :where [?n :node/id ?id] [?n :f/sys.f.type ?t] [?t :node/id "tag.todo"]]',
        edgeKinds: ["mention"],
      }),
    );
    const ids = new Set(g.nodes.map((n) => n.id));
    expect(ids.has("n.a")).toBe(true);
    expect(ids.has("n.b")).toBe(true);
    expect(ids.has("n.a1")).toBe(false);
    expect(ids.has("n.c")).toBe(false);
  });

  it("draws nothing in Trash, and a query about Trash as it answers", () => {
    const graph = [
      ...nodes,
      node({ id: SYSTEM_IDS.trash, text: "Trash", children: ["n.gone"] }),
      node({ id: "n.gone", text: "Gone, of [[n.a]]", children: ["n.under"] }),
      node({ id: "n.under", text: "Under it" }),
    ];
    const index = new GraphIndex(graph, { derived: derivedWith({}) });
    const drawn = (query: string) =>
      extractLensGraph((edn) => index.showDatalog(edn), graph, perspective({ query })).nodes.map(
        ({ id }) => id,
      );
    expect(drawn("")).toContain("n.a");
    expect(drawn("").filter((id) => ["n.gone", "n.under"].includes(id))).toEqual([]);
    const inTrash = `[?t :node/id "${SYSTEM_IDS.trash}"] (reach ?t :node/child ?n)`;
    expect(drawn(`[:find ?id :where ${inTrash} [?n :node/id ?id]]`)).toEqual(["n.gone", "n.under"]);
  });

  it("bad EDN query yields empty set and warns (never all-nodes)", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const run = runOver(nodes);
    const g = extractLensGraph(
      run,
      nodes,
      perspective({
        query: "[:find ?id :where this-is-not-valid-edn",
        edgeKinds: ["mention"],
      }),
    );
    expect(g.nodes).toEqual([]);
    expect(g.edges).toEqual([]);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("caps to highest-degree nodes and logs dropped count", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const run = runOver(nodes);
    const g = extractLensGraph(
      run,
      nodes,
      perspective({ maxNodes: 3, edgeKinds: ["mention", "child", "ref-prop"] }),
    );
    expect(g.nodes.length).toBe(3);
    expect(g.dropped).toBeGreaterThan(0);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("resolves color-by tag and fixed", () => {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const a1 = present(
      nodes.find((n) => n.id === "n.a1"),
      "n.a1",
    );
    const tagged = resolveColor(a1, byId, "tag");
    expect(tagged).toBe("#ff00aa");
    const c = present(
      nodes.find((n) => n.id === "n.c"),
      "n.c",
    );
    const fixed = resolveColor(c, byId, "fixed:#abcdef");
    expect(fixed).toBe("#abcdef");
    const a = present(
      nodes.find((n) => n.id === "n.a"),
      "n.a",
    );
    expect(firstTagOf(a, byId)?.id).toBe("tag.todo");
  });

  it("groups a node by a deleted tag only when it has no other, and in no tag's colour", () => {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const a = present(byId.get("n.a"), "n.a");
    const typed = (...tags: string[]): WireNode => ({
      ...a,
      props: { ...a.props, [SYSTEM_IDS.typeField]: tags.map((v) => ({ t: "ref", v })) },
    });
    expect(firstTagOf(typed("tag.gone", "tag.todo"), byId)?.id).toBe("tag.todo");
    expect(firstTagOf(typed("tag.gone"), byId)).toEqual({
      id: "tag.gone",
      color: UNTAGGED_COLOR,
    });
    expect(firstTagOf(typed(), byId)).toBeNull();
  });

  it("resolveClusterKey covers none / parent / tag / prop", () => {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const parentOf = buildParentMap(nodes);
    const a = present(
      nodes.find((n) => n.id === "n.a"),
      "n.a",
    );
    const a1 = present(
      nodes.find((n) => n.id === "n.a1"),
      "n.a1",
    );
    const b = present(
      nodes.find((n) => n.id === "n.b"),
      "n.b",
    );
    expect(resolveClusterKey(a, byId, parentOf, "none")).toBe("none");
    expect(resolveClusterKey(a1, byId, parentOf, "parent")).toBe("n.a");
    expect(resolveClusterKey(a, byId, parentOf, "parent")).toBe("root");
    expect(resolveClusterKey(a, byId, parentOf, "tag:tag.todo")).toBe("tag.todo");
    expect(resolveClusterKey(a1, byId, parentOf, "tag:tag.todo")).toBe("untagged");
    expect(resolveClusterKey(b, byId, parentOf, "prop:field.depends")).toBe("n.c");
    expect(resolveClusterKey(a, byId, parentOf, "prop:field.depends")).toBe("none");
  });

  it("buildTreeForest: forest roots vs focus root, cycle-safe", () => {
    const run = runOver(nodes);
    const g = extractLensGraph(run, nodes, perspective({ edgeKinds: ["child"] }));
    const forest = buildTreeForest(g.nodes, g.edges, null);
    const rootIds = forest.map((t) => t.id).toSorted();
    expect(rootIds).toContain("n.a");
    expect(rootIds).not.toContain("n.a1");
    const focused = buildTreeForest(g.nodes, g.edges, "n.a");
    expect(focused).toHaveLength(1);
    const focusedRoot = present(focused[0], "focus root");
    expect(focusedRoot.id).toBe("n.a");
    expect(focusedRoot.children.some((c) => c.id === "n.a1")).toBe(true);

    // Cycle: a → a1 → a
    const cyclic = nodes.map((n) => (n.id === "n.a1" ? { ...n, children: ["n.a"] } : { ...n }));
    const g2 = extractLensGraph(runOver(cyclic), cyclic, perspective({ edgeKinds: ["child"] }));
    expect(() => buildTreeForest(g2.nodes, g2.edges, "n.a")).not.toThrow();
    const cyc = buildTreeForest(g2.nodes, g2.edges, "n.a");
    expect(present(cyc[0], "cycle root").id).toBe("n.a");
  });

  it("resolves size-by degree / children / fixed", () => {
    expect(resolveSize("fixed", 10, 10)).toBe(5);
    expect(resolveSize("children", 0, 0)).toBe(3);
    expect(resolveSize("children", 0, 16)).toBeGreaterThan(resolveSize("children", 0, 1));
    expect(resolveSize("degree", 16, 0)).toBeGreaterThan(resolveSize("degree", 1, 0));
  });

  it("idsFromQueryRows picks known string ids", () => {
    const known = new Set(["n.a", "n.b"]);
    const ids = idsFromQueryRows([["n.a", "Alpha"], [1, "n.b"], ["missing"]], known);
    expect([...ids].toSorted()).toEqual(["n.a", "n.b"]);
  });
});

describe("graph projection mappings", () => {
  it("maps a specific reference field once and uses numeric and label fields", () => {
    const nodes = [
      node({
        id: "a",
        text: "Original",
        props: {
          "field.depends": [{ t: "ref", v: "b" }],
          "field.other": [{ t: "ref", v: "c" }],
          "field.hours": [{ t: "num", v: 16 }],
          "field.title": [{ t: "str", v: "Mapped label" }],
        },
      }),
      node({ id: "b", text: "B" }),
      node({ id: "c", text: "C" }),
    ];
    const graph = extractLensGraph(
      runOver(nodes),
      nodes,
      perspective({
        edgeKinds: ["prop:field.depends"],
        sizeBy: "prop:field.hours",
        labelBy: "prop:field.title",
      }),
    );
    expect(graph.edges).toEqual([
      { source: "a", target: "b", kind: "prop:field.depends", weight: 1 },
    ]);
    expect(graph.nodes.find((n) => n.id === "a")).toMatchObject({
      label: "Mapped label",
      weight: 16,
    });
    const combined = extractLensGraph(
      runOver(nodes),
      nodes,
      perspective({ edgeKinds: ["ref-prop", "prop:field.depends"] }),
    );
    expect(combined.edges.filter((edge) => edge.kind === "prop:field.depends")).toHaveLength(1);
  });
});
