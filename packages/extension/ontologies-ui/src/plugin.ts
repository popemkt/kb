import { Effect } from "effect";
import {
  ontologiesExtension,
  ONTOLOGY_IDS,
  ONTOLOGY_NAMESPACE,
  OntologyListView,
  OntologyScopeView,
} from "@kb/ontologies";
import { ontologyCommands } from "./commands";
import { familyTags, declarationPlugin } from "@kb/contracts";
import { definePlugin } from "@kb/plugin";
import { matchOntologyList, matchOntologyScope } from "./routes";
import {
  OntologyChrome,
  OntologyListSurface,
  OntologySection,
  OntologyScopePicker,
  OntologySurface,
} from "./surfaces";
import {
  CommandPoint,
  provideRoute,
  provideView,
  RoutePoint,
  SidebarSectionPoint,
  ViewPoint,
} from "@kb/ui-sdk";

/** Ontologies: the list, one ontology's scope in three views, their routes, and the section. */
export const ontologyUiPlugin = definePlugin({
  name: ontologiesExtension.name,
  namespace: ONTOLOGY_NAMESPACE,
  tags: familyTags(ontologiesExtension, "ui"),
  apply: (ctx) =>
    Effect.all(
      [
        ctx.plugin(declarationPlugin(ontologiesExtension)),
        ...ontologyCommands.map((command) =>
          ctx.contribute(CommandPoint, { id: command.id, value: command }),
        ),
        ctx.contribute(
          ViewPoint,
          provideView(OntologyListView, {
            placements: ["page"],
            sample: {},
            Component: OntologyListSurface,
          }),
        ),
        ctx.contribute(
          ViewPoint,
          provideView(OntologyScopeView, {
            placements: ["page"],
            sample: { id: "ontology.contract-sample", view: "page" },
            Component: OntologySurface,
          }),
        ),
        ctx.contribute(
          RoutePoint,
          provideRoute({
            view: OntologyListView,
            match: matchOntologyList,
            entry: "/o",
            frame: () => "scroll",
            pendingTitle: () => "Opening ontology…",
          }),
        ),
        ctx.contribute(
          RoutePoint,
          provideRoute({
            view: OntologyScopeView,
            match: matchOntologyScope,
            frame: (params) => (params.view === "graph" ? "full" : "scroll"),
            pendingTitle: (params) =>
              params.view === "graph" ? "Opening graph…" : "Opening ontology…",
            Chrome: OntologyChrome,
            scope: { tag: ONTOLOGY_IDS.ontologyTag, Picker: OntologyScopePicker },
          }),
        ),
        ctx.contribute(SidebarSectionPoint, {
          id: "section",
          value: { order: 20, Component: OntologySection },
        }),
      ],
      { discard: true },
    ),
});
