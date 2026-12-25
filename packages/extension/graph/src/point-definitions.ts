import type { PointDefinition } from "@kb/contracts";

/** Shared metadata consumed by the family's page point owner. */
export const GRAPH_POINT_DEFINITIONS = {
  themes: {
    declared: true,
    name: "graph.themes",
    spec: {
      about: {
        title: "Graph themes",
        noun: "graph themes",
        summary: "Give the graph another look: its ground, its nodes and its links.",
        seen: { on: "/graph" },
      },
      cardinality: "keyed",
      combine: "lookup by contribution id",
      kernel: "page",
      tier: "T3",
      nameBy: "key.label",
    },
  },
} as const satisfies Readonly<Record<string, PointDefinition>>;
