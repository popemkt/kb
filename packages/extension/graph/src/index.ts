/**
 * The graph family's shared package (DESIGN.md → Extension families): its
 * declaration and shared plugin, its frozen ids, schema and seed, its view
 * keys (the graph page, the renderers and a node's neighbourhood), and its
 * isomorphic projection — the edges of a node set by kind, the spanning tree
 * the tree renderers draw, the paths a trace finds and the relations a
 * suggestion offers over those edges, the perspective a graph view node is read as, and
 * the lens its settings decode by. The browser half (`@kb/graph-ui`) and the
 * server read these same values. It is not the page's live replica (the
 * graph store), which is core.
 */
export {
  ClusterView,
  Force2dView,
  Force3dView,
  GRAPH_NAMESPACE,
  GraphParams,
  GraphView,
  NeighbourhoodParams,
  NeighbourhoodView,
  TreeView,
  TreemapView,
  isRendererKey,
  rendererParamsOf,
  type GraphChannel,
  type RendererCapabilities,
  type RendererKey,
  type RendererTraits,
} from "./views.ts";
export {
  ALL_EDGE_KINDS,
  DEFAULT_EDGE_KINDS,
  drawsEdgeKind,
  isEdgeKind,
  TAG_EDGE_KIND,
  type EdgeKind,
} from "./edge-kinds.ts";
export { collectEdges, edgeKey, type LensEdge, type LensSource } from "./edges.ts";
export { visibleNodes } from "./scaffolding.ts";
export { suggestsRelations } from "./settings.ts";
export {
  adjacencyOf,
  degreeOf,
  projectionOf,
  type Adjacency,
  type GraphProjection,
} from "./projection.ts";
export { Heap } from "./heap.ts";
export { TRACE_DEFAULTS, trace, type TraceHop } from "./trace.ts";
export { SUGGEST_DEFAULTS, suggest, type Suggestion } from "./suggest.ts";
export {
  explainHop,
  hopLabel,
  relationName,
  relationOfEdge,
  type HopLabels,
  type Relation,
  type RelationLabel,
} from "./explain.ts";
export { buildTreeForest, type LensTreeNode, type LensTreeSource } from "./tree.ts";
export { decodePerspective, resolvePerspective } from "./perspective.ts";
export {
  DEFAULT_AUTOROTATE,
  DEFAULT_CLUSTER_BY,
  DEFAULT_COLOR_BY,
  DEFAULT_FIXED_COLOR,
  DEFAULT_EDGE_LABELS,
  DEFAULT_LABEL_DENSITY,
  DEFAULT_LAYOUT,
  DEFAULT_LINK_DISTANCE,
  DEFAULT_LINK_STYLE,
  DEFAULT_MAX_NODES,
  DEFAULT_RENDERER,
  DEFAULT_SHOW_LABELS,
  DEFAULT_SIZE_BY,
  DEFAULT_SPREAD,
  DEFAULT_THEME,
  LENS_LABEL_DENSITIES,
  LENS_LAYOUTS,
  LENS_LINK_STYLES,
  LENS_SETTINGS,
  decodeLensConfig,
  encodeLensConfig,
  sourceValue,
  type LensLabelDensity,
  type LensLayout,
  type LensLinkStyle,
  type LensPerspective,
  type LensProps,
  type LensRenderer,
  type LensSetting,
  type LensTheme,
  type LensWrite,
} from "./lens.ts";
export { GRAPH_IDS } from "./ids.ts";
export {
  GRAPH_LINK_STYLE_VALUES,
  GRAPH_SOURCE_FIELD_KINDS,
  GRAPH_SOURCE_KINDS,
  GRAPH_SOURCE_KIND_OPTION_IDS,
  GRAPH_SOURCE_VALUES,
  graphOptionId,
  graphOptionKey,
  graphSourceId,
  graphSourceKey,
  graphSourceTargetQuery,
  type GraphSourceField,
  type GraphSourceKind,
} from "./schema.ts";
export { GRAPH_ACTIONS, graphExtension, graphPlugin, graphServerPlugin } from "./extension.ts";
export {
  graphEdgesEffect,
  graphRelationTypeEffect,
  graphSuggestEffect,
  graphTraceEffect,
} from "./actions.ts";
export { typedRelation, type RelationRefusal, type RelationTyping } from "./relation.ts";
export {
  counted,
  edgesAmong,
  hopLabelsOf,
  suggestOf,
  traceOf,
  type EdgesAnswer,
  type EdgesRequest,
  type NamedEdge,
  type SuggestRequest,
  type SuggestedNode,
  type TraceAnswer,
  type TraceRequest,
  type TracedHop,
  type TracedPath,
} from "./read.ts";
export {
  BULLET_THEME,
  CEL_THEME,
  CUBE_THEME,
  FRESNEL_THEME,
  GLASS_THEME,
  GRAPH_THEME_OPTIONS,
  MATTE_THEME,
} from "./themes.ts";

export { GRAPH_POINT_DEFINITIONS } from "./point-definitions.ts";
