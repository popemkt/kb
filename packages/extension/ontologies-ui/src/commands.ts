import { ONTOLOGY_IDS } from "@kb/ontologies";
import { browserHost, navigate, toast, type Command, type CommandContext } from "@kb/ui-sdk";
import { ontologyPath, listOntologyItems } from "./ontology-scope";
import { defineOntology } from "./writes";
/** The ontology to enter: the selected or zoomed one, else the first. */
function preferredOntologyId(ctx: CommandContext): string | null {
  const candidates = listOntologyItems(browserHost().schema());
  if (candidates.length === 0) {
    toast("No ontologies yet — try “New ontology”");
    return null;
  }
  const preferred =
    [ctx.outline.selectedNodeId, ctx.outline.rootNodeId].find((id) =>
      candidates.some((c) => c.id === id),
    ) ?? candidates[0]?.id;
  return preferred ?? null;
}

export const ontologyCommands: readonly Command[] = [
  {
    id: ONTOLOGY_IDS.cmdNewOntology,
    menu: { where: "global" },
    run: async (ctx) => {
      const id = await defineOntology(ctx.writes);
      if (id !== null) navigate(ontologyPath(id));
    },
  },
  {
    id: ONTOLOGY_IDS.cmdEnterOntology,
    menu: { where: "global" },
    run: (ctx) => {
      const id = preferredOntologyId(ctx);
      if (id !== null) navigate(ontologyPath(id));
    },
  },
  {
    id: ONTOLOGY_IDS.cmdExitOntology,
    menu: { where: "global" },
    run: () => {
      const { graph } = browserHost();
      const scope = graph.state().pageScope;
      if (scope === null || scope.path !== ontologyPath(scope.root)) {
        toast("Not inside an ontology");
        return;
      }
      graph.leaveScope();
    },
  },
];
