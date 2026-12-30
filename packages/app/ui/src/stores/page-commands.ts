/**
 * What a command reads and drives of the page (`OutlineCommandApi`), read
 * now: the node the page stands at — the one the focused pane is shown for
 * (`paneSubjectAt`), so a node opened in a pane is the page's node as a zoom
 * is — the scope and the graph from the graph store, the rows and
 * the reveal from the projection the page stands in, the selection from its
 * editor, and the frame views from the UI kernel. Both palettes run commands
 * against it, so the context is built in one place (`pageCommandContext`),
 * and the node menu reads it through the page's host (`nodeCommands`).
 */
import { layoutPanes } from "@kb/views";
import {
  browserHost,
  currentContributions,
  providedFrameViews,
  RoutePoint,
  rowsAbout,
  toast,
  WORKSPACE_ROOT_ID,
  type CommandContext,
  type CommandTarget,
  type OutlineCommandApi,
  type PaletteSurface,
} from "@kb/ui-sdk";
import { paneSubjectAt } from "@/lib/pane-subject";
import { commandTargetNodeId, runCommand, viewTargetFrameId } from "@/lib/commands";
import { pageProjection, useGraphStore } from "@/stores/graph.store";
import { pageRows } from "@/stores/page";
import { useDebugFieldsStore } from "@/stores/debug-fields.store";
import { pageEditor } from "@/stores/page-editor";
import { usePrefsStore } from "@/stores/prefs.store";
import { useUiStore } from "@/stores/ui.store";
import { currentWorkspace } from "@/stores/workspace.store";

/** The node each pane is shown for, by the pane's id; one shown for the whole of kb has none. */
export function paneSubjects(): ReadonlyMap<string, string> {
  const routes = currentContributions(RoutePoint);
  const zoom = useGraphStore.getState().rootNodeId;
  return new Map(
    layoutPanes(currentWorkspace().layout).flatMap(({ id, path }) => {
      const subject = paneSubjectAt(routes, path, zoom);
      return subject === undefined || subject === WORKSPACE_ROOT_ID ? [] : [[id, subject]];
    }),
  );
}

export function pageCommandApi(): OutlineCommandApi {
  const graph = useGraphStore.getState();
  const paneSubjectId = paneSubjects().get(currentWorkspace().focused) ?? null;
  return {
    selectedNodeId: pageEditor().getState().selectedNodeId,
    paneSubjectId,
    rootNodeId: paneSubjectId ?? graph.rootNodeId,
    scopeRootId: graph.pageScope?.root ?? null,
    nodes: pageRows(),
    wireNodes: graph.wireNodes,
    jumpToNode: pageProjection().reveal,
    markTransient: pageEditor().getState().markTransient,
    zoomTo: graph.zoomTo,
    leaveScope: graph.leaveScope,
    frameViews: providedFrameViews,
  };
}

/**
 * The state a command runs against, read at the moment it is built: what it
 * is about (`target`), the page, the preferences, the shell's ui switches,
 * the debug fields, the workspace, and the palette it runs from. The
 * registry is a leaf module (`lib/` reads no store), so the stores reach it
 * through this.
 */
export function pageCommandContext(target: CommandTarget, palette: PaletteSurface): CommandContext {
  return {
    target,
    outline: pageCommandApi(),
    prefs: usePrefsStore.getState(),
    ui: useUiStore.getState(),
    debugFields: useDebugFieldsStore.getState(),
    workspace: currentWorkspace(),
    palette,
    writes: browserHost().writes,
  };
}

/**
 * What a command run from ⌘K or a key is about: the node `nodeId`, or the
 * page's own target when null (the selected row, else the zoomed node),
 * and the frame a view command edits.
 */
export function pageCommandTarget(nodeId: string | null = null): CommandTarget {
  const outline = pageCommandApi();
  const target = nodeId ?? commandTargetNodeId(outline);
  // The page's own target is the selection, every row of it, when it is one;
  // a node named is that node alone.
  const nodeIds =
    nodeId === null ? rowsAbout(target, pageEditor().getState().selectedNodeIds) : [nodeId];
  return { nodeId: target, frameId: viewTargetFrameId(outline), nodeIds };
}

/**
 * Run `command` from a key, about `nodeId` or the page's own target: as ⌘K
 * runs it, with no palette to close, and a picker step it would open told
 * as needing the node palette.
 */
export function runKeyCommand(command: string, nodeId: string | null): Promise<void> {
  return runCommand(
    command,
    pageCommandContext(pageCommandTarget(nodeId), {
      close: () => {},
      openStep: () => toast("That command needs the node palette"),
    }),
  );
}
