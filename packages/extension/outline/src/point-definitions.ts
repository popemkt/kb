import type { PointDefinition } from "@kb/contracts";

/**
 * The outline declares where other plugins can draw on its rows and claim pastes and drops.
 */
export const OUTLINE_POINT_DEFINITIONS = {
  rowPart: {
    declared: true,
    name: "outline.row-part",
    spec: {
      about: {
        title: "Outline rows",
        noun: "row parts",
        summary: "Draw a part of an outline row and say where it belongs.",
        seen: { on: "/" },
      },
      cardinality: "list",
      combine: "in contribution order within each place",
      nameBy: "label",
      kernel: "page",
      tier: "T3",
    },
  },
  ingest: {
    declared: true,
    name: "outline.ingest",
    spec: {
      about: {
        title: "Paste and drop",
        noun: "paste and drop handlers",
        summary: "Claim what is pasted or dropped on a row, and say what nodes it becomes.",
        seen: { on: "/" },
      },
      cardinality: "chain",
      combine: "first match by priority claims",
      kernel: "page",
      tier: "T3",
    },
  },
} as const satisfies Readonly<Record<string, PointDefinition>>;
