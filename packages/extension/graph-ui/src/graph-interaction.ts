import type { LensEdge } from "@kb/graph";

/** One meaning of search, filtering, the selected node's neighbourhood and a trace. */
export interface GraphEmphasis {
  selectedNodeId?: string | null;
  /** What a search matches, best first; absent while nothing is searched for. */
  highlightIds?: Set<string>;
  filterIds?: Set<string>;
  /** The nodes of a trace's paths (`@kb/graph`'s `traceOf`): lit in place, the rest dimmed. */
  traceIds?: Set<string>;
}

/**
 * The node in focus, in every renderer: the selection beats the hover. A
 * hovered node is in focus only while nothing is selected.
 */
export function graphFocus(
  selected: string | null | undefined,
  hovered: string | null | undefined,
): string | null {
  return selected ?? hovered ?? null;
}

/** Whether the hover card shows: only for a hover that is the focus. */
export function showsHoverCard(selected: string | null | undefined): boolean {
  return (selected ?? null) === null;
}

export function graphNeighborhood(
  id: string | null | undefined,
  edges: readonly LensEdge[],
): Set<string> | null {
  if (id === null || id === undefined || id.length === 0) return null;
  const ids = new Set([id]);
  for (const edge of edges) {
    if (edge.source === id) ids.add(edge.target);
    if (edge.target === id) ids.add(edge.source);
  }
  return ids;
}

/** What is dimmed keeps its own colour at this alpha, in every theme. */
const DIMMED = 0.2;

/** What the focus lights: the paths of a drawn trace, else the neighbourhood of the node in focus. */
const focusLight = (state: GraphEmphasis, neighborhood: Set<string> | null) =>
  state.traceIds ?? neighborhood;

/**
 * How present a node is. The legend's filter leaves out whatever else asks
 * for it. Within the filter a node is lit by a search that matches it or by
 * the focus, and everything is while neither asks: going to a match lights
 * its neighbours too, though the search does not match them.
 */
export function graphEmphasisAlpha(
  id: string,
  state: GraphEmphasis,
  neighborhood: Set<string> | null,
): number {
  if (state.filterIds?.has(id) === false) return DIMMED;
  const focus = focusLight(state, neighborhood);
  if (state.highlightIds === undefined && focus === null) return 1;
  const lit =
    id === state.selectedNodeId || state.highlightIds?.has(id) === true || focus?.has(id) === true;
  return lit ? 1 : DIMMED;
}

/** How many of a search's matches are named in place. */
const NAMED_MATCHES = 12;

/** The matches a search names, best first, before any other node; null while nothing is searched for. */
export function namedMatches({ highlightIds }: GraphEmphasis): ReadonlySet<string> | null {
  return highlightIds === undefined ? null : new Set([...highlightIds].slice(0, NAMED_MATCHES));
}

/**
 * Whether a node may be named: any, until a search is on; then its first
 * matches and what the focus lights, so the names shown are the ones asked for.
 */
export function mayBeNamed(
  id: string,
  state: GraphEmphasis,
  matches: ReadonlySet<string> | null,
  neighborhood: Set<string> | null,
): boolean {
  return (
    matches === null ||
    matches.has(id) ||
    id === state.selectedNodeId ||
    focusLight(state, neighborhood)?.has(id) === true
  );
}

export function isGraphShortcutTarget(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    !!target.closest(
      "input, textarea, select, button, [contenteditable]:not([contenteditable='false']), [role='dialog'], [role='menu']",
    )
  );
}
