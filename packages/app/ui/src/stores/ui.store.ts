import { create } from "zustand";
import type { Person } from "@kb/contracts";
import type { WsStatus } from "@/api/ws";
import {
  QUIET_ACTIVITY,
  setToastSink,
  type PageEvents,
  type ReloadState,
  type HeldText,
  type ToastAction,
} from "@kb/ui-sdk";

export interface Toast {
  id: number;
  kind: "error" | "info";
  text: string;
  /** How many times this same message arrived while it was on screen. */
  count: number;
  /** What it offers to do: the latest arrival's. */
  action?: ToastAction | undefined;
}

/** At most this many toasts that leave by themselves show at once; the oldest yields. */
export const TOAST_LIMIT = 3;
const TOAST_MS = 6000;

/**
 * The toast list after `incoming` arrives. A message already on screen is not
 * stacked a second time: it moves to the newest slot with its count raised
 * (and a fresh id, so its timer restarts). The list keeps every toast that
 * holds words (`ToastAction.holds`, `withHeld`), and the newest `TOAST_LIMIT`
 * of the rest.
 */
export function withToast(toasts: readonly Toast[], incoming: Omit<Toast, "count">): Toast[] {
  const held = incoming.action?.holds;
  if (held !== undefined) return withHeld(toasts, incoming, held);
  const same = (t: Toast) =>
    t.kind === incoming.kind && t.action?.holds === undefined && t.text === incoming.text;
  const count = (toasts.find(same)?.count ?? 0) + 1;
  const all = [...toasts.filter((t) => !same(t)), { ...incoming, count }];
  const passing = new Set(all.filter((t) => t.action?.holds === undefined).slice(-TOAST_LIMIT));
  return all.filter((t) => t.action?.holds !== undefined || passing.has(t));
}

/**
 * The list after `incoming`, which holds `held`, arrives. It takes the place of
 * the toasts of the same thing of the node whose words it has, or of the same
 * document, which holds all the ones before it did. When one of them has all
 * of its words and more, offers those: the page may say a row was deleted from
 * the text it went back to, after the server refused what was typed since.
 */
function withHeld(
  toasts: readonly Toast[],
  incoming: Omit<Toast, "count">,
  { of, what, text }: HeldText,
): Toast[] {
  const heldBy = ({ action }: Toast) =>
    action?.holds?.of === of && action.holds.what === what ? action.holds.text : null;
  const whole = what === "Document";
  const fuller = whole ? undefined : toasts.find((t) => heldBy(t)?.includes(text) === true);
  const words = fuller?.action?.holds?.text ?? text;
  const stay = toasts.filter((t) => {
    const theirs = heldBy(t);
    return theirs === null || !(whole || words.includes(theirs));
  });
  return [...stay, { ...incoming, action: fuller?.action ?? incoming.action, count: 1 }];
}

/** Whether a toast on screen holds what nothing else still has, which a page that goes would lose. */
export function toastHolds(): boolean {
  return useUiStore.getState().toasts.some((t) => t.action?.holds !== undefined);
}

interface UiState {
  wsStatus: WsStatus;
  /**
   * Who the server takes this tab's connection to be: the person, nobody
   * (`null`), or not told yet (`undefined`).
   */
  person: Person | null | undefined;
  /**
   * The folder of the root's own extensions the server watches, as it last
   * told this tab's connection, or null: it does not, or no connection is
   * open (DESIGN-UI.md → Panes and layouts).
   */
  extensionWatch: string | null;
  toasts: Toast[];
  /**
   * Where a reload into a newer build stands, which the reload chip says:
   * this tab needs one only when the server speaks another wire protocol or
   * a chunk it asks for is gone (`@kb/ui-sdk` → `lib/stale-build`).
   */
  reload: ReloadState;
  /**
   * The sidebar floating over a narrow viewport. Transient, like a popover:
   * the docked sidebar's open state is a device preference (`sidebarOpen`),
   * and a narrow screen never inherits it.
   */
  sidebarOverlayOpen: boolean;
  globalPaletteOpen: boolean;
  /** What ⌘K opened with typed: the words another palette handed over, or "". */
  globalPaletteQuery: string;
  nodePaletteOpen: boolean;
  /** The picker step the node palette opened at (`PaletteStepPoint`), or null for its commands. */
  nodePaletteStep: string | null;
  /** What in Trash the person is asked about deleting for good; null while they are not. */
  purgeAsked: readonly string[] | null;
  /** The view toolbars a person showed (true) or hid (false) this session, by frame id. */
  viewToolbars: Readonly<Record<string, boolean>>;
  /**
   * The dock open at the workspace's right edge (`DockPoint`), by its
   * contribution id; null when none is. One at a time, and transient.
   */
  openDock: string | null;

  setWsStatus: (status: WsStatus) => void;
  setPerson: (person: Person | null) => void;
  setExtensionWatch: (folder: string | null) => void;
  setReload: (state: ReloadState) => void;
  setSidebarOverlayOpen: (open: boolean) => void;
  setGlobalPaletteOpen: (open: boolean, query?: string) => void;
  setNodePaletteOpen: (open: boolean, step?: string) => void;
  askPurge: (ids: readonly string[] | null) => void;
  showViewToolbar: (frameId: string, shown: boolean) => void;
  setOpenDock: (dock: string | null) => void;
  /**
   * What has happened on the page, counted (`BrowserHost.events`). An error
   * is counted where every error the owner is told of passes: `pushToast`.
   */
  events: PageEvents;
  /** Count one change from elsewhere shown, or one turn the agent finished. */
  noteEvent: (event: "arrivals" | "turns") => void;
  pushToast: (kind: Toast["kind"], text: string, action?: ToastAction) => void;
  dismissToast: (id: number) => void;
}

const NO_EVENTS: PageEvents = {
  arrivals: QUIET_ACTIVITY.arrivals,
  errors: QUIET_ACTIVITY.errors,
  turns: QUIET_ACTIVITY.turns,
};

let toastSeq = 0;

export const useUiStore = create<UiState>((set) => ({
  wsStatus: "idle",
  person: undefined,
  extensionWatch: null,
  toasts: [],
  reload: "none",
  sidebarOverlayOpen: false,
  globalPaletteOpen: false,
  globalPaletteQuery: "",
  nodePaletteOpen: false,
  nodePaletteStep: null,
  purgeAsked: null,
  viewToolbars: {},
  openDock: null,
  events: NO_EVENTS,

  // Whose a connection is, and what its server watches, it is told after it
  // opens; a closed one is no one's yet, and watches nothing.
  setWsStatus: (wsStatus) =>
    set(wsStatus === "open" ? { wsStatus } : { wsStatus, person: undefined, extensionWatch: null }),
  setPerson: (person) => set({ person }),
  setExtensionWatch: (extensionWatch) => set({ extensionWatch }),
  setReload: (reload) => set({ reload }),
  setSidebarOverlayOpen: (sidebarOverlayOpen) => set({ sidebarOverlayOpen }),
  setGlobalPaletteOpen: (globalPaletteOpen, query = "") =>
    set((s) => ({
      globalPaletteOpen,
      globalPaletteQuery: globalPaletteOpen ? query : "",
      nodePaletteOpen: globalPaletteOpen ? false : s.nodePaletteOpen,
    })),
  setNodePaletteOpen: (nodePaletteOpen, step) =>
    set((s) => ({
      nodePaletteOpen,
      nodePaletteStep: nodePaletteOpen ? (step ?? null) : null,
      globalPaletteOpen: nodePaletteOpen ? false : s.globalPaletteOpen,
    })),
  askPurge: (purgeAsked) => set({ purgeAsked }),
  showViewToolbar: (frameId, shown) =>
    set((s) => ({ viewToolbars: { ...s.viewToolbars, [frameId]: shown } })),
  setOpenDock: (openDock) => set({ openDock }),

  noteEvent: (event) => set((s) => ({ events: { ...s.events, [event]: s.events[event] + 1 } })),

  pushToast: (kind, text, action) => {
    const id = ++toastSeq;
    set((s) => ({
      toasts: withToast(s.toasts, { id, kind, text, action }),
      events: kind === "error" ? { ...s.events, errors: s.events.errors + 1 } : s.events,
    }));
    if (action?.holds !== undefined) return;
    setTimeout(() => {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    }, TOAST_MS);
  },

  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));

/**
 * The store is the toast sink `lib/toast` declares. Registered at module scope
 * rather than from a boot step: `toast()` is called from zones that may not
 * reach a store, and every code path that can render a toast has already
 * imported this module — App renders `<Toasts/>` from it.
 */
setToastSink((message, kind, action) => {
  useUiStore.getState().pushToast(kind, message, action);
});
