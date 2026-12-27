import { useCallback, useMemo, useState } from "react";
import { NO_TRACE } from "./graph-trace";
import { Result } from "effect";
import {
  browserHost,
  useAppearance,
  useWireNodes,
  ViewSlot,
  WorkspaceState,
  type ViewProps,
} from "@kb/ui-sdk";
import { buildTreeForest, type NeighbourhoodParams } from "@kb/graph";
import { extractNeighbourhood } from "./graph-neighbourhood";
import { paramsFrom } from "@kb/views";
import { GraphFrameContext, type GraphFrame } from "./graph-frame";
import { selectionFromNode, type GraphSelection } from "./graph-selection";
import { useRenderer } from "./use-renderers";

/** A neighbourhood that does not say whether it names its links names each while it has no more than this. */
const LABELLED_LINKS = 60;

/**
 * A node's neighbourhood, drawn by a renderer view: the host of that
 * renderer, the way the graph page is the host of the whole graph. It
 * extracts the neighbourhood (`extractNeighbourhood`), hands it to the
 * renderer in a `GraphFrame`, and draws the renderer through a slot filling
 * its own box, for its root, so a neighbourhood shown inside another stops
 * at the first repeat.
 */
export function NeighbourhoodGraph({ params }: ViewProps<NeighbourhoodParams>) {
  const { root, hops, edges, renderer, settings } = params;
  const wireNodes = useWireNodes();
  const { zoomTo } = browserHost();
  const appearance = useAppearance();
  const rendererKey = useRenderer(renderer);

  const lensGraph = useMemo(
    () => extractNeighbourhood(wireNodes, { root, hops, edges }),
    [wireNodes, root, hops, edges],
  );
  const forest = useMemo(
    () => buildTreeForest(lensGraph.nodes, lensGraph.edges, root),
    [lensGraph, root],
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = lensGraph.nodes.find((node) => node.id === selectedId);
  const selection = selected === undefined ? null : selectionFromNode(selected);
  const setSelection = useCallback(
    (value: GraphSelection | null) => setSelectedId(value?.nodeId ?? null),
    [],
  );
  const onNodeOpen = useCallback((id: string) => zoomTo(id), [zoomTo]);
  const layoutKey = `neighbourhood:${root}:${hops}`;
  const frame = useMemo(
    (): GraphFrame => ({
      lensGraph,
      forest,
      layoutKey,
      viewKey: [layoutKey, edges.join(",")].join("\n"),
      appearance,
      searchHighlight: null,
      filterIds: null,
      selection,
      setSelection,
      setControls: () => undefined,
      onNodeOpen,
      trace: NO_TRACE,
    }),
    [lensGraph, forest, layoutKey, edges, appearance, selection, setSelection, onNodeOpen],
  );

  // A few links are named without being asked: what joins two nodes is what a neighbourhood is opened for.
  const { edgeLabels = lensGraph.edges.length <= LABELLED_LINKS } = settings;
  const drawn = rendererKey === null ? null : paramsFrom(rendererKey, { ...settings, edgeLabels });
  const unavailable = (
    <WorkspaceState
      title="Neighbourhood unavailable"
      description={
        drawn !== null && Result.isFailure(drawn)
          ? `${renderer} cannot draw these settings: ${drawn.failure}`
          : `No renderer is registered for ${renderer}.`
      }
    />
  );
  if (lensGraph.nodes.length === 0)
    return (
      <WorkspaceState
        title="Nothing to draw"
        description="This node's neighbourhood holds no nodes the graph shows."
      />
    );
  return (
    <div className="relative h-full min-h-40 w-full" data-neighbourhood-root={root}>
      {rendererKey !== null && drawn !== null && Result.isSuccess(drawn) ? (
        <GraphFrameContext.Provider value={frame}>
          <ViewSlot
            view={rendererKey}
            params={drawn.success}
            placement="page"
            fallback={unavailable}
            subject={root}
          />
        </GraphFrameContext.Provider>
      ) : (
        unavailable
      )}
    </div>
  );
}
