export { ontologiesExtension, ontologiesServerPlugin } from "./extension.ts";
export { ONTOLOGY_IDS } from "./ids.ts";
export { ontologyMembersEffect } from "./members.ts";
export {
  DEFAULT_MAX_DEPTH,
  LIST_ONTOLOGIES_QUERY,
  ONTOLOGY_TARGET_QUERY,
  describeReason,
  isOntologyNode,
  ontologyClosureMode,
  resolveOntology,
} from "./ontology.ts";
export type { MemberReason, OntologyResolution } from "./ontology.ts";
export {
  ONTOLOGY_GRAPH_VIEW,
  ONTOLOGY_NAMESPACE,
  ONTOLOGY_VIEWS,
  OntologyListView,
  OntologyScopeParams,
  OntologyScopeView,
  type OntologyView,
} from "./views.ts";
