/**
 * `BrowserHost`: what a feature's UI reaches of the shell (DESIGN-UI.md →
 * Extension UI halves). The shell provides it to the UI kernel
 * (`src/browser-host.ts`), and a feature plugin injects it, so the plugin
 * waits as pending until the shell has provided it. This module names the
 * shape and never imports a store.
 *
 * It holds no React hooks. It is a source to subscribe to, reads of what
 * that source holds now, and gestures. A hook that crosses a plugin boundary
 * would be selected at run time, which React cannot check. So the sdk's own
 * hooks (`sdk/hooks.ts`) are built over these reads, once, with
 * `useSyncExternalStore`.
 */
import type { TextFormats } from "@kb/outline-paste";
import { Service } from "@kb/plugin";
import type {
  GraphRules,
  ViewDef,
  ActionInvocation,
  ActionReceipt,
  DecidedEntry,
  WireNode,
} from "@kb/contracts";
import type { CommandTarget, NodeCommandListing, PaletteSurface } from "./lib/command-point";
import type { NodeTextPort } from "./components/node-text-port";
import type { RefLook } from "./lib/md-edit";
import { asInstance } from "./lib/dom";
import type { PageGraphPort } from "./lib/page-graph";
import { focusIsFree, focusPageIn } from "./lib/page-keyboard";
import type { PageWrites } from "./lib/page-writes";
import type { PaneScreenPort } from "./lib/pane-screen";
import { currentService } from "./lib/plugins.ts";
import type { PageEvents } from "./lib/page-activity.ts";
import type { Appearance, Prefs } from "./lib/theme";
import type { OutlineNode } from "./lib/types";
import { nothingHovers } from "./lib/viewport";
import type { HostedFrame, SandboxEvents, SandboxPorts, SandboxRun } from "./sandbox";
import type { ViewCatalogOf } from "@kb/views";

/**
 * The page's host. It is a node text port too (`NodeTextPort`): the graph
 * reads, the caret hand-off, the text-host registry and the gestures a node
 * text host makes, so a half binds a text host through it
 * (`useNodeTextBinding`) as the shell binds its own through its stores.
 */
export interface BrowserHost extends NodeTextPort {
  readonly textFormats: TextFormats;
  readonly rules: Pick<GraphRules, "gesture" | "ownFields" | "onTagged" | "unlisted">;
  /** A node of the graph, as the page shows it: a row of the projection it stands in. */
  readonly node: (id: string) => OutlineNode | undefined;
  /** Whether a node is being edited in this instance (`instanceKey`). */
  readonly isActive: (nodeId: string, instanceKey: string) => boolean;
  /** Whether any node's text is being edited, in any instance. */
  readonly editing: () => boolean;
  /** What has happened on the page so far, counted (`PageEvents`); a new object only when a count moves. */
  readonly events: () => PageEvents;
  /** Whether a node is selected in this instance (`instanceKey`). */
  readonly isSelected: (nodeId: string, instanceKey: string) => boolean;
  /** Whether the row drawn at `instanceKey` is open (`PageEditorState.isOpen`). */
  readonly isOpen: (instanceKey: string) => boolean;
  /** Open or close the row drawn at `instanceKey`: the page's editor's expansion (`PageEditorState.toggleCollapse`). */
  readonly toggleCollapse: (instanceKey: string) => void;
  /** The graph's nodes as they came over the wire. */
  readonly wireNodes: () => WireNode[];
  readonly appearance: () => Appearance;
  /** The device-level preferences now. */
  readonly prefs: () => Prefs;
  /** How references in rendered text read: their ink and their names. */
  readonly refLook: () => RefLook;
  /** Zoom the outline to a node. */
  readonly zoomTo: (id: string) => void;
  /** Zoom home: to the workspace, or to the scope root while scoped. */
  readonly zoomHome: () => void;
  /** The page's graph: the state a projection reads, and the moves it makes in it. */
  readonly graph: PageGraphPort;
  /** Which nodes show their debug fields (`sys.*` and hidden props), and the switch for one. */
  readonly debugFields: {
    readonly ids: () => ReadonlySet<string>;
    readonly toggle: (nodeId: string) => void;
  };
  /** Which frames' view toolbars a person showed or hid, and how to show or hide one. */
  readonly viewToolbars: {
    readonly chosen: () => Readonly<Record<string, boolean>>;
    readonly show: (frameId: string, shown: boolean) => void;
  };
  /** Whether the node palette is open (`setNodePaletteOpen` opens and closes it). */
  readonly nodePaletteOpen: () => boolean;
  /** The picker step the node palette was opened at, or null for its commands. */
  readonly nodePaletteStep: () => string | null;
  /**
   * The node menu for `target`: the registry's node commands it offers, in
   * order, each run against the page's state as it is when it runs. With
   * `every`, also those it does not offer now (`NodeCommandListing.offered`).
   */
  readonly nodeCommands: (
    target: CommandTarget,
    palette: PaletteSurface,
    every?: "every",
  ) => readonly NodeCommandListing[];
  /** Start editing a node's text in one instance, with the caret at `cursorPos`. */
  readonly activateNode: (
    nodeId: string,
    cursorPos?: number,
    instanceKey?: string,
    source?: "restore",
  ) => void;
  /** Open every row above each of these nodes, so each is drawn. */
  readonly expandAncestors: (...nodeIds: readonly string[]) => void;
  /** The focused pane: the one a navigation moves, whose page the keyboard is on. */
  readonly focusedPane: () => string;
  /** Send a pane to a path. */
  readonly navigatePane: (pane: string, path: string) => void;
  /**
   * The page's view catalog now (DESIGN.md → the view catalog is a point):
   * where a view's key is found by its id, as the resolver finds it.
   */
  readonly viewCatalog: () => ViewCatalogOf<ViewDef<unknown>>;
  /** The page's one write path: every write a surface makes to the graph. */
  readonly writes: PageWrites;
  /**
   * Ask the person whether `ids`, in Trash, may be deleted for good, and
   * delete them when they say so (DESIGN-UI.md → Trash). It is no write of
   * the page's: nothing takes it back.
   */
  readonly askPurge: (ids: readonly string[]) => void;
  /** Make one call through the browser's one invoke path and answer its receipt. */
  readonly invoke: (id: string, input: unknown) => Promise<ActionReceipt>;
  /**
   * Run the command `command` about the node `nodeId`, or about the page's
   * own target (the one ⌘K's commands run about) when null, as a palette
   * runs it: the page's runner, from a key (`runKeyCall`).
   */
  readonly runCommand: (command: string, nodeId: string | null) => Promise<void>;
  /**
   * Whether the plugin `owner` (a contribution's owner) may take what
   * another holds by naming what it replaces: the host's authority, from
   * where its family's code came from (`replacesWithoutApproval`).
   */
  readonly replacementApproved: (owner: string) => boolean;
  /**
   * Called whenever the page reads the server's manifest again: the server
   * composed something new, as when an extension is installed, trusted,
   * switched or removed.
   */
  readonly subscribeManifest: (listener: () => void) => () => void;
  /**
   * A reading of what the server composed, such as what it reports of its
   * extensions (`extension.list`). `ask` reads it now, and only the latest
   * asking is published. From `follow` until the stop it returns, it is read
   * again whenever the page reads the manifest again, and, while the last
   * answer `failed`, when kb is back (DESIGN-UI.md → Delivery). `read` never
   * rejects: an answer says that it failed.
   */
  readonly serverReading: <A>(
    read: () => Promise<A>,
    publish: (answer: A) => void,
    failed: (answer: A) => boolean,
  ) => { readonly ask: () => Promise<void>; readonly follow: () => () => void };
  /**
   * The actions the server's manifest lists for the page's own calls, each
   * with what is decided about them (`kb.manifest`); null while no server
   * has answered. Read again when `subscribeManifest` calls.
   */
  readonly actions: () => readonly DecidedEntry[] | null;
  /**
   * What this page serves extensions, by the specifier a page half imports
   * it with (`HOST_MODULES`): the very objects a half gets, so what one can
   * reach is read from them rather than listed again. They load with the
   * first ask.
   */
  readonly servedModules: () => Promise<Readonly<Record<string, unknown>>>;
  /** Where a view reports what it shows for its pane (`usePaneScreen`). */
  readonly screen: PaneScreenPort;
  /** The page's end of the sandbox bridge (DESIGN.md → Sandbox). */
  readonly sandbox: {
    /** Host `run` in `frame`, an iframe sandboxed with `allow-scripts` alone. */
    readonly hostFrame: (
      frame: HTMLIFrameElement,
      run: SandboxRun,
      ports: SandboxPorts,
      events: SandboxEvents,
    ) => HostedFrame;
    /** Make one call as the script's, answered with what the server made of it. */
    readonly invokeAsScript: (invocation: ActionInvocation) => Promise<ActionReceipt>;
    /** Whether a person has trusted the code with `digest` on this machine. */
    readonly isTrusted: (digest: string) => Promise<boolean>;
    /** Trust, or stop trusting, the code with `digest`: the person's own gesture. */
    readonly setTrusted: (digest: string, trusted: boolean) => Promise<ActionReceipt>;
  };
}

export const BrowserHostService = Service<BrowserHost>()("ui.host");

/** The page's host. Only a plugin that injects `BrowserHostService` may rely on it. */
export function browserHost(): BrowserHost {
  const host = currentService(BrowserHostService);
  if (host === undefined) throw new Error("no BrowserHost: the shell's host plugin is not loaded");
  return host;
}

/**
 * Once the page's replica holds `id` outside Trash: a node the family made or
 * brought out arrives through the page's live connection, however long a slow
 * machine or connection takes, so this waits for it, not for a clock. A caller
 * that must answer sooner bounds it with its own role's budget.
 */
export function nodeArrived(id: string): Promise<void> {
  const host = browserHost();
  const isLive = () => {
    const schema = host.schema();
    return schema.has(id) && schema.trashRootOf(id) === undefined;
  };
  if (isLive()) return Promise.resolve();
  return new Promise((resolve) => {
    const stop = host.subscribe(() => {
      if (!isLive()) return;
      stop();
      resolve();
    });
  });
}

/**
 * Once the page has drawn what was just written: edit row `nodeId` at
 * `caret` where it is drawn now, when nothing holds the focus. A write that
 * redraws the row (an indent puts it under another; its undo puts it back)
 * takes its editor away, and editing goes on where the row is now, its text
 * history with it (`useTextHistory`); one that opens something (a step in
 * the node palette, a dialog) holds the focus itself.
 */
export function keepEditing(nodeId: string, caret: number): void {
  const resume = () => {
    if (focusIsFree(document.activeElement))
      browserHost().activateNode(nodeId, caret, undefined, "restore");
  };
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(resume);
  else resume();
}

/**
 * The person asked for the page a navigation just opened in the focused pane,
 * from something outside it (a sidebar row): the keyboard goes there with
 * them. A page still on its way takes it when it is drawn, the focus being
 * nowhere by then.
 */
export function followToPage(): void {
  if (nothingHovers()) return;
  const pane = CSS.escape(browserHost().focusedPane());
  if (focusPageIn(document.querySelector(`[data-pane="${pane}"]`))) return;
  asInstance(document.activeElement, HTMLElement)?.blur();
}
