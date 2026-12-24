import type { PointDefinition } from "@kb/contracts";

/** Shared metadata consumed by the family's page point owner. */
export const GALLERY_POINT_DEFINITIONS = {
  model: {
    declared: true,
    name: "gallery.model",
    spec: {
      about: {
        title: "The composer's model",
        noun: "models",
        summary: "Give the gallery's composer a model that can rewrite a prompt.",
      },
      cardinality: "keyed",
      combine: "lookup by contribution id",
      kernel: "page",
      tier: "T3",
    },
  },
  moodboard: {
    declared: true,
    name: "gallery.moodboard",
    spec: {
      about: {
        title: "The look's moodboard",
        noun: "moodboards",
        summary: "Give a gallery look a board to pin its pictures on.",
      },
      cardinality: "keyed",
      combine: "lookup by contribution id",
      kernel: "page",
      tier: "T3",
    },
  },
} as const satisfies Readonly<Record<string, PointDefinition>>;
