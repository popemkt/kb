/**
 * Trace mode (DESIGN-UI.md → Graph → Tracing): the paths between two drawn
 * nodes, lit in place while everything else dims. It is transient selection
 * state, like search and legend dimming; saving it writes a graph view node
 * whose lens names the trace (`lens.trace-from`, `lens.trace-to`,
 * `lens.trace-paths`). It belongs to the perspective it was begun in, so
 * opening another (the saved one included) leaves it behind. The paths are
 * `tracePerspective` over the nodes drawn, the one trace read a saved trace's
 * node set takes too; where the graph draws none, the way the store joins the
 * two is found instead (`traceHere`).
 */
import { useCallback, useMemo, useState } from "react";
import type { WireNode } from "@kb/contracts";
import {
  ALL_EDGE_KINDS,
  drawsEdgeKind,
  hopLabelsOf,
  relationName,
  traceOf,
  type EdgeKind,
  type LensPerspective,
  type TraceAnswer,
} from "@kb/graph";
import { shownNodes } from "./graph-connections";
import { tracePerspective, type GraphLens } from "./graph-lens";
import { setLensEdgeKinds } from "./lens-writes";

/** A trace begun at `from`; `to` is null while the person picks where it goes. */
export interface GraphTrace {
  readonly from: string;
  readonly to: string | null;
}

/** A trace as the page answers it: the paths, and whether the graph draws them. */
export interface GraphTraceAnswer extends TraceAnswer {
  /**
   * Set when the paths are the store's and the graph draws none: the kinds it
   * would draw them by, and what a sentence calls each. No kinds means only
   * nodes on the way are left out.
   */
  readonly undrawn: { readonly kinds: readonly EdgeKind[]; readonly by: readonly string[] } | null;
}

/**
 * The paths between `from` and `to` as the graph draws them; where it draws
 * none, the shortest one there is, by any relationship and through any node
 * the graph shows, with what the graph would have to draw. A walk of the
 * drawn graph that was cut short proves nothing, and says only that.
 */
export function traceHere(
  nodes: readonly WireNode[],
  drawn: ReadonlySet<string>,
  perspective: LensPerspective,
  { from, to }: { readonly from: string; readonly to: string },
): GraphTraceAnswer {
  const here = tracePerspective(nodes, drawn, perspective, from, to);
  if (here.reason?.code !== "unreached") return { ...here, undrawn: null };
  const within = shownNodes(nodes, drawn);
  const there = traceOf(nodes, { from, to, kinds: ALL_EDGE_KINDS, within, k: 1 });
  if (there.paths.length === 0) return { ...there, undrawn: null };
  const drawnKinds = new Set(perspective.edgeKinds);
  const crossed = new Set(there.paths.flatMap((path) => path.hops.map((hop) => hop.kind)));
  const kinds = [...crossed].filter((kind) => !drawsEdgeKind(drawnKinds, kind));
  const labels = hopLabelsOf(nodes);
  return { ...there, undrawn: { kinds, by: kinds.map((kind) => relationName(kind, labels)) } };
}

/** What a renderer draws of a trace, and how it ends one: the lit nodes, and trace-to. */
export interface TraceFrame {
  /** The ends and the nodes on the paths between them; null when no trace is drawn. */
  readonly lit: Set<string> | null;
  /** Trace from the selection to `id` (a renderer's shift-click). */
  readonly to: (id: string) => void;
}

/** A host that draws no trace (a neighbourhood): nothing lit, and trace-to does nothing. */
export const NO_TRACE: TraceFrame = { lit: null, to: () => undefined };

export interface GraphTraceState {
  readonly trace: GraphTrace | null;
  readonly answer: GraphTraceAnswer | null;
  readonly frame: TraceFrame;
  /** Begin a trace at `from`; the next node picked ends it. */
  readonly begin: (from: string) => void;
  /** End the trace begun, at `to`; a pick with no trace begun, or at its start, does nothing. */
  readonly pick: (to: string) => boolean;
  /** Draw the kinds an undrawn answer is joined by, from now on: they join the view's own. */
  readonly draw: () => void;
  readonly clear: () => void;
}

export function useGraphTrace(
  perspective: LensPerspective | null,
  lensGraph: GraphLens,
  wireNodes: readonly WireNode[],
  selectedId: string | null,
): GraphTraceState {
  const [held, setHeld] = useState<{ readonly in: string; readonly trace: GraphTrace } | null>(
    null,
  );
  const here = perspective?.id ?? null;
  const trace = held !== null && held.in === here ? held.trace : null;
  const setTrace = useCallback(
    (next: GraphTrace | null) =>
      setHeld(next === null || here === null ? null : { in: here, trace: next }),
    [here],
  );
  const answer = useMemo(() => {
    if (trace === null || trace.to === null || perspective === null) return null;
    const drawn = new Set(lensGraph.nodes.map((node) => node.id));
    return traceHere(wireNodes, drawn, perspective, { from: trace.from, to: trace.to });
  }, [trace, perspective, lensGraph.nodes, wireNodes]);
  const begin = useCallback((from: string) => setTrace({ from, to: null }), [setTrace]);
  const pick = useCallback(
    (to: string) => {
      if (trace === null || trace.to !== null || trace.from === to) return false;
      setTrace({ from: trace.from, to });
      return true;
    },
    [trace, setTrace],
  );
  const draw = useCallback(() => {
    if (perspective === null || answer === null || answer.undrawn === null) return;
    void setLensEdgeKinds(perspective.id, [...perspective.edgeKinds, ...answer.undrawn.kinds]);
  }, [perspective, answer]);
  const clear = useCallback(() => setTrace(null), [setTrace]);
  const to = useCallback(
    (id: string) => {
      if (selectedId !== null && selectedId !== id) setTrace({ from: selectedId, to: id });
    },
    [selectedId, setTrace],
  );
  const lit = useMemo(
    () =>
      answer === null || trace === null
        ? null
        : new Set([
            trace.from,
            ...answer.paths.flatMap((path) => path.nodes),
            trace.to ?? trace.from,
          ]),
    [answer, trace],
  );
  const frame = useMemo(() => ({ lit, to }), [lit, to]);
  return { trace, answer, frame, begin, pick, draw, clear };
}
