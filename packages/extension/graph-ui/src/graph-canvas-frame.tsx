import { useEffect, useEffectEvent, useRef } from "react";
import { isGraphShortcutTarget } from "./graph-interaction";
import { compactStage, hasText, useStageSize } from "@kb/ui-sdk";
import type { LensNode } from "./graph-lens";
import { GraphLegend } from "./graph-legend";
import { useGraphSearch } from "./graph-search";
import { GraphToolbar } from "./graph-toolbar";
import { GraphCanvasError } from "./graph-canvas-error";
import { GraphSelectionCard } from "./graph-selection-card";
import { GraphTraceCard } from "./graph-trace-card";
import type { GraphTraceState } from "./graph-trace";
import type { Related } from "./graph-related";
import { RelatedList } from "./graph-related-list";
import { capabilitiesFor } from "./graph-capabilities";
import { useGraphRoom } from "./graph-room";
import type { GraphCameraControls } from "./graph-camera-controls";
import type { GraphSelection } from "./graph-selection";
import type { LensPerspective, RendererKey } from "@kb/graph";

interface GraphCanvasFrameProps {
  children: React.ReactNode;
  nodes: LensNode[];
  /** The renderer drawing inside the frame; null while none is provided for the perspective's. */
  renderer: RendererKey<unknown> | null;
  controls: GraphCameraControls | null;
  selectedNodeId: string | null;
  selection: GraphSelection | null;
  onClearSelection: () => void;
  onOpenNode: (id: string) => void;
  onSearchChange: (ids: Set<string> | null) => void;
  /** Search has gone to a node: it is selected, as a click selects it. */
  onArrive: (id: string) => void;
  onFilterChange: (ids: Set<string> | null) => void;
  /** Surfaces resolveNodeSet failures inside the canvas (task 16c). */
  queryError?: string | null;
  perspective?: LensPerspective | null;
  /** Trace mode, where the renderer can trace (`capabilities.trace`). */
  trace?: GraphTraceState;
  onSaveTrace?: (name: string) => void;
  savingTrace?: boolean;
  /** The selection's related nodes, while the family's setting offers them. */
  related?: Related | null;
  /** How many connections the store holds of the selection, drawn here or not. */
  connections?: number;
}

/** Shared graph chrome. Renderers only own pixels and renderer-specific input;
 * the frame owns the discoverable vocabulary that surrounds every graph. */
export function GraphCanvasFrame({
  children,
  nodes,
  renderer,
  controls,
  selectedNodeId,
  selection,
  onClearSelection,
  onOpenNode,
  onSearchChange,
  onArrive,
  onFilterChange,
  queryError,
  perspective,
  trace,
  onSaveTrace,
  savingTrace,
  related,
  connections,
}: GraphCanvasFrameProps) {
  const capabilities = capabilitiesFor(renderer);
  const search = useGraphSearch({
    nodes,
    enabled: capabilities.search,
    onMatches: onSearchChange,
    onArrive: (id) => {
      onArrive(id);
      if (capabilities.focus) controls?.focusNode(id);
    },
  });
  // Escape steps out: of the selection, then of the search that lit the matches.
  const stepOut = useEffectEvent(
    selectedNodeId === null && search.open ? search.close : onClearSelection,
  );
  const stage = useRef<HTMLDivElement>(null);
  const compact = compactStage(useStageSize(stage));
  const chrome = useRef<HTMLDivElement>(null);
  useGraphRoom(stage, chrome);

  useEffect(() => {
    if (!capabilities.selection) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isGraphShortcutTarget(e.target)) return;
      if (e.key === "Escape") stepOut();
      if (e.key === "Enter" && selectedNodeId !== null) onOpenNode(selectedNodeId);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [capabilities.selection, selectedNodeId, onOpenNode]);

  return (
    <div ref={stage} className="absolute inset-0" data-testid="graph-stage">
      {hasText(queryError) ? (
        <GraphCanvasError title="Graph query error" message={queryError} />
      ) : (
        children
      )}
      {/* One row across the top: the toolbar at its right end, the legend at its left. What does not fit beside the toolbar stands under it. */}
      <div
        ref={chrome}
        className="pointer-events-none absolute inset-3 z-20 flex flex-row-reverse flex-wrap content-start items-start gap-2 *:pointer-events-auto"
      >
        <GraphToolbar
          capabilities={capabilities}
          controls={controls}
          selectedNodeId={selectedNodeId}
          search={search}
          compact={compact}
          perspective={perspective}
        />
        <GraphLegend nodes={nodes} compact={compact} onFilterChange={onFilterChange} />
      </div>
      {controls?.expandAll && controls.collapseAll ? (
        <div className="absolute bottom-3 left-3 z-20 flex gap-1 rounded-lg border border-border bg-popover p-1 text-meta leading-4 shadow-raised">
          <button
            type="button"
            className="rounded-xs px-2 py-1 hover:bg-foreground/5"
            onClick={controls.collapseAll}
          >
            Collapse all
          </button>
          <button
            type="button"
            className="rounded-xs px-2 py-1 hover:bg-foreground/5"
            onClick={controls.expandAll}
          >
            Expand all
          </button>
        </div>
      ) : null}
      {trace?.trace && capabilities.trace ? (
        <GraphTraceCard
          trace={trace.trace}
          answer={trace.answer}
          nodes={nodes}
          onSave={onSaveTrace}
          saving={savingTrace}
          onDraw={trace.draw}
          landed={selectedNodeId}
          onTraceTo={trace.pick}
          onClose={trace.clear}
        />
      ) : selection && capabilities.selection ? (
        <GraphSelectionCard
          nodeId={selection.nodeId}
          nodes={nodes}
          connections={connections}
          onOpen={onOpenNode}
          onClose={onClearSelection}
          canFocus={capabilities.focus}
          onTrace={capabilities.trace && trace ? () => trace.begin(selection.nodeId) : undefined}
          related={related ? <RelatedList related={related} /> : null}
          onFocus={
            capabilities.focus && controls ? () => controls.focusNode(selection.nodeId) : undefined
          }
        />
      ) : null}
    </div>
  );
}
