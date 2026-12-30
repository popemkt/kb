import { Effect } from "effect";
import { coreExtension } from "@kb/operations";
import { familyTags } from "@kb/contracts";
import { definePlugin } from "@kb/plugin";
import { matchOntologyList, matchOntologyScope } from "@/components/ontology/routes";
import {
  OntologyChrome,
  OntologyListSurface,
  OntologySection,
  OntologyScopePicker,
  OntologySurface,
} from "@/components/ontology/surfaces";
import { ONTOLOGY_NAMESPACE, OntologyListView, OntologyScopeView } from "@kb/views";
import { provideRoute, provideView, RoutePoint, SidebarSectionPoint, ViewPoint } from "@kb/ui-sdk";

/** Ontologies: the list, one ontology's scope in three views, their routes, and the section. */
export const ontologyUiPlugin = definePlugin({
  name: ONTOLOGY_NAMESPACE,
  tags: familyTags(coreExtension, "ui"),
  apply: (ctx) =>
    Effect.all(
      [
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
            ScopePicker: OntologyScopePicker,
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
