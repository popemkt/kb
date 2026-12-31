/**
 * The two halves of the page a projection stands in for: the projection the
 * page is shown and edited through, and its editor, the half that holds a
 * caret. Core names neither. A plugin provides each as a UI kernel service
 * while it is loaded, and the shell installs whatever is provided: the graph
 * store tells the projection of every move, and the shell binds its text
 * hosts, anchors the node palette and lands the caret through the editor. A
 * service has one provider, so a second plugin offering either is refused.
 */
import { Service, type Contribution } from "@kb/plugin";
import type { CommandContext, NodeCommand } from "./command-point";
import type { CaretIntent } from "../components/node-text-host";
import type { NodeTextPort } from "../components/node-text-port";
import type { GraphChange, PageGraphState, ScopeSource } from "./page-graph";
import { shownNodesOf } from "./page-graph";
import type { NodeMap } from "./types";

/**
 * The projection the page stands in: what any projection the page is shown
 * and edited through offers the shell. Its rows are read from the graph
 * store, so it holds only its own state, such as which rows are open. Its
 * editor (the caret, the text hosts, the selection) is a port of its own
 * ({@link PageEditor}).
 *
 * Told of a move, for every member of that kind:
 *
 * - It is told before the graph store moves, and is handed every graph state
 *   it reasons about. It reads none from the store, which may still hold the
 *   state being left.
 * - It moves its own state to one valid against both the state it is handed
 *   and the one the store holds, so a reader told in between sees nothing out
 *   of step. Then the store moves, in one write.
 *
 * The members:
 *
 * - `follow(change, prev, next)` — the replica or scope moves from `prev` to
 *   `next`;
 * - `leave()` — the page is about to leave where it stands: the row it held
 *   there is let go of, and the empty rows it minted go (`PageGraphPort.drop`);
 * - `subscribe(listener)` — a change to what it holds of its own;
 * - `rows(graph)` — the rows it shows of `graph`: what the page shows
 *   (`shownNodesOf`), each open or closed as it holds them;
 * - `reveal(id)` — show `id` where the page is edited, moving the page if it
 *   must, and edit it: a follow's "reveal", a palette hit, a scope
 *   member.
 */
export interface PageProjection {
  /** Commands the projection derives from contributions for the current target. */
  readonly nodeCommands?: (context: CommandContext) => readonly Contribution<NodeCommand>[];
  readonly follow: (change: GraphChange, prev: PageGraphState, next: PageGraphState) => void;
  readonly leave: () => void;
  readonly subscribe: (listener: () => void) => () => void;
  readonly rows: (graph: ScopeSource) => NodeMap;
  readonly reveal: (id: string) => void;
}

/**
 * What the page stands in while no projection is installed: one that holds
 * nothing of its own, so it shows the rows at their default collapse and
 * reveals nothing. A stand-in projection spreads it for the members it does
 * not watch.
 */
export const EMPTY_PROJECTION: PageProjection = {
  follow: () => undefined,
  leave: () => undefined,
  subscribe: () => () => undefined,
  rows: (graph) => shownNodesOf(graph),
  reveal: () => undefined,
};

/** Where a plugin provides the page's projection while it is loaded. */
export const PageProjectionService = Service<PageProjection>()("ui.page.projection");

/**
 * The editor's half of `NodeTextPort`: the caret hand-off, the text-host
 * registry and the selection, which the editor answers and the shell's text
 * port forwards to whichever editor is installed (`editorTextPort`).
 */
type EditorTextVerbs = Pick<
  NodeTextPort,
  "placeCaret" | "consumeCaret" | "registerTextHost" | "unregisterTextHost" | "selectNode"
>;

/**
 * What the shell reads of the editor's state, and the verbs it calls on it:
 * the row being edited and the row selected, each at the instance it is
 * drawn in; the one caret placement pending; the editor's half of
 * `NodeTextPort` (`EditorTextVerbs`); starting to edit a row
 * (`activateNode`); opening the rows above some so they show
 * (`expandAncestors`, which a structural write asks before it lands the caret
 * on the row it moved); and whether one row is open, and opening or closing
 * it (`isOpen`, `toggleCollapse`), each by the instance it is drawn at.
 */
interface PageEditorState extends EditorTextVerbs {
  readonly activeNodeId: string | null;
  readonly activeInstanceKey: string | null;
  readonly selectedNodeId: string | null;
  readonly selectedInstanceKey: string | null;
  /**
   * The nodes of every selected row, in the order they are drawn, the
   * selected one among them: a range's rows (DESIGN-UI.md → Outline editor,
   * "A selection is a range of rows"), else the one, else none.
   */
  readonly selectedNodeIds: readonly string[];
  readonly pendingCaret: CaretIntent | null;
  /** A restored caret or selection returns with the edit, without leaving a row again. */
  readonly activateNode: (
    nodeId: string,
    cursorPos?: number,
    instanceKey?: string,
    insert?: string,
    source?: "restore",
  ) => void;
  readonly expandAncestors: (...ids: readonly string[]) => void;
  /**
   * The person made row `id`, or made one beside it: a view that shows its
   * rows a page at a time draws it wherever it falls, so it can be written at
   * once. One made `empty`, which this says unless told, goes again if it is
   * left as the page holds it now; one with `words` stays, unless it was made
   * empty before.
   */
  readonly markTransient: (id: string, made?: "empty" | "words") => void;
  readonly isOpen: (instanceKey: string) => boolean;
  readonly toggleCollapse: (instanceKey: string) => void;
}

/**
 * The page's editor. The port is a store, read as it is (`getState`,
 * `subscribe`), so an editor whose state is a store provides that store, with
 * no second copy of its API.
 */
export interface PageEditor {
  readonly getState: () => PageEditorState;
  readonly subscribe: (listener: () => void) => () => void;
}

const IDLE: PageEditorState = {
  activeNodeId: null,
  activeInstanceKey: null,
  selectedNodeId: null,
  selectedInstanceKey: null,
  selectedNodeIds: [],
  pendingCaret: null,
  placeCaret: () => undefined,
  consumeCaret: () => null,
  registerTextHost: () => undefined,
  unregisterTextHost: () => undefined,
  selectNode: () => undefined,
  activateNode: () => undefined,
  expandAncestors: () => undefined,
  markTransient: () => undefined,
  isOpen: () => false,
  toggleCollapse: () => undefined,
};

/** What the page edits through while no editor is installed: no focus, no caret, every verb inert. */
export const EMPTY_EDITOR: PageEditor = { getState: () => IDLE, subscribe: () => () => undefined };

/** Where a plugin provides the page's editor while it is loaded. */
export const PageEditorService = Service<PageEditor>()("ui.page.editor");

/**
 * The editor's half of a node text port, through whichever editor `editor`
 * answers when each member is called: the caret placement addressed to an
 * instance, and the editor's own text verbs.
 */
export function editorTextPort(
  editor: () => PageEditor,
): Pick<NodeTextPort, "pendingCaret" | keyof EditorTextVerbs> {
  const now = () => editor().getState();
  return {
    pendingCaret: (instanceKey) => {
      const caret = now().pendingCaret;
      return caret?.instanceKey === instanceKey ? caret : null;
    },
    placeCaret: (instanceKey, at) => now().placeCaret(instanceKey, at),
    consumeCaret: (instanceKey) => now().consumeCaret(instanceKey),
    registerTextHost: (instanceKey) => now().registerTextHost(instanceKey),
    unregisterTextHost: (instanceKey) => now().unregisterTextHost(instanceKey),
    selectNode: (...args) => now().selectNode(...args),
  };
}
