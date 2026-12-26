import { LEGACY_GRAPH_RETIREMENTS, VIEW_FAMILY_OPTIONS } from "@kb/model";
import { GRAPH_POINT_DEFINITIONS } from "./point-definitions.ts";
/**
 * The graph family's declaration and its shared plugin (DESIGN.md →
 * Extension families). The declaration is the one home of the family's
 * name, seed and views: the graph page, its five renderers in the order the
 * renderer switch offers them, and a node's neighbourhood; and of its own
 * themes, declared options of the kind it owns (`themes.ts`). The bundled seed
 * folds it. The page's entry loads {@link graphPlugin} as a child of
 * `@kb/graph-ui`'s; the server's is {@link graphServerPlugin}, the same views
 * with the family's actions. It is optional and on by default.
 */
import { Effect } from "effect";
import {
  ActionPoint,
  declarationPlugin,
  defineExtension,
  extensionNamespace,
  provideAction,
  viewDef,
  familyTags,
} from "@kb/contracts";
import { definePlugin, type Plugin } from "@kb/plugin";
import { graphActions } from "./actions.ts";
import { GRAPH_IDS } from "./ids.ts";
import { GRAPH_SOURCE_VALUES } from "./schema.ts";
import { graphSeedNodes } from "./seed.ts";
import {
  BULLET_THEME,
  CEL_THEME,
  CUBE_THEME,
  FRESNEL_THEME,
  GLASS_THEME,
  GRAPH_THEME_OPTIONS,
  MATTE_THEME,
} from "./themes.ts";
import {
  ClusterView,
  Force2dView,
  Force3dView,
  GraphView,
  NeighbourhoodView,
  TreeView,
  TreemapView,
} from "./views.ts";

export const graphExtension = defineExtension({
  name: "graph",
  label: "Graph",
  points: Object.values(GRAPH_POINT_DEFINITIONS),
  manifest: { description: "The graph page: nodes and their relationships, in five renderers." },
  tags: ["graph"],
  optional: { byDefault: "on" },
  seed: graphSeedNodes,
  views: [
    viewDef(GraphView),
    viewDef(Force2dView),
    viewDef(TreeView),
    viewDef(ClusterView),
    viewDef(Force3dView),
    viewDef(TreemapView),
    viewDef(NeighbourhoodView),
  ],
  // The default perspective lost its `sys.` prefix, so the write guard
  // does not lock it.
  retires: [
    ...LEGACY_GRAPH_RETIREMENTS,
    { from: "sys.lens.all-mentions", to: GRAPH_IDS.lensAllMentions },
    // An option's label the seed renamed in place: every reference field but the tag.
    {
      from: GRAPH_SOURCE_VALUES["ref-prop"].id,
      to: GRAPH_SOURCE_VALUES["ref-prop"].id,
      text: "All reference fields",
    },
  ],
  declaredOptions: [
    {
      kind: VIEW_FAMILY_OPTIONS,
      options: [{ id: "graph.renderer", order: 1, label: "Graph renderer" }],
    },
    {
      kind: GRAPH_THEME_OPTIONS,
      options: [MATTE_THEME, CEL_THEME, FRESNEL_THEME, GLASS_THEME, BULLET_THEME, CUBE_THEME],
    },
  ],
});

export const GRAPH_ACTIONS = graphActions(graphExtension.name);

/** The graph family's shared plugin: its declaration's views, on either host. */
export function graphPlugin(): Plugin {
  return declarationPlugin(graphExtension);
}

/**
 * The graph family's server entry: its actions, `ext.graph.*`, with the
 * shared plugin loaded as a child. The actions are isomorphic too (they
 * read `KbCtx` and run `read.ts`), but only the server dispatches actions;
 * the page answers the same reads by calling `read.ts` over its replica.
 */
export function graphServerPlugin(): Plugin {
  return definePlugin({
    name: graphExtension.name,
    tags: familyTags(graphExtension),
    namespace: extensionNamespace(graphExtension.name),
    apply: (ctx) =>
      Effect.all(
        [
          Effect.forEach(
            GRAPH_ACTIONS,
            (action) => ctx.contribute(ActionPoint, provideAction(action)),
            { discard: true },
          ),
          ctx.plugin(graphPlugin()),
        ],
        { discard: true },
      ),
  });
}
