import { type ReactNode, useEffect, useMemo } from "react";
import { ClockCounterClockwiseIcon, PushPinIcon } from "@phosphor-icons/react";
import { OutlineColumn } from "./outline-column";
import { useOutlineScreen } from "./use-outline-screen";
import { HomeView, type OutlineParams, nodePath } from "@kb/views";
import {
  browserHost,
  currentContributions,
  commandKey,
  followToPage,
  listPinnedNavItems,
  type MatchedRoute,
  OpenNodeContext,
  paramsOf,
  recordRecent,
  refNameIn,
  SidebarRow,
  SidebarSection,
  SidebarSectionPoint,
  trashedOf,
  usePageGraph,
  usePane,
  useRecent,
  useSchema,
  ViewErrorBoundary,
  type ViewProps,
  WORKSPACE_ROOT_ID,
} from "@kb/ui-sdk";
import { SYSTEM_IDS } from "@kb/model";

/** Open node `id` as the page, the keyboard with it. */
function openPage(id: string): void {
  browserHost().zoomTo(id);
  followToPage();
}

/** Whether a section of the sidebar is the way to `id`. */
const hasOwnRow = (id: string): boolean =>
  currentContributions(SidebarSectionPoint).some(({ value }) => value.node === id);

/**
 * Record `id` in Recent while an outline stands at it: not at the home
 * (`homeId`) or another node that has its own row in the sidebar, and not at
 * a node the graph does not hold.
 */
function useRecordRecent(id: string, homeId: string): void {
  const holds = useSchema().has(id);
  // Once per arrival: the graph moving under the page is no visit.
  useEffect(() => {
    if (id === homeId || id === WORKSPACE_ROOT_ID || hasOwnRow(id) || !holds) return;
    const schema = browserHost().schema();
    recordRecent(id, (other) => schema.has(other));
  }, [id, homeId, holds]);
}

/**
 * The outline: at its `root` when it has one (a node opened in a pane), else
 * at the page's zoom. A rooted outline opens a node by moving its pane to it;
 * the zoomed one zooms, which pushes the zoom's location (`/outline/<id>`).
 * The page has one zoom, which follows the focused pane's location, so two
 * panes at outline locations show the same node. GAP [[01M411FP5AGQ4VB5SGJWCJAN66]]
 */
export function OutlineSurface({ params }: ViewProps<OutlineParams>) {
  const zoomRoot = usePageGraph((s) => s.rootNodeId);
  const homeRoot = usePageGraph((s) => s.homeRootId);
  const { root } = params;
  useRecordRecent(root ?? zoomRoot, homeRoot);
  const pane = usePane();
  const navigatePane = browserHost().navigatePane;
  const open = useMemo(
    () => (root === undefined ? null : (id: string) => navigatePane(pane, nodePath(id))),
    [root, pane, navigatePane],
  );
  useOutlineScreen(root);
  return (
    <OpenNodeContext.Provider value={open}>
      <ViewErrorBoundary title="Outline crashed" resetKey={root ?? zoomRoot}>
        <OutlineColumn root={root} />
      </ViewErrorBoundary>
    </OpenNodeContext.Provider>
  );
}

/** What a section with no rows says, once the graph has loaded: until then no one knows it has none. */
function NoRows({ children }: { readonly children: ReactNode }) {
  const loaded = usePageGraph((s) => s.index !== null);
  return loaded ? <p className="px-2 py-1 text-label text-faint-foreground">{children}</p> : null;
}

/** Pinned: what the person pinned, in the whole graph, whatever scope the page shows. */
export function PinnedSection({ route }: { readonly route: MatchedRoute | null }) {
  const schema = useSchema();
  const rootNodeId = usePageGraph((s) => s.rootNodeId);
  const pinned = useMemo(() => listPinnedNavItems(schema), [schema]);
  // The pinned are zoom targets: one is active while the page stands at it.
  const onOutline = paramsOf(route, HomeView) !== null;
  return (
    <SidebarSection title="Pinned">
      {pinned.length === 0 ? (
        <NoRows>Pin nodes with {commandKey("K")}</NoRows>
      ) : (
        pinned.map((f) => (
          <SidebarRow
            key={f.id}
            label={f.label}
            state={f.state}
            icon={<PushPinIcon size={14} />}
            active={onOutline && rootNodeId === f.id}
            // With no node to open, the list, where the pin is taken out.
            onClick={() => openPage(f.state === "gone" ? SYSTEM_IDS.pinnedRoot : f.id)}
          />
        ))
      )}
    </SidebarSection>
  );
}

/**
 * Recent: the nodes an outline last stood at, newest first, each a zoom
 * target as a pinned node is; an id the graph no longer holds is not drawn,
 * nor one in Trash (DESIGN-UI.md → Node-scoped commands, "Recent is screen state").
 */
export function RecentSection({ route }: { readonly route: MatchedRoute | null }) {
  const recent = useRecent();
  const schema = useSchema();
  const rootNodeId = usePageGraph((s) => s.rootNodeId);
  const onOutline = paramsOf(route, HomeView) !== null;
  const trashed = trashedOf(schema);
  const rows = recent.flatMap((id) => {
    if (!schema.has(id) || trashed.has(id)) return [];
    return [{ id, label: refNameIn(schema, id) }];
  });
  return (
    <SidebarSection title="Recent">
      {rows.length === 0 ? (
        <NoRows>Nodes you open show here</NoRows>
      ) : (
        rows.map((row) => (
          <SidebarRow
            key={row.id}
            label={row.label}
            icon={<ClockCounterClockwiseIcon size={14} />}
            active={onOutline && rootNodeId === row.id}
            onClick={() => openPage(row.id)}
          />
        ))
      )}
    </SidebarSection>
  );
}
