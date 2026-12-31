import { useCallback, useContext, useEffect } from "react";
import {
  browserHost,
  deferred,
  lazy,
  LazyPart,
  nodeTagColors,
  OpenNodeContext,
  type OutlineNode,
  rowName,
  schemaOf,
  schemaZoomKind,
  useFrameView,
  useNodePaletteOpen,
  usePageGraph,
  useSlotChain,
  WORKSPACE_ROOT_ID,
} from "@kb/ui-sdk";
import { PageBackdrop } from "@kb/appearance-kit";
import { isQueryNode } from "@kb/model";
import { projectsRows, type FrameViewKey } from "@kb/views";
import { leaveOutlinePage, useOutlineNode } from "./outline.store";
import { createLastChild } from "./editing-writes";
import { Breadcrumbs } from "./breadcrumbs";
import { FrameViewSlot } from "./frame-view-slot";
import { NodeBlock } from "./node-block";
import { ViewToolbar } from "./view-toolbar";
import { QueryResultsSection } from "./query-results";
import { NodeCommandPalette } from "./node-command-palette";
import { NodeSections } from "./node-sections";
import { PageSections } from "./page-sections";
import { ZoomedRootHeader } from "./zoomed-root-header";
import { useSelectionKeymap } from "./use-selection-keymap";
import { CopyAsHost } from "./copy-as";
import { useRowCopy } from "./row-copy";
import { TextKeys } from "./text-keys";
import { setOutlineHost } from "./outline-hosts";
import { useLeadsOutlines, useOutlineHost, useUndoRedoKeymap } from "./outline-host";
import { takesRows } from "./takes-rows";
import { GhostRow } from "./ghost-row";
import { useLayoutPage, endLayout } from "./row-layout-session";
import { PreviewContext } from "./layout-preview";
import { RowTree } from "./row-tree";

const LayoutEditor = deferred(async () => (await import("./row-layout-editor")).default);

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
 * Its toolbar stands over the rows and not among them, so it stays, and keeps
 * the keyboard, as another view is chosen on it.
 */
function RootRows({ root, view }: { root: OutlineNode; view: FrameViewKey | null }) {
  const schema = usePageGraph(schemaOf);
  const label = root.id === WORKSPACE_ROOT_ID ? "Home" : rowName(root, schema);
  if (isQueryNode(root)) {
    return (
      <QueryResultsSection
        nodeId={root.id}
        depth={-1}
        view={view}
        treeLabel={label}
        renderNode={(row) => <NodeBlock key={row.instanceKey} {...row} />}
      />
    );
  }
  const rows = <FrameViewSlot frameId={root.id} depth={0} />;
  return (
    <>
      <ViewToolbar frameId={root.id} depth={0} />
      {/* A table's or a board's cells are its own to walk; rows are a tree. */}
      {projectsRows(view) ? (
        rows
      ) : (
        <RowTree label={label} empty={root.children.length === 0}>
          {rows}
        </RowTree>
      )}
    </>
  );
}

/**
 * The ghost row under a page's rows, which adds one at the end. On a page
 * with no rows yet it is the first row's place, and is drawn at rest. The
 * page's background is not a create target, only the row is (F14), and its
 * handler is its own, with no guard (F1). For a finger it is as tall to hit
 * as a finger needs, reaching down into the page's space, and drawn as the
 * one row it is.
 */
function CreateStrip({ parentId }: { readonly parentId: string }) {
  const empty = useOutlineNode(parentId)?.children.length === 0;
  const create = useCallback(() => void createLastChild(parentId), [parentId]);
  return (
    <GhostRow
      depth={0}
      label="New node"
      atRest={empty}
      onAdd={create}
      className="pointer-coarse:pb-[calc(2.75rem-var(--kb-row-h))]"
      data-create-child-zone={parentId}
      data-create-empty={empty || undefined}
    />
  );
}

/** While arranging a definition, show the rows that use it above
 * the definition's own settings. */
function sectionsOf(root: OutlineNode, arranging: boolean) {
  const kind = schemaZoomKind(root);
  // Tag contributions (including Template) follow the fields in SchemaSection.
  const contributions = kind !== "tag" && <NodeSections nodeId={root.id} />;
  if (!kind) return { contributions };
  const instances = <SchemaSection nodeId={root.id} kind={kind} arranging={arranging} />;
  return arranging
    ? { first: <LazyPart>{instances}</LazyPart>, contributions }
    : { after: instances, contributions };
}

/**
 * Home (`__kb_root__`) is a virtual node with empty props — view.mode cannot
 * persist there, so home always renders the list of forest roots. Projected
 * views are available on zoomed/nested frames via ViewControl.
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
  // Before the host is told of its next page: the one it leaves is still its own.
  useEffect(() => () => leaveOutlinePage(host, rootProp), [host, rootProp]);
  useEffect(() => {
    setOutlineHost(host, { root: rootProp ?? null, chain: slotChain, open });
    return () => setOutlineHost(host, null);
  }, [host, rootProp, slotChain, open]);
  const leads = useLeadsOutlines();
  const { active, session } = useLayoutPage(host);

  if (!root) {
    return (
      <div
        className="px-2 py-8 text-ui text-faint-foreground"
        role="status"
        aria-live="polite"
        aria-busy="true"
      >
        Loading outline…
      </div>
    );
  }

  const sections = sectionsOf(root, session !== null);
  const rootRows = <RootRows root={root} view={rootView?.key ?? null} />;

  return (
    <div className="outline-editor px-2 pb-(--kb-under-keys,0px)">
      {session && <LayoutEditor field={session.field} tags={session.tags} onClose={endLayout} />}
      <PreviewContext.Provider value={session}>
        {/* While arranging, the rows only show the result. The example row is what
            changes it. Words turned inline by After keep their full line box, so they stay still. */}
        <div
          data-outline-page=""
          inert={session !== null}
          className="peer-data-[arrange]:[&_.kb-text-row.inline]:inline-block peer-data-[arrange]:[&_.kb-text-row.inline]:align-top peer-data-[width=phone]:@container peer-data-[width=phone]:mx-auto peer-data-[width=phone]:max-w-sm"
        >
          {sections.first}
          {rootNodeId !== WORKSPACE_ROOT_ID ? (
            <PageBackdrop
              color={nodeTagColors(root)[0] ?? "var(--primary)"}
              node={root}
              className="pb-2"
              head={<Breadcrumbs root={rootProp} />}
            >
              <ZoomedRootHeader node={root} view={rootView?.key ?? null} />

              {rootRows}

              {takesRows(root, rootView?.key ?? null) && <CreateStrip parentId={rootNodeId} />}
              <PageSections>
                {/* One boundary, so what follows the rows appears once, in its place; it is this node's. */}
                <LazyPart key={rootNodeId}>
                  {/* GAP [[01M7ZKJGQ06YDE93NSCCP49VR0]] drawn beside ui.node-sections, not contributed to it */}
                  {sections.after}
                  <ReferencesSection nodeId={rootNodeId} />
                </LazyPart>
                {sections.contributions}
              </PageSections>
            </PageBackdrop>
          ) : (
            <PageBackdrop color="var(--primary)" head={<Breadcrumbs root={rootProp} />}>
              {rootRows}

              <CreateStrip parentId={WORKSPACE_ROOT_ID} />
            </PageBackdrop>
          )}
        </div>
      </PreviewContext.Provider>
      {leads && !active ? <OutlinePageKeys /> : null}
    </div>
  );
}
/**
 * What editing an outline adds to the page once, however many outlines are
 * on screen: the selection keymap, undo and redo, the copy and cut of rows,
 * the node palette, Copy as… and a phone's keys. The outline that leads renders it
 * (`useLeadsOutlines`).
 */
function OutlinePageKeys() {
  const nodePaletteOpen = useNodePaletteOpen();
  const setNodePaletteOpen = browserHost().setNodePaletteOpen;
  useSelectionKeymap();
  useUndoRedoKeymap(window, browserHost().writes);
  useRowCopy();
  return (
    <>
      {nodePaletteOpen ? <NodeCommandPalette onClose={() => setNodePaletteOpen(false)} /> : null}
      <CopyAsHost />
      <TextKeys />
    </>
  );
}
