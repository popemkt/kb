import { useSyncExternalStore } from "react";

/**
 * Tiny path router — no react-router dependency. Which page owns a path is
 * not written here: each surface plugin matches its own (`lib/plugins`), and
 * this module only tracks the path and builds the links other views share.
 */

type Listener = () => void;
const listeners = new Set<Listener>();

function notify(): void {
  for (const l of listeners) l();
}

/**
 * Whether there is an address bar to read and write. A store driven outside
 * a page (a test in Node) has none: the router reads `/`, as its server
 * snapshot does, and a navigation moves nothing.
 */
function hasLocation(): boolean {
  return typeof window !== "undefined";
}

export function getPath(): string {
  return hasLocation() ? window.location.pathname || "/" : "/";
}

/** What kb keeps on each in-app entry, even across a page reload. */
function entryState(): { readonly kbPathIndex?: unknown; readonly kbPushedAt?: unknown } {
  const state: unknown = hasLocation() ? window.history.state : null;
  return typeof state === "object" && state !== null ? state : {};
}

/** The entry's position among the in-app ones. */
function pathIndex(): number {
  const index = entryState().kbPathIndex;
  return typeof index === "number" && Number.isSafeInteger(index) && index >= 0 ? index : 0;
}

/**
 * The page the history stands at: when its entry was made, and the path it
 * shows. The same again when Back or Forward returns to it; a new entry in
 * an old one's place is another.
 */
export const historyEntry = (): string => `${String(entryState().kbPushedAt)} ${getPath()}`;

// The last entry known to this page starts at the entry it loaded.
let lastIndex = pathIndex();

export function canGo(): { back: boolean; forward: boolean } {
  const index = pathIndex();
  return { back: index > 0, forward: index < lastIndex };
}

/** Traverse only known in-app entries. The browser reports the move via popstate. */
export function go(delta: number): void {
  if (!hasLocation() || !Number.isSafeInteger(delta) || delta === 0) return;
  const target = pathIndex() + delta;
  if (target >= 0 && target <= lastIndex) window.history.go(delta);
}

function writePath(method: "pushState" | "replaceState", to: string): void {
  if (!hasLocation()) return;
  const { search, hash } = window.location;
  if (to === `${getPath()}${search}${hash}`) return;
  const index = pathIndex();
  const push = method === "pushState";
  const next = push ? index + 1 : index;
  const state = push ? { kbPushedAt: Date.now() } : { ...window.history.state };
  window.history[method]({ ...state, kbPathIndex: next }, "", to);
  if (push) lastIndex = next;
  notify();
}

export function navigate(to: string): void {
  writePath("pushState", to);
}

/**
 * Show `to` in the address bar without a history entry: the URL names the
 * focused pane. Moving focus or clearing a callback's URL parameters keeps
 * the current entry and its state.
 */
export function replacePath(to: string): void {
  writePath("replaceState", to);
}

function onPopState(): void {
  lastIndex = Math.max(lastIndex, pathIndex());
  notify();
}

/** Call `listener` whenever the path changes, by `navigate` or by history; returns the unsubscribe. */
export function subscribePath(listener: Listener): () => void {
  if (!hasLocation()) return () => {};
  if (listeners.size === 0) window.addEventListener("popstate", onPopState);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener("popstate", onPopState);
  };
}

export function usePath(): string {
  return useSyncExternalStore(subscribePath, getPath, () => "/");
}

/**
 * Where the page's outline stands: at its home, or zoomed to a node, in a
 * scope or in none. The zoom is a place, so it is a path like any
 * other: a zoom is a step back can undo, and a reload or a link lands there.
 */
export interface OutlineLocation {
  readonly scope: string | null;
  readonly zoom: string | null;
}

/** `/` · `/outline/<id>`; under a scope, append `/outline[/<id>]` to its path. */
export function outlinePath({ scope, zoom }: OutlineLocation): string {
  const base = scope === null ? "" : `${scope}/outline`;
  if (zoom === null) return base === "" ? "/" : base;
  return `${base === "" ? "/outline" : base}/${encodeURIComponent(zoom)}`;
}

/**
 * Read the outline suffix within a known scope (null for the unscoped outline).
 * A scope id can itself be the word that opens the outline. Only infer a
 * prefix when the caller has no scope yet.
 */
export function outlineLocationOf(path: string, scope?: string | null): OutlineLocation | null {
  const prefix = scope ?? "";
  if (path === "/") return prefix === "" ? { scope: null, zoom: null } : null;
  try {
    // Normalize each segment separately so an escaped slash stays part of its id.
    const canonical = path.replace(/[^/]+/gu, (part) =>
      encodeURIComponent(decodeURIComponent(part)),
    );
    if (!canonical.startsWith(prefix)) return null;
    const match = /^((?:\/[^/]+)*?)\/outline(?:\/([^/]+))?\/?$/.exec(
      canonical.slice(prefix.length),
    );
    if (match === null) return null;
    const [, inferred = "", zoom] = match;
    if (scope !== undefined && inferred !== "") return null;
    const base = scope ?? (inferred === "" ? null : inferred);
    if (base === null && zoom === undefined) return null;
    return { scope: base, zoom: zoom === undefined ? null : decodeURIComponent(zoom) };
  } catch {
    return null;
  }
}
