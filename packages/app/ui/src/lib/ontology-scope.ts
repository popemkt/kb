import {
  rowsOfKind,
  type QueryAnswers,
  type SchemaIndex,
  type PageScope,
  type SidebarNavItem,
} from "@kb/ui-sdk";
import type { OntologyView } from "@kb/views";
/**
 * Ontology scope — "when you use an ontology, you only see nodes of such
 * ontology and how they're connected."
 *
 * Scope is a PROJECTION, not a sandbox. The outline is projected through one
 * function (`partOfGraph`), so filtering the array handed to it scopes the
 * outline, search, keyboard nav, and breadcrumbs at once. `index` stays built
 * over the FULL wire set on purpose: backlinks, `#query` nodes, and WS
 * subscriptions keep global reach and honest results. Scoping the datalog
 * engine is deliberately out of core (r5 §2.9).
 */
import type { WireNode } from "@kb/contracts";
import {
  nodeName,
  SYSTEM_IDS,
  resolveOntology,
  type MemberReason,
  type OntologyResolution,
} from "@kb/model";

export type { MemberReason, OntologyResolution };

/**
 * Memoized per snapshot IDENTITY, not per `rev`.
 *
 * `rev` is the server's counter and does NOT move for a local optimistic edit,
 * so keying on it alone would serve stale membership the moment you add an
 * include tag. Every store transition mints a fresh `wireNodes` array, which
 * makes the array itself the exact key; a WeakMap keeps it leak-free.
 */
const scopeCache = new WeakMap<readonly WireNode[], Map<string, OntologyResolution>>();

/**
 * Resolve membership for a scope.
 *
 * The page's datalog runner takes no inputs, so `sys.f.onto.query` must be
 * parameter-free EDN — same contract as every other client-side query in kb.
 * The query is read from the replica's answers (`QueryAnswers`): until it
 * is answered it reads as no members, and the answers' version joins the key
 * so the scope is resolved again when it is.
 */
export function resolveScope(
  wireNodes: WireNode[],
  ontologyId: string,
  queries: QueryAnswers | null,
): OntologyResolution {
  const key = `${queries?.version ?? -1}\u0000${ontologyId}`;
  let perSnapshot = scopeCache.get(wireNodes);
  if (!perSnapshot) {
    perSnapshot = new Map<string, OntologyResolution>();
    scopeCache.set(wireNodes, perSnapshot);
  }
  const hit = perSnapshot.get(key);
  if (hit) return hit;
  const resolution = resolveOntology(wireNodes, ontologyId, {
    runQuery: queries === null ? undefined : queries.runner(),
  });
  perSnapshot.set(key, resolution);
  return resolution;
}

export interface MemberRowModel {
  id: string;
  label: string;
  reasons: MemberReason[];
  /** True when the member is pinned via sys.f.onto.member. */
  pinned: boolean;
}

/** Member rows for the ontology page, sorted by label then id. */
/**
 * Rows take a label resolver rather than a NodeMap.
 *
 * An excluded node is, by definition, absent from a scoped node map — so
 * looking its label up there always failed and fell back to printing a raw
 * ulid. The page already owns a resolver that consults the unscoped nodes as
 * well; passing it in is what lets both lists use one answer.
 */
export function memberRows(
  resolution: OntologyResolution,
  resolveLabel: (id: string) => string,
): MemberRowModel[] {
  const rows: MemberRowModel[] = [];
  for (const id of resolution.members) {
    const reasons = resolution.reasons.get(id) ?? [];
    rows.push({
      id,
      label: resolveLabel(id),
      reasons,
      pinned: reasons.some((r) => r.kind === "member"),
    });
  }
  return rows.toSorted((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
}

/** Excluded rows for the ontology page ("restore" candidates). */
export function excludedRows(
  resolution: OntologyResolution,
  resolveLabel: (id: string) => string,
): MemberRowModel[] {
  return [...resolution.excluded]
    .map((id) => ({
      id,
      label: resolveLabel(id),
      reasons: [] as MemberReason[],
      pinned: false,
    }))
    .toSorted((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
}

/** `/o/<id>` (page) · `/o/<id>/outline` · `/o/<id>/graph`. */
export function ontologyPath(id: string, view: OntologyView = "page"): string {
  const base = `/o/${encodeURIComponent(id)}`;
  return view === "page" ? base : `${base}/${view}`;
}

/**
 * The ontologies the page can be scoped to, for a picker or a sidebar
 * section: the `#ontology` nodes, sorted by the label shown (an unnamed
 * ontology sorts as "Untitled ontology", not as its id).
 */
export function listOntologyItems(schema: SchemaIndex): SidebarNavItem[] {
  return rowsOfKind(schema, SYSTEM_IDS.ontologyTag)
    .map((n) => ({
      id: n.id,
      label: nodeName(n.id, (id) => schema.get(id)) || "Untitled ontology",
    }))
    .toSorted((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
}

export function ontologyScope(root: string): PageScope {
  return {
    root,
    path: ontologyPath(root),
    leaveMessage: "Left the ontology to follow that node",
    resolve: resolveScope,
  };
}
