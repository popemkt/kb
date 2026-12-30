import type { OntologyScopeParams } from "@kb/ontologies";
import type { NoParams } from "@kb/views";
import { outlineLocationOf } from "@kb/ui-sdk";

export function matchOntologyList(path: string): NoParams | null {
  return path === "/o" || path === "/o/" ? {} : null;
}

/**
 * `/o/<id>` (page) · `/o/<id>/outline[/<zoom>]` · `/o/<id>/graph`: one
 * ontology's scope. Its outline's zoom is the outline location's.
 */
export function matchOntologyScope(path: string): OntologyScopeParams | null {
  const base = outlineLocationOf(path)?.scope ?? path;
  const match = /^\/o\/([^/]+)(?:\/(outline|graph))?\/?$/.exec(base);
  const id = match?.[1];
  if (id === undefined) return null;
  const view = base === path ? match?.[2] : "outline";
  return {
    id: decodeURIComponent(id),
    view: view === "outline" || view === "graph" ? view : "page",
  };
}
