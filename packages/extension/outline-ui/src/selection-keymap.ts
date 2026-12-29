/**
 * Selection-mode keymap (nxus / DESIGN-REFINE §2 W1; r1 §3.2 Mode B).
 * Active only when a node is selected and not being edited.
 */
import { keyCallOf, type KeyCall } from "@kb/ui-sdk";
import { isPrintableKey, type KeyChordEvent, type Keymap } from "@kb/keybindings";
import type { InstanceRef, VisibleInstance, VisibleLane } from "./visible-instances";

/** Selection mode reads the same event shape every keymap reads. */
export type SelectionKeyEvent = KeyChordEvent;

export type SelectionKeyAction =
  | { type: "select"; nodeId: string; instanceKey: string }
  /** Onto a line drawn under the page's rows, in one of its sections (`section-lines`). */
  | { type: "stepOnto"; line: HTMLElement }
  /** Move the selection's head a row, keeping its anchor: a range. */
  | { type: "extend"; direction: "up" | "down" }
  | { type: "clear" }
  | { type: "edit"; nodeId: string; instanceKey: string }
  | { type: "toggleCollapse"; nodeId: string; instanceKey: string }
  | { type: "toggleCheck"; nodeId: string }
  | { type: "collapse"; nodeId: string; instanceKey: string }
  | { type: "expand"; nodeId: string; instanceKey: string }
  | { type: "selectParent"; nodeId: string }
  | { type: "selectFirstChild"; nodeId: string; instanceKey: string }
  | { type: "indent"; nodeId: string }
  | { type: "outdent"; nodeId: string }
  | { type: "moveUp"; nodeId: string }
  | { type: "moveDown"; nodeId: string }
  /**
   * Each row the selection marks one group over from its own, on `side`
   * (DESIGN-UI.md → Groups); the head, `instanceKey`, is in a group.
   */
  | { type: "moveToGroup"; nodeId: string; instanceKey: string; side: "before" | "after" }
  | { type: "zoom"; nodeId: string; instanceKey: string }
  /** Out to the page above the one the row's outline shows. */
  | { type: "zoomOut"; instanceKey: string }
  /** Open each selected row and every row under it; or close them. */
  | { type: "expandSubtree"; instanceKey: string }
  | { type: "collapseSubtree"; instanceKey: string }
  | { type: "createAfter"; nodeId: string; instanceKey: string }
  | { type: "createBefore"; nodeId: string; instanceKey: string }
  | { type: "delete"; nodeId: string; instanceKey: string }
  | { type: "append"; nodeId: string; instanceKey: string; char: string }
  /** Onto a row's field values: its first going down, its last coming up. */
  | { type: "enterFields"; instanceKey: string; which: "first" | "last" }
  | KeyCall;

export interface SelectionNodeInfo {
  /** Whether the row can open: it has rows, results or fields to show (`OutlineNode.collapsed`). */
  canOpen: boolean;
  /** Whether the row is closed where it is drawn. */
  collapsed: boolean;
  childIds: string[];
  parentId: string | null;
  /** Whether the row is a reference: its place is its own, its words are the node's it points at. */
  isReference: boolean;
  /** Whether the row may be arranged where it stands (`arrangesRow`). */
  arranges: boolean;
  /** Whether the row may be moved out a level (`outdentsRow`). */
  outdents: boolean;
}

/** What gives a row a place in the outline or takes it one, in either keymap, and what the row must allow. */
const ARRANGING: Partial<Record<string, "arranges" | "outdents">> = {
  split: "arranges",
  createAfter: "arranges",
  createBefore: "arranges",
  indent: "arranges",
  outdent: "outdents",
  moveUp: "arranges",
  moveDown: "arranges",
};

/** Whether `type` would arrange a row that stays as it is: a row in Trash, whose key does nothing. */
export function keepsItsPlace(
  type: string,
  row: Pick<SelectionNodeInfo, "arranges" | "outdents">,
): boolean {
  const needs = ARRANGING[type];
  return needs !== undefined && !row[needs];
}

export interface SelectionKeyContext {
  selectedNodeId: string | null;
  selectedInstanceKey: string | null;
  activeNodeId: string | null;
  getPreviousVisibleInstance: (instanceKey: string) => VisibleInstance | null;
  getNextVisibleInstance: (instanceKey: string) => VisibleInstance | null;
  /** The page's title, when the row is the page's first and has one before it. */
  titleBefore: (instanceKey: string) => InstanceRef | null;
  /** The line a section of the page draws beside this row, where the outline has none. */
  sectionLineBeside?: (instanceKey: string, step: -1 | 1) => HTMLElement | null;
  /** The row of node `id` drawn at `instanceKey`. */
  getNode?: (id: string, instanceKey: string) => SelectionNodeInfo | undefined;
  /** How many field values a row instance shows; a vertical move passes through them. */
  fieldSlotsOf: (instanceKey: string) => number;
  /** Where the walk reaches a row instance: the lane it sits in, when its frame lays rows out as lanes. */
  instanceAt?: (instanceKey: string) => VisibleInstance | null;
}

/** The controls that answer their own keys: Enter and Space press them, Tab leaves. */
const CONTROL = "button, a[href], [role='button'], [role='checkbox'], [role='switch']";

/**
 * True when the key's target owns its keys, so the selection does not take
 * them (DESIGN-UI.md → Two keymaps, one row): a text entry, a dialog the
 * focus rests on, or a control the keyboard stops at, such as a tag's box or
 * a hidden field's chip. Chrome the keyboard skips (the bullet, `tabIndex`
 * -1) and the selected row itself leave their keys to the selection.
 */
export function ownsItsKeys(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.getAttribute("role") === "dialog") return true;
  if (target.isContentEditable || target.closest("[contenteditable='true']") !== null) return true;
  const control = target.closest<HTMLElement>(CONTROL);
  return control !== null && control.tabIndex >= 0;
}

/** What a binding is handed: the selection, the pressed key, and the context. */
interface SelectionTarget {
  readonly ctx: SelectionKeyContext;
  readonly key: string;
  readonly nodeId: string;
  readonly instanceKey: string;
  readonly info: SelectionNodeInfo | undefined;
}

/** An intent as its binding runs it: the action it means for the selection, or null. */
type IntentOf = (target: SelectionTarget) => SelectionKeyAction | null;

function selectInstance(
  instance: InstanceRef | null,
): Extract<SelectionKeyAction, { type: "select" }> | null {
  return instance === null
    ? null
    : { type: "select", nodeId: instance.nodeId, instanceKey: instance.instanceKey };
}

/** Onto `line`, drawn by a section of the page, or nothing. */
export function stepOnto(
  line: HTMLElement | null | undefined,
): Extract<SelectionKeyAction, { type: "stepOnto" }> | null {
  return line === null || line === undefined ? null : { type: "stepOnto", line };
}

/**
 * ArrowDown: onto the selected row's own field values when it shows any
 * (they are drawn between it and the next row), else the next row, the page's
 * or, after its last, its sections'.
 */
function downOrIntoFields({ ctx, instanceKey }: SelectionTarget): SelectionKeyAction | null {
  if (ctx.fieldSlotsOf(instanceKey) > 0)
    return { type: "enterFields", instanceKey, which: "first" };
  return (
    selectInstance(ctx.getNextVisibleInstance(instanceKey)) ??
    stepOnto(ctx.sectionLineBeside?.(instanceKey, 1))
  );
}

/** ArrowUp: onto the field values of the row above when it shows any, else that row, else the page's title. */
function upOrIntoFields({ ctx, instanceKey }: SelectionTarget): SelectionKeyAction | null {
  const above = ctx.getPreviousVisibleInstance(instanceKey);
  if (above !== null && ctx.fieldSlotsOf(above.instanceKey) > 0) {
    return { type: "enterFields", instanceKey: above.instanceKey, which: "last" };
  }
  return (
    selectInstance(above ?? ctx.titleBefore(instanceKey)) ??
    stepOnto(ctx.sectionLineBeside?.(instanceKey, -1))
  );
}

/** The lane a row instance sits in, or null. */
function laneOf(ctx: SelectionKeyContext, instanceKey: string): VisibleLane | null {
  return ctx.instanceAt?.(instanceKey)?.lane ?? null;
}

/**
 * The lane the selection heads, when it is a lane's head (DESIGN-UI.md →
 * Lanes): there, the horizontal keys move between lanes and Enter goes in.
 */
function headedLane({ ctx, instanceKey }: SelectionTarget): VisibleLane | null {
  const lane = laneOf(ctx, instanceKey);
  return lane !== null && lane.head.instanceKey === instanceKey ? lane : null;
}

/** ArrowLeft: the lane before, on a lane's head; else close what is open, else climb to the parent. */
function closeOrClimb(target: SelectionTarget): SelectionKeyAction | null {
  const lane = headedLane(target);
  if (lane !== null) return selectInstance(lane.before);
  const { nodeId, instanceKey, info } = target;
  if (!info) return null;
  if (info.canOpen && !info.collapsed) return { type: "collapse", nodeId, instanceKey };
  return info.parentId !== null ? { type: "selectParent", nodeId } : null;
}

/** ArrowRight: the lane after, on a lane's head; else open what is closed, else descend into the first child. */
function openOrDescend(target: SelectionTarget): SelectionKeyAction | null {
  const lane = headedLane(target);
  if (lane !== null) return selectInstance(lane.after);
  const { nodeId, instanceKey, info } = target;
  if (!info) return null;
  if (info.canOpen && info.collapsed) return { type: "expand", nodeId, instanceKey };
  return info.childIds.length > 0 ? { type: "selectFirstChild", nodeId, instanceKey } : null;
}

/** The words the row shows edited, a reference's target's included. */
const editText: IntentOf = ({ nodeId, instanceKey }) => ({ type: "edit", nodeId, instanceKey });

/**
 * Enter: into a lane's first row, on the head of a lane that shows rows; on
 * a reference, the next row, as in a list, since the words are another
 * node's (`editText` is their way in); else edit the row.
 */
function enter(target: SelectionTarget): SelectionKeyAction | null {
  const { ctx, nodeId, instanceKey, info } = target;
  if (headedLane(target) !== null) {
    const first = ctx.getNextVisibleInstance(instanceKey);
    if (first !== null && laneOf(ctx, first.instanceKey)?.head.instanceKey === instanceKey)
      return selectInstance(first);
  }
  if (info?.isReference === true) return { type: "createAfter", nodeId, instanceKey };
  return editText(target);
}

/** Escape: out to the lane's head, on a row inside a lane; else clear the selection. */
function clearOrLeaveLane({ ctx, instanceKey }: SelectionTarget): SelectionKeyAction | null {
  const lane = laneOf(ctx, instanceKey);
  if (lane !== null && lane.head.instanceKey !== instanceKey) return selectInstance(lane.head);
  return { type: "clear" };
}

/**
 * ⌘⇧← and ⌘⇧→: the rows into the group before or after their own, as their
 * frame draws them (DESIGN-UI.md → Groups), on a head in a group; which rows
 * move, and how far, is the selection's (`selection-actions`).
 */
function toGroup(side: "before" | "after"): IntentOf {
  return ({ ctx, nodeId, instanceKey }) =>
    ctx.instanceAt?.(instanceKey)?.group === undefined
      ? null
      : { type: "moveToGroup", nodeId, instanceKey, side };
}

/** The selection's intents, by the name a binding runs them by. */
const SELECTION_INTENTS = new Map<string, IntentOf>([
  ["move-up", ({ nodeId }) => ({ type: "moveUp", nodeId })],
  ["move-down", ({ nodeId }) => ({ type: "moveDown", nodeId })],
  ["move-to-group-before", toGroup("before")],
  ["move-to-group-after", toGroup("after")],
  ["zoom", ({ nodeId, instanceKey }) => ({ type: "zoom", nodeId, instanceKey })],
  ["zoom-out", ({ instanceKey }) => ({ type: "zoomOut", instanceKey })],
  ["expand-subtree", ({ instanceKey }) => ({ type: "expandSubtree", instanceKey })],
  ["collapse-subtree", ({ instanceKey }) => ({ type: "collapseSubtree", instanceKey })],
  ["up", upOrIntoFields],
  ["extend-up", () => ({ type: "extend", direction: "up" })],
  ["extend-down", () => ({ type: "extend", direction: "down" })],
  ["down", downOrIntoFields],
  ["close-or-climb", closeOrClimb],
  ["open-or-descend", openOrDescend],
  ["edit", enter],
  ["edit-text", editText],
  [
    "toggle-collapse",
    ({ nodeId, instanceKey }) => ({ type: "toggleCollapse", nodeId, instanceKey }),
  ],
  ["toggle-check", ({ nodeId }) => ({ type: "toggleCheck", nodeId })],
  ["outdent", ({ nodeId }) => ({ type: "outdent", nodeId })],
  ["indent", ({ nodeId }) => ({ type: "indent", nodeId })],
  ["create-after", ({ nodeId, instanceKey }) => ({ type: "createAfter", nodeId, instanceKey })],
  ["create-before", ({ nodeId, instanceKey }) => ({ type: "createBefore", nodeId, instanceKey })],
  ["delete", ({ nodeId, instanceKey }) => ({ type: "delete", nodeId, instanceKey })],
  ["clear", clearOrLeaveLane],
  // GAP [[01MAP90ZJEMRQPYV021CN84M1Z]] on a reference it types into the node referenced, renaming it
  [
    "append",
    ({ nodeId, instanceKey, key }) => ({ type: "append", nodeId, instanceKey, char: key }),
  ],
]);

/**
 * Map a keydown to a selection action under `keymap` (the selection
 * context's, `currentKeymap(SELECTION_CONTEXT_ID)`), or null if not handled.
 * Caller should preventDefault when a non-null action is returned.
 */
export function mapSelectionKey(
  ev: SelectionKeyEvent,
  ctx: SelectionKeyContext,
  keymap: Keymap,
): SelectionKeyAction | null {
  const { selectedNodeId, selectedInstanceKey, activeNodeId } = ctx;
  if (selectedNodeId === null || selectedInstanceKey === null || activeNodeId !== null) return null;

  const binding = keymap.resolve(ev);
  if (binding === undefined) return null;
  const { run } = binding.value;
  if (!("intent" in run)) return keyCallOf(run, selectedNodeId);
  const info = ctx.getNode?.(selectedNodeId, selectedInstanceKey);
  const action =
    SELECTION_INTENTS.get(run.intent)?.({
      ctx,
      key: ev.key,
      nodeId: selectedNodeId,
      instanceKey: selectedInstanceKey,
      info,
    }) ?? null;
  // Not the selection's then: Tab goes on through the page, to what the row offers.
  return action !== null && info !== undefined && keepsItsPlace(action.type, info) ? null : action;
}

/** What a key means with no row selected: a row to select, text to write on a new row, or the page above. */
export type PageKeyAction =
  | Extract<SelectionKeyAction, { type: "select" | "stepOnto" | "zoomOut" }>
  | { type: "write"; text: string };

/** The page as its keys see it, no row of it being selected. */
export interface PageKeyContext {
  /** The page as a row instance: its title's. */
  readonly titleKey: string;
  /** The row the keyboard was last on (`restingRow`), else the first. */
  readonly restingRow: () => InstanceRef | null;
  /** The first line its sections draw, which `down` goes to when the page has no row. */
  readonly sectionLine: () => HTMLElement | null;
  readonly lastRow: () => InstanceRef | null;
  /** Whether the page takes a new row: not under a query's results. */
  readonly takesRows: boolean;
}

/**
 * Map a keydown on the page itself, no row of it being selected, to what it
 * does, under the same keymap the selection's keys come from (DESIGN-UI.md →
 * The outline holds the keyboard): down and up select a row, Enter opens a
 * new row, a character is typed into one, and zooming out goes to the page
 * above. Every character is typed, one that is a selected row's key (`o`)
 * as well: there is no row for it to act on. Space scrolls and Tab leaves, as
 * the browser has them.
 */
export function mapPageKey(
  ev: SelectionKeyEvent,
  ctx: PageKeyContext,
  keymap: Keymap,
): PageKeyAction | null {
  const run = keymap.resolve(ev)?.value.run;
  const intent = run !== undefined && "intent" in run ? run.intent : null;
  if (intent === "down") return selectInstance(ctx.restingRow()) ?? stepOnto(ctx.sectionLine());
  if (intent === "up") return selectInstance(ctx.lastRow());
  if (intent === "zoom-out") return { type: "zoomOut", instanceKey: ctx.titleKey };
  const chorded = ev.metaKey === true || ev.ctrlKey === true || ev.altKey === true;
  if (!ctx.takesRows || chorded) return null;
  if (intent === "edit") return { type: "write", text: "" };
  return isPrintableKey(ev.key) && ev.key !== " " ? { type: "write", text: ev.key } : null;
}
