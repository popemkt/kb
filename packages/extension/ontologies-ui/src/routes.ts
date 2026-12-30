import type { OntologyScopeParams } from "@kb/ontologies";
import type { NoParams } from "@kb/views";
import { outlineLocationOf } from "@kb/ui-sdk";
import { ontologyPath } from "./ontology-scope";

export function matchOntologyList(path: string): NoParams | null {
  return path === "/o" || path === "/o/" ? {} : null;
}

/**
 * `/o/<id>` (page) · `/o/<id>/outline[/<zoom>]` · `/o/<id>/graph`: one
 * ontology's scope. Its outline's zoom is the outline location's.
 */
export function matchOntologyScope(path: string): OntologyScopeParams | null {
  const match = /^\/o\/([^/]+)(?:\/(.+?))?\/?$/.exec(path);
  if (match?.[1] === undefined) return null;
  const id = decodeURIComponent(match[1]);
  const view = match[2];
  if (view === undefined) return { id, view: "page" };
  if (view === "graph" || view === "outline") return { id, view };
  return outlineLocationOf(path)?.scope === ontologyPath(id) ? { id, view: "outline" } : null;
}
