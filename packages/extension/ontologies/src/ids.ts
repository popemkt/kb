/** Stored node, field and command ids, independent of the family's switch. */
export const ONTOLOGY_IDS = {
  ontologyTag: "sys.tag.ontology",
  /** ref, multi → tag nodes whose instances are members. */
  ontoIncludeField: "sys.f.onto.include",
  /** ref, multi → explicitly pinned member nodes. */
  ontoMemberField: "sys.f.onto.member",
  /** ref, multi → vetoed nodes; absolute, wins over every other source. */
  ontoExcludeField: "sys.f.onto.exclude",
  /** ref, multi → parent ontologies whose members are inherited (superset). */
  ontoExtendsField: "sys.f.onto.extends",
  /** str, single → parameter-free EDN datalog contributing member ids. */
  ontoQueryField: "sys.f.onto.query",
  /** str, single → "none" (default) | "descendants" structural pull. */
  ontoClosureField: "sys.f.onto.closure",
  cmdNewOntology: "sys.cmd.new-ontology",
  cmdEnterOntology: "sys.cmd.enter-ontology",
  cmdExitOntology: "sys.cmd.exit-ontology",
} as const;
