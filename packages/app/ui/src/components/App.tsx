import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { CaretLeftIcon, CaretRightIcon } from "@phosphor-icons/react";
import { describeChord } from "@kb/keybindings";
import { SYSTEM_IDS } from "@kb/model";
import {
  canGo,
  cn,
  currentKeymap,
  keyChordEvent,
  hasText,
  keyCallOf,
  landOnce,
  runKeyCall,
  subscribePath,
  subscribeUiKernel,
  type ToastAction,
  useRoute,
  ViewErrorBoundary,
  WorkspaceBoundary,
} from "@kb/ui-sdk";
import { SettingsTrigger } from "@/lib/settings-trigger";
import { SidebarToggle } from "@/components/sidebar/sidebar-toggle";
import { ThemeArt } from "@kb/appearance-kit";
import { fixturesForced, loadGraph } from "@/api/graph";
import { ensureLiveConnection } from "@/api/live";
import { ReloadChip } from "@/reload-chip";
import { CommandPalette, PaletteTrigger } from "@/components/palette/command-palette";
import { DockHost, DockToggles } from "@/docks";
import { Overlays } from "@/overlays";
import { Sidebar } from "@/components/sidebar/sidebar";
import { Workspace } from "@/components/layout/workspace";
import { PAGE_CONTEXT_ID } from "@kb/operations";
import { paletteOpening } from "@/lib/page-keys";
import { loadManifest, readManifest } from "@/lib/manifest";
import { startWorkspace } from "@/stores/workspace.store";
import { extensionsSettled, startUiPlugins } from "@/ui-plugins";
import { startOutlineLocation, useGraphStore } from "@/stores/graph.store";
import { pageCommandTarget, runKeyCommand } from "@/stores/page-commands";
import { pageEditor } from "@/stores/page-editor";
import { useSidebarToggle } from "@/stores/prefs.store";
import type { WsStatus } from "@/api/ws";
import { useUiStore } from "@/stores/ui.store";
import { useFollowMigrations } from "@/stores/migrations.store";
import { MigrationsNote } from "@/components/prefs/migrations-note";

// Every page is a route to a plugin's view, and the sidebar section that
// leads to it is a contribution too; the shell only frames whichever route
// owns the path.
startUiPlugins();

/** Total over `WsStatus`: every status has a dot, so the lookup cannot miss. */
const WS_DOT: Record<WsStatus, { className: string; label: string }> = {
  open: { className: "bg-success", label: "live" },
  connecting: { className: "bg-warning", label: "connecting" },
  closed: { className: "bg-destructive", label: "offline" },
  idle: { className: "bg-foreground/25", label: "idle" },
};

/** Where the loaded graph came from, in words: the kb server, or the bundled fixtures. */
const LOAD_SOURCE: Record<"api" | "fixtures", string> = {
  api: "the kb server",
  fixtures: "sample data",
};

/**
 * Connection state in one plain word. The revision, the load source and the
 * person the tab is verified as are diagnostics, not status: they live in
 * the tooltip, not in the header.
 */
function ConnectionDot() {
  const wsStatus = useUiStore((s) => s.wsStatus);
  const person = useUiStore((s) => s.person);
  const rev = useGraphStore((s) => s.rev);
  const loadSource = useGraphStore((s) => s.loadSource);
  const dot = WS_DOT[wsStatus];
  const source = loadSource === null ? "not loaded" : `from ${LOAD_SOURCE[loadSource]}`;
  const who = person ? ` · verified as ${person.name}` : "";
  return (
    <span
      className="flex items-center gap-1.5 text-label text-faint-foreground"
      title={`Connection: ${dot.label} · revision ${rev}, ${source}${who}`}
    >
      <span
        className={cn("kb-status-dot h-2 w-2 rounded-full", dot.className)}
        data-status={wsStatus}
      />
      {dot.label}
    </span>
  );
}

/**
 * A quiet note while the server watches the root's own extensions, so a
 * person developing one knows a save there is followed, and trusted again.
 */
function ExtensionWatchNote() {
  const folder = useUiStore((s) => s.extensionWatch);
  if (folder === null) return null;
  return (
    <span
      className="text-label text-faint-foreground"
      title={`kb follows edits under ${folder}; each save is a new digest to trust again`}
      data-extension-watch={folder}
    >
      watching {folder}
    </span>
  );
}

/** What a toast offers, while pressing it would still do that. */
function ToastOffer({ action, done }: { action: ToastAction; done: () => void }) {
  const stands = useSyncExternalStore(action.subscribe, action.stands);
  if (!stands) return null;
  return (
    <button
      type="button"
      data-toast-action="true"
      onClick={() => {
        done();
        action.run();
      }}
      className="shrink-0 border-l border-foreground/10 px-4 font-medium text-primary hover:bg-foreground/5"
    >
      {action.label}
    </button>
  );
}

function Toasts() {
  const toasts = useUiStore((s) => s.toasts);
  const dismiss = useUiStore((s) => s.dismissToast);
  if (toasts.length === 0) return null;
  return (
    <div className="fixed bottom-4 right-4 z-50 flex w-80 flex-col gap-2" aria-live="polite">
      {toasts.map((t) => (
        <div
          key={t.id}
          data-kind={t.kind}
          className={cn(
            "kb-toast flex rounded-md border bg-popover text-meta shadow-lifted",
            t.kind === "error"
              ? "kb-alert-enter border-destructive/40 text-destructive"
              : "kb-surface-enter border-foreground/10 text-popover-foreground",
          )}
        >
          <button
            type="button"
            onClick={() => dismiss(t.id)}
            aria-label={`Dismiss notification: ${t.text}`}
            className={cn(
              "flex min-w-0 flex-1 items-start gap-2 px-3 py-2 text-left",
              t.action !== undefined && "min-h-11 items-center",
            )}
          >
            <span className={cn("min-w-0 flex-1", t.action !== undefined && "line-clamp-2")}>
              {t.text}
            </span>
            {t.count > 1 ? (
              <span className="shrink-0 tabular-nums" aria-label={`${t.count} times`}>
                ×{t.count}
              </span>
            ) : null}
          </button>
          {t.action === undefined ? null : (
            <ToastOffer action={t.action} done={() => dismiss(t.id)} />
          )}
        </div>
      ))}
    </div>
  );
}

const MAIN_ID = "kb-main";

/**
 * The first stop for Tab: past the sidebar straight to the page. It moves
 * focus without writing a `#fragment` into the URL, which the router owns.
 */
function SkipLink() {
  return (
    <a
      href={`#${MAIN_ID}`}
      className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-50 focus:rounded-md focus:bg-popover focus:px-3 focus:py-1.5 focus:text-ui focus:text-popover-foreground focus:shadow-overlay"
      onClick={(e) => {
        e.preventDefault();
        document.getElementById(MAIN_ID)?.focus();
      }}
    >
      Skip to content
    </a>
  );
}

function SharedChrome() {
  const globalPaletteOpen = useUiStore((s) => s.globalPaletteOpen);
  const setGlobalPaletteOpen = useUiStore((s) => s.setGlobalPaletteOpen);
  return (
    <>
      <Overlays />
      <CommandPalette open={globalPaletteOpen} onClose={() => setGlobalPaletteOpen(false)} />
      <Toasts />
      <ReloadChip />
    </>
  );
}

const HISTORY_BUTTONS = {
  back: { command: SYSTEM_IDS.cmdGoBack, label: "Back", Icon: CaretLeftIcon },
  forward: { command: SYSTEM_IDS.cmdGoForward, label: "Forward", Icon: CaretRightIcon },
} as const;

function HistoryButton({ direction }: { direction: keyof typeof HISTORY_BUTTONS }) {
  const { command, label, Icon } = HISTORY_BUTTONS[direction];
  const enabled = useSyncExternalStore(
    subscribePath,
    () => canGo()[direction],
    () => false,
  );
  const keys = useSyncExternalStore(
    subscribeUiKernel,
    () =>
      currentKeymap(PAGE_CONTEXT_ID)
        .held.filter(({ value: { run } }) => "command" in run && run.command === command)
        .map(({ value: { chord } }) => describeChord(chord))
        .join(" / "),
    () => "",
  );
  return (
    <button
      type="button"
      aria-label={label}
      title={hasText(keys) ? `${label} (${keys})` : label}
      disabled={!enabled}
      className="flex h-6 w-6 items-center justify-center rounded-md text-foreground/60 enabled:hover:bg-foreground/5 enabled:hover:text-foreground/80 disabled:opacity-40"
      onClick={() => void runKeyCommand(command, null)}
    >
      <Icon size={15} />
    </button>
  );
}

/** The workspace header shared by every page. */
function WorkspaceHeader({ status }: { status: "loading" | "ready" | "error" }) {
  const setGlobalPaletteOpen = useUiStore((s) => s.setGlobalPaletteOpen);
  const sidebar = useSidebarToggle();
  // The header is on every page, so it keeps the one reading of the migrations current.
  useFollowMigrations();

  return (
    <header className="kb-chrome flex h-11 shrink-0 items-center gap-3 border-b border-foreground/[0.06] px-4">
      <div className="flex items-center gap-1">
        <SidebarToggle {...sidebar} />
        <HistoryButton direction="back" />
        <HistoryButton direction="forward" />
      </div>
      <h1 className="kb-display text-ui font-medium text-muted-foreground">kb</h1>
      {status === "loading" ? (
        <span className="text-label text-faint-foreground">loading…</span>
      ) : null}
      <ConnectionDot />
      <ExtensionWatchNote />
      <MigrationsNote />
      <div className="flex-1" />
      <PaletteTrigger onOpen={() => setGlobalPaletteOpen(true)} />
      <DockToggles />
      <SettingsTrigger />
    </header>
  );
}

function LoadError({ error, onRetry }: { error: string | null; onRetry: () => void }) {
  return (
    <div className="mx-auto flex max-w-md flex-col gap-3 p-6" role="alert">
      <div>
        <h2 className="kb-text font-medium text-foreground/80">Couldn’t load your workspace</h2>
        <p className="mt-1 text-ui text-foreground/50">
          Check that kb is running, then try again. Your local data has not been changed.
        </p>
      </div>
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={onRetry}
          className="rounded-md bg-primary px-3 py-1.5 text-meta font-medium text-primary-foreground hover:opacity-90"
        >
          Try again
        </button>
        {hasText(error) ? (
          <details className="text-meta text-foreground/45">
            <summary className="cursor-pointer">Technical details</summary>
            <pre className="mt-1 max-w-sm overflow-auto whitespace-pre-wrap text-destructive/80">
              {error}
            </pre>
          </details>
        ) : null}
      </div>
    </div>
  );
}

export function App() {
  const hydrateFromWire = useGraphStore((s) => s.hydrateFromWire);
  const setGlobalPaletteOpen = useUiStore((s) => s.setGlobalPaletteOpen);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState<string | null>(null);
  const route = useRoute();

  // The URL names the focused pane: a navigation moves it.
  useEffect(() => startWorkspace(), []);
  useEffect(() => startOutlineLocation(), []);

  const reload = useCallback(async () => {
    setStatus("loading");
    setError(null);
    try {
      // The page follows the server: it asks which extensions and views the
      // server loaded beside the graph, so the two round trips overlap, and
      // follows the answer only once the graph came from that server. It
      // opens the workspace only once their plugins are in, so a layout never
      // shows one of their views as unavailable on the way. Offline, the page
      // is its own server: its own reading is already in, and the read asked
      // beside the graph is dropped unheard. A page built on its fixtures
      // asks no server at all.
      const manifest = fixturesForced() ? null : readManifest();
      const { snapshot, source } = await loadGraph();
      hydrateFromWire(snapshot.nodes, snapshot.rev, source, snapshot.virtual);
      if (source === "api" && manifest !== null) {
        await loadManifest(manifest);
        await extensionsSettled();
      }
      ensureLiveConnection();
      // Where a page that loads at the root opens is the landing role's
      // answer, asked once per page load, now that the graph and the
      // families' plugins are in (DESIGN.md → Provider roles). The
      // workspace is drawn only once it settles, so a page that lands
      // elsewhere never shows the root on the way.
      await landOnce();
      setStatus("ready");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setStatus("error");
    }
  }, [hydrateFromWire]);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    const openPalette = () => {
      const o = pageEditor().getState();
      const rowAnchored = o.activeNodeId !== null || o.selectedNodeId !== null;
      if (paletteOpening(rowAnchored) === "node-palette") {
        // An edited row is demoted to selected, so the palette anchors on it.
        if (o.activeNodeId !== null && o.activeInstanceKey !== null) {
          o.selectNode(o.activeNodeId, o.activeInstanceKey);
        }
        useUiStore.getState().setNodePaletteOpen(true);
        return;
      }
      setGlobalPaletteOpen(!useUiStore.getState().globalPaletteOpen);
    };
    // The page's own keys (`core.page`): offered every key first, so captured.
    const handler = (e: KeyboardEvent) => {
      const binding = currentKeymap(PAGE_CONTEXT_ID).resolve(keyChordEvent(e));
      if (binding === undefined) return;
      e.preventDefault();
      const { run } = binding.value;
      if ("intent" in run) {
        if (run.intent === "palette") openPalette();
        return;
      }
      const call = keyCallOf(run, pageCommandTarget().nodeId);
      if (call !== null) void runKeyCall(call);
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [setGlobalPaletteOpen]);

  return (
    <div className="relative isolate flex h-full min-h-0 overflow-hidden">
      {/* Under everything the shell draws: the design system's art (Themes). */}
      <div className="absolute inset-0 -z-10">
        <ThemeArt plane="ground" />
      </div>
      <SkipLink />
      <ViewErrorBoundary title="Sidebar crashed" resetKey="sidebar">
        <Sidebar />
      </ViewErrorBoundary>
      <div
        id={MAIN_ID}
        tabIndex={-1}
        className="relative flex min-h-0 min-w-0 flex-1 flex-col outline-none"
      >
        {/* The shell's: every page is drawn under it, whatever its frame. */}
        <WorkspaceHeader status={status} />
        <WorkspaceBoundary
          pending={status === "loading"}
          title={route?.pendingTitle ?? "Opening your workspace…"}
        >
          {status === "error" ? (
            <LoadError error={error} onRetry={() => void reload()} />
          ) : (
            <Workspace />
          )}
        </WorkspaceBoundary>
        <SharedChrome />
      </div>
      <ViewErrorBoundary title="Dock crashed" resetKey="dock">
        <DockHost />
      </ViewErrorBoundary>
      {/* Over everything: the art's passing gestures, empty at rest. A gesture
       * is all motion, so reduced motion draws none: a cut, never a flash
       * (`.kb-veil`, which also hears the motion mode and `pageWipe`). */}
      <div className="kb-veil pointer-events-none absolute inset-0 z-40">
        <ThemeArt plane="veil" />
      </div>
    </div>
  );
}
