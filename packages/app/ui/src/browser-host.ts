/**
 * The page's `BrowserHost` (DESIGN-UI.md → Extension UI halves), bound to the
 * shell's stores, write path, invoke path and sandbox host. A built-in plugin
 * provides it to the UI kernel. Feature plugins inject it, so they apply only
 * once it is there, and they reach the shell through it alone.
 */
import { BUNDLED_RULES, BUNDLED_TEXT_FORMATS } from "@kb/bundled";
import { coreExtension } from "@kb/operations";
import { familyTags, replacesWithoutApproval } from "@kb/contracts";
import { definePlugin, rootPluginName } from "@kb/plugin";
import { dropEmptyRow, mutations } from "@/actions/mutations";
import { listNodeCommands } from "@/lib/commands";
import { servedManifest, subscribeManifest } from "@/lib/manifest";
import { pageCatalog } from "@/lib/view-catalog";
import { BrowserHostService, type BrowserHost } from "@kb/ui-sdk";
import { hostSandboxFrame, invokeAsScript, isTrusted, setTrusted } from "@/lib/sandbox-host";
import { servedModules } from "@/served-modules";
import { invoke } from "@/session/runtime";
import { reachedState, useGraphStore } from "@/stores/graph.store";
import { pageRows, subscribePage } from "@/stores/page";
import { useDebugFieldsStore } from "@/stores/debug-fields.store";
import { useDesignSystemStore } from "@/stores/design-system.store";
import { pageCommandContext, runKeyCommand } from "@/stores/page-commands";
import { pageEditor } from "@/stores/page-editor";
import { appearanceIn, usePrefsStore } from "@/stores/prefs.store";
import { nodeTextPort } from "@/stores/node-text-port";
import { refLookIn } from "@/stores/ref-look";
import { paneScreenPort } from "@/stores/screen.store";
import { serverReading } from "@/stores/server-reading";
import { useUiStore } from "@/stores/ui.store";
import { currentWorkspace, useWorkspaceStore } from "@/stores/workspace.store";

/**
 * The stores the host's reads answer from, beside the page itself (its graph,
 * projection and editor, `subscribePage`).
 */
const SOURCES = [usePrefsStore, useDesignSystemStore, useUiStore, useDebugFieldsStore] as const;

/**
 * Whether `owner` may replace what another holds: by its family's origin in
 * the server's report. A page half is loaded only under its row's name, and
 * a child plugin is named under its parent's, so a family the report does
 * not name is the page's own build. With no server, every family is.
 */
export function replacementApproved(owner: string): boolean {
  const family = rootPluginName(owner);
  const row = servedManifest()?.extensions.find(({ name }) => name === family);
  return row === undefined || replacesWithoutApproval(row.origin);
}

const host: BrowserHost = {
  textFormats: BUNDLED_TEXT_FORMATS,
  rules: BUNDLED_RULES,
  // A node text port is what the shell binds its own text hosts through, so
  // the host is that port, listened to over every store its reads answer from.
  ...nodeTextPort,
  subscribe: (listener) => {
    const unsubscribes = [
      subscribePage(listener),
      ...SOURCES.map((store) => store.subscribe(listener)),
      // Of the workspace a read answers only which pane is focused, not its sizes.
      useWorkspaceStore.subscribe((now, was) => {
        if (now.focused !== was.focused) listener();
      }),
    ];
    return () => {
      for (const unsubscribe of unsubscribes) unsubscribe();
    };
  },
  node: (id) => pageRows().get(id),
  isActive: (nodeId, instanceKey) => {
    const { activeNodeId, activeInstanceKey } = pageEditor().getState();
    return activeNodeId === nodeId && activeInstanceKey === instanceKey;
  },
  editing: () => pageEditor().getState().activeNodeId !== null,
  events: () => useUiStore.getState().events,
  isSelected: (nodeId, instanceKey) => {
    const { selectedNodeId, selectedInstanceKey } = pageEditor().getState();
    return selectedNodeId === nodeId && selectedInstanceKey === instanceKey;
  },
  isOpen: (instanceKey) => pageEditor().getState().isOpen(instanceKey),
  toggleCollapse: (instanceKey) => pageEditor().getState().toggleCollapse(instanceKey),
  wireNodes: () => useGraphStore.getState().wireNodes,
  appearance: () => appearanceIn(useDesignSystemStore.getState(), usePrefsStore.getState()),
  prefs: () => usePrefsStore.getState(),
  refLook: () => refLookIn(useGraphStore.getState()),
  zoomTo: (id) => useGraphStore.getState().zoomTo(id),
  zoomHome: () => useGraphStore.getState().zoomHome(),
  graph: {
    state: () => useGraphStore.getState(),
    setScope: (scope) => useGraphStore.getState().setScope(scope),
    leaveScope: () => useGraphStore.getState().leaveScope(),
    subscribe: (listener) => useGraphStore.subscribe(listener),
    reach: (id) => useGraphStore.getState().reach(id),
    reached: reachedState,
    drop: (id, madeWith) => {
      void dropEmptyRow(id, madeWith).then((gone) => {
        if (gone !== null) useGraphStore.getState().forgetNode(id);
      });
    },
  },
  debugFields: {
    ids: () => useDebugFieldsStore.getState().ids,
    toggle: (nodeId) => useDebugFieldsStore.getState().toggle(nodeId),
  },
  viewToolbars: {
    chosen: () => useUiStore.getState().viewToolbars,
    show: (frameId, shown) => useUiStore.getState().showViewToolbar(frameId, shown),
  },
  nodePaletteOpen: () => useUiStore.getState().nodePaletteOpen,
  nodePaletteStep: () => useUiStore.getState().nodePaletteStep,
  nodeCommands: (target, palette) => listNodeCommands(pageCommandContext(target, palette)),
  activateNode: (nodeId, cursorPos, instanceKey) =>
    pageEditor().getState().activateNode(nodeId, cursorPos, instanceKey),
  expandAncestors: (...nodeIds) =>
    pageEditor()
      .getState()
      .expandAncestors(...nodeIds),
  focusedPane: () => currentWorkspace().focused,
  navigatePane: (pane, path) => useWorkspaceStore.getState().navigatePane(pane, path),
  viewCatalog: pageCatalog,
  replacementApproved,
  writes: mutations,
  askPurge: (ids) => useUiStore.getState().askPurge(ids),
  invoke,
  runCommand: runKeyCommand,
  subscribeManifest,
  serverReading,
  actions: () => servedManifest()?.actions ?? null,
  servedModules,
  screen: paneScreenPort,
  sandbox: { hostFrame: hostSandboxFrame, invokeAsScript, isTrusted, setTrusted },
};

export const browserHostUiPlugin = definePlugin({
  name: "host",
  tags: familyTags(coreExtension, "ui"),
  apply: (ctx) => ctx.provide(BrowserHostService, host),
});
