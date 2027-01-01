import {
  browserHost,
  hostOfInstance,
  MAIN_OUTLINE_HOST,
  outlineHostOfPane,
  type SlotChain,
} from "@kb/ui-sdk";

/**
 * An outline on screen, as the keyboard walk needs it: the node it is rooted
 * at (null for the outline's zoom, which the store owns), the slots around
 * its root frame, as its host renders them, and how it opens a node (its
 * pane's `OpenNodeContext`; null for the zoomed outline, which zooms).
 */
interface OutlineHost {
  readonly root: string | null;
  readonly chain: SlotChain;
  readonly open: ((id: string) => void) | null;
}

/** The zoomed outline, before any host has said where it sits. */
const UNMOUNTED_MAIN: OutlineHost = { root: null, chain: [], open: null };

/**
 * The outlines on screen, by host id (`outlineHostOfPane`): each mounted
 * outline says where it is rooted and what slots surround it, so the store's
 * walk of a row's outline starts where that outline's slot does. A port, like
 * `frame-views`, so the store reads no React. The main host is always there:
 * the zoom is the store's whether or not its outline is mounted.
 */
const hosts = new Map<string, OutlineHost>();

/** What waits for an outline to be drawn: the last one asked for (`onceOutlineAt`). */
let awaited: {
  readonly id: string;
  readonly root: string | null;
  readonly run: () => void;
} | null = null;

/** Say where host `id` is rooted, or, with null, that it left the screen. */
export function setOutlineHost(id: string, host: OutlineHost | null): void {
  if (host === null) hosts.delete(id);
  else hosts.set(id, host);
  if (awaited === null || awaited.id !== id || host?.root !== awaited.root) return;
  const { run } = awaited;
  awaited = null;
  run();
}

/** Whether an outline is on screen under host `id`: a graph or a canvas draws no row to edit. */
export function outlineOnScreen(id: string): boolean {
  return hosts.has(id);
}

/**
 * Run `run` once the outline of host `id` is on screen rooted at `root`:
 * now, if it is. A page asked for is drawn a moment after it is navigated to,
 * and its rows take no caret before that. The last asked for is the one that
 * runs: a person goes to one place.
 */
export function onceOutlineAt(id: string, root: string | null, run: () => void): void {
  awaited = null;
  if (hosts.get(id)?.root === root) run();
  else awaited = { id, root, run };
}

/** The host of an outline that section `section` of the page `host` draws in place. */
export const sectionHostOf = (host: string, section: string): string => `${host}+${section}`;

/** The host of the page: `host` itself, or the one whose section `host` is. */
export const pageHostOf = (host: string): string => host.split("+", 1)[0] ?? host;

/** The host that draws a row of the page of `host`: a section's, when the row is under its root. */
export function hostDrawing(host: string, isUnder: (root: string) => boolean): string {
  const page = pageHostOf(host);
  for (const [id, { root }] of hosts)
    if (id !== page && pageHostOf(id) === page && root !== null && isUnder(root)) return id;
  return page;
}

/** Whether host `id` is a section's, drawing the outline rooted at `root` on another node's page. */
export const isSectionOf = (id: string, root: string): boolean =>
  id !== pageHostOf(id) && hosts.get(id)?.root === root;

/** The outline host of the focused pane, where a navigation lands and new rows are edited. */
export function focusedOutlineHost(): string {
  return outlineHostOfPane(browserHost().focusedPane());
}

/** Where host `id` is rooted, or undefined when no outline is mounted under it. */
export function outlineHostOf(id: string): OutlineHost | undefined {
  return hosts.get(id) ?? (id === MAIN_OUTLINE_HOST ? UNMOUNTED_MAIN : undefined);
}

/** The hosts with an outline on screen, the main one always among them. */
export function outlineHostIds(): readonly string[] {
  return [MAIN_OUTLINE_HOST, ...[...hosts.keys()].filter((id) => id !== MAIN_OUTLINE_HOST)];
}

/**
 * Open `id` from the outline of host `host`, as a click in it does
 * (`useOpenNode`): a rooted outline moves its pane, the zoomed one zooms.
 */
export function openFromHost(host: string, id: string): void {
  (outlineHostOf(host)?.open ?? browserHost().zoomTo)(id);
}

/**
 * The outline host whose rows include `instanceKey`: the host it is keyed
 * under when an outline is mounted there, else the main pane's (a projected
 * row's key names its query, not its host).
 */
export function outlineHostOfInstance(instanceKey: string | null): string {
  if (instanceKey === null) return MAIN_OUTLINE_HOST;
  const host = hostOfInstance(instanceKey);
  return outlineHostOf(host) === undefined ? MAIN_OUTLINE_HOST : host;
}
