import { lazy, Suspense, useCallback, useContext, useEffect } from "react";
import {
  browserHost,
  isTextEntry,
  nodeTagColors,
  OpenNodeContext,
  type OutlineNode,
  schemaZoomKind,
  useFrameView,
  useNodePaletteOpen,
  usePageGraph,
  useSlotChain,
  WORKSPACE_ROOT_ID,
} from "@kb/ui-sdk";
import { PageBackdrop } from "@kb/appearance-kit";
import { isQueryNode } from "@kb/model";
import type { FrameViewKey } from "@kb/views";
import { useOutlineNode, outlineNodes } from "./outline.store";
import { createTransientNode } from "./editing-writes";
import { Breadcrumbs } from "./breadcrumbs";
import { FrameViewSlot } from "./frame-view-slot";
import { NodeBlock } from "./node-block";
import { QueryResultsSection } from "./query-results";
import { NodeCommandPalette } from "./node-command-palette";
import { NodeSections } from "./node-sections";
import { ZoomedRootHeader } from "./zoomed-root-header";
import { useSelectionKeymap } from "./use-selection-keymap";
import { CopyAsHost } from "./copy-as";
import { useRowCopy } from "./row-copy";
import { setOutlineHost } from "./outline-hosts";
import { useLeadsOutlines, useOutlineHost } from "./outline-host";
import { takesRows } from "./takes-rows";
import { GhostRow } from "./ghost-row";

/** What only a definition's page draws, loaded when one is open. */
const SchemaSection = lazy(() =>
  import("./schema-section").then((module) => ({ default: module.SchemaSection })),
);

const ReferencesSection = lazy(() =>
  import("./references-section").then((module) => ({ default: module.ReferencesSection })),
);

/**
 * The root's rows. The root is a frame like any other: its view shows its
 * rows, whether it is the workspace root or a zoomed-in node. A query's rows
 * are its results, as under a query row, and they are not children to add to.
 */
function RootRows({ root, view }: { root: OutlineNode; view: FrameViewKey | null }) {
  if (!isQueryNode(root)) return <FrameViewSlot frameId={root.id} depth={0} />;
  return (
    <QueryResultsSection
      nodeId={root.id}
      depth={-1}
      view={view}
      renderNode={({ nodeId, instanceKey, depth }) => (
        <NodeBlock key={instanceKey} nodeId={nodeId} instanceKey={instanceKey} depth={depth} />
      )}
    />
  );
}

/**
 * The ghost row under a page's rows, which adds one at the end. The page's
 * background is not a create target, only the row is (F14), and its handler
 * is its own, with no guard (F1). On a page with no rows yet it is the first
 * row's place, and says so at rest.
 */
function CreateStrip({ parentId }: { readonly parentId: string }) {
  const empty = useOutlineNode(parentId)?.children.length === 0;
  const create = useCallback(() => {
    void createTransientNode(parentId, outlineNodes().get(parentId)?.children.slice(-1)[0] ?? null);
  }, [parentId]);
  return (
    <GhostRow
      depth={0}
      label="New node"
      atRest={empty}
      onAdd={create}
      data-create-child-zone={parentId}
      data-create-empty={empty || undefined}
    />
  );
}

/**
 * Home (`__kb_root__`) is a virtual node with empty props — view.mode cannot
 * persist there, so home always renders the list of forest roots. Projected
 * views are available on zoomed/nested frames via ViewToolbar.
 */
export function OutlineEditor({ root: rootProp }: { readonly root?: string | undefined }) {
  // Rooted at its own node in a pane, else at the outline's zoom.
  const zoomRoot = usePageGraph((s) => s.rootNodeId);
  const rootNodeId = rootProp ?? zoomRoot;
  const root = useOutlineNode(rootNodeId);
  const rootView = useFrameView(root);
  // The keyboard walk of this outline's rows starts where its root frame's slot does.
  const host = useOutlineHost();
  const slotChain = useSlotChain();
  const open = useContext(OpenNodeContext);
  useEffect(() => {
    setOutlineHost(host, { root: rootProp ?? null, chain: slotChain, open });
    return () => setOutlineHost(host, null);
  }, [host, rootProp, slotChain, open]);
  const leads = useLeadsOutlines();

  if (!root) {
    return (
      <div
        className="px-2 py-8 text-ui text-foreground/50"
        role="status"
        aria-live="polite"
        aria-busy="true"
      >
        Loading outline…
      </div>
    );
  }

  const definition = schemaZoomKind(root);
  const rootRows = <RootRows root={root} view={rootView?.key ?? null} />;

  if (rootNodeId !== WORKSPACE_ROOT_ID) {
    return (
      <div className="outline-editor px-2">
        {/* The head's space holds the breadcrumbs over the backdrop; the title stands under it.
            Its colour is an ambient wash, not an identity readout: one tag colour is enough, and
            which one comes from the tag-colour owner. */}
        <PageBackdrop
          color={nodeTagColors(root)[0] ?? "var(--primary)"}
          node={root}
          className="pb-2"
        >
          <Breadcrumbs root={rootProp} />
        </PageBackdrop>
        <ZoomedRootHeader node={root} view={rootView?.key ?? null} />

        {rootRows}

        {takesRows(root, rootView?.key ?? null) && <CreateStrip parentId={rootNodeId} />}
        {/* One boundary, so what follows the rows appears once, in its place; it is this node's. */}
        <Suspense key={rootNodeId} fallback={null}>
          {/* GAP [[01M7ZKJGQ06YDE93NSCCP49VR0]] drawn beside ui.node-sections, not contributed to it */}
          {definition !== null && <SchemaSection nodeId={rootNodeId} kind={definition} />}
          <ReferencesSection nodeId={rootNodeId} />
        </Suspense>
        <NodeSections nodeId={rootNodeId} />
        {leads ? <OutlinePageKeys /> : null}
      </div>
    );
  }

  return (
    <div className="outline-editor px-2">
      <PageBackdrop color="var(--primary)">
        <Breadcrumbs root={rootProp} />
      </PageBackdrop>

      {rootRows}

      <CreateStrip parentId={WORKSPACE_ROOT_ID} />
      {leads ? <OutlinePageKeys /> : null}
    </div>
  );
}

/**
 * What editing an outline adds to the page once, however many outlines are
 * on screen: the selection keymap, undo and redo, the copy and cut of rows,
 * the node palette and Copy as…. The outline that leads renders it
 * (`useLeadsOutlines`).
 */
function OutlinePageKeys() {
  const nodePaletteOpen = useNodePaletteOpen();
  const setNodePaletteOpen = browserHost().setNodePaletteOpen;
  useSelectionKeymap();
  useUndoRedoKeymap();
  useRowCopy();
  return (
    <>
      <NodeCommandPalette open={nodePaletteOpen} onClose={() => setNodePaletteOpen(false)} />
      <CopyAsHost />
    </>
  );
}

/**
 * D19: Cmd/Ctrl+Z / Shift variants drive the action-level undo stack while
 * focus is outside a text editor; inside editors native text undo wins.
 */
function useUndoRedoKeymap(): void {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod || e.key.toLowerCase() !== "z") return;
      if (isTextEntry(e.target)) return;
      e.preventDefault();
      if (e.shiftKey) void browserHost().writes.redo();
      else void browserHost().writes.undo();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}
