/**
 * Mode A editing keymap (r1 §3.2) — chord to intent, as data.
 *
 * The pure half of the outline's editing contract: given a chord and what the
 * row looks like right now, which intent does it mean. Nothing here touches
 * the store or the DOM, so the merge/split/indent rules are readable and
 * testable without a live editor; {@link ./editing-intents} carries them out.
 *
 * Its chords are the outline's contributions to `ui.keybindings`, each
 * running one of the row's intents by name, and resolve through the page's
 * one keymap (`currentKeymap`), as the selection's do. The keymap sits on the outline surface rather than in `lib/` because its context
 * is caret geometry: {@link VerticalNavDecision} belongs to `./caret`, and a
 * leaf module may not reach up here for it.
 */
import { keyCallOf, type KeyCall, type VerticalNavDecision } from "@kb/ui-sdk";
import type { KeyChordEvent, Keymap } from "@kb/keybindings";
import {
  keepsItsPlace,
  type SelectionKeyAction,
  type SelectionKeyContext,
  stepOnto,
} from "./selection-keymap";
import type { InstanceRef, VisibleInstance } from "./visible-instances";

/** What the row looks like to the keymap. Offsets are SERIALIZED offsets. */
export interface EditingKeyContext {
  /**
   * The row is a projected row (`isProjectedRow`): its place under its
   * source is computed, so there is no child edge for a structural chord to
   * move, split or merge.
   */
  readonly projectedRow: boolean;
  /** Whether the row may be arranged where it stands (`arrangesRow`): not in Trash. */
  readonly arranges: boolean;
  /** Whether the row may be moved out a level (`outdentsRow`). */
  readonly outdents: boolean;
  readonly nodeId: string;
  readonly instanceKey: string;
  /**
   * The outline host the key was pressed in: its pane's (`useOutlineHost`),
   * where a zoom opens. The instance key cannot say it for a projected row,
   * whose key names its source, not its pane.
   */
  readonly host: string;
  readonly cursor: number;
  /** The text the row shows and edits (`rowTextOf`); `cursor` is an offset into it. */
  readonly text: string;
  readonly childCount: number;
  /** Whether the row can open: it has rows, results or fields to show (`OutlineNode.collapsed`). */
  readonly canOpen: boolean;
  /** Whether the row is closed where it is drawn. */
  readonly collapsed: boolean;
  readonly parentId: string | null;
  /** Index among the parent's children; -1 when no parent row holds this one. */
  readonly siblingIndex: number;
  /** The last row under a row the outline draws, and not under the page itself. */
  readonly endsItsParent: boolean;
  readonly previousInstance: VisibleInstance | null;
  readonly nextInstance: VisibleInstance | null;
  /** The page's title, when this is the page's first row and one stands before it (`titleBefore`). */
  readonly title: InstanceRef | null;
  /** The line a section of the page draws beside this row, where the outline has none. */
  readonly sectionLineBeside?: SelectionKeyContext["sectionLineBeside"];
  /** Length of the text a row shows, by row id. */
  readonly textLengthOf: (nodeId: string) => number;
  /**
   * Whether a row's shown text is its own. A contextual reference shows its
   * target's, so text-joining chords (split mid-text, the two merges) have no
   * string of the row's to cut or join; structural chords are unaffected,
   * because the row's place is its own.
   */
  readonly ownsText: (nodeId: string) => boolean;
  /**
   * Whether a row may join a text merge (Backspace at its start, Delete at
   * the end of the row above): its shown text is its own (`ownsText`), it may
   * be arranged where it stands (`arrangesRow`), and
   * its node defines no kind (`definesKind`). A tag or a field is pointed at
   * by other nodes, so a merge that took it away would leave them pointing
   * at nothing, and one into it would rename it. A merge either side of
   * such a row is claimed and does nothing.
   */
  readonly joins: (nodeId: string) => boolean;
  /**
   * Visual-line decision for the pressed arrow (D10/D11).
   *
   * A function, not a value: reading caret geometry costs a layout probe, and
   * only the two bare-arrow chords ask for one.
   */
  readonly readVerticalDecision: (key: string) => VerticalNavDecision;
  /**
   * How many field values a row instance shows (`fieldSlotCount`). A row's
   * values sit between its text and its children, so a vertical move passes
   * through them.
   */
  readonly fieldSlotsOf: (instanceKey: string) => number;
}

export type EditingIntent =
  /** Claimed and deliberately inert — the key must not reach the browser. */
  | { type: "claim" }
  | { type: "softBreak" }
  | { type: "split"; nodeId: string; instanceKey: string; cursor: number | "end" }
  | { type: "indent"; nodeId: string; cursor: number }
  | { type: "outdent"; nodeId: string; cursor: number }
  | { type: "deleteSubtree"; nodeId: string; instanceKey: string }
  | { type: "deleteEmptyRow"; nodeId: string; instanceKey: string }
  | { type: "mergeIntoPrevious"; nodeId: string; instanceKey: string }
  | {
      type: "mergeNextIn";
      nodeId: string;
      instanceKey: string;
      nextNodeId: string;
      caret: number;
    }
  | { type: "moveUp"; nodeId: string }
  | { type: "moveDown"; nodeId: string }
  | { type: "toggleCheck"; nodeId: string }
  | { type: "toggleCollapse"; nodeId: string; instanceKey: string }
  /** Open the row and every row under it; or close them. */
  | { type: "expandSubtree"; instanceKey: string; host: string }
  | { type: "collapseSubtree"; instanceKey: string; host: string }
  /** A new empty row directly above this one, edited. */
  | { type: "createBefore"; nodeId: string; instanceKey: string }
  | { type: "zoom"; nodeId: string; host: string }
  /** Out to the page above the one the row's outline shows. */
  | { type: "zoomOut"; host: string }
  | { type: "zoomToParent"; parentId: string; host: string }
  | {
      type: "moveCaretToRow";
      nodeId: string;
      instanceKey: string;
      cursor: number;
      x: number | null;
    }
  | { type: "select"; nodeId: string; instanceKey: string }
  /** Out of the row's text (`OutlineState.leaveText`). */
  | { type: "leaveText"; nodeId: string; instanceKey: string }
  /** Onto a row's field values: its first going down, its last coming up. */
  | { type: "enterFields"; instanceKey: string; which: "first" | "last" }
  | Extract<SelectionKeyAction, { type: "stepOnto" }>
  | KeyCall;

/** An intent as its binding runs it: what it means on this row, or null to leave the key native. */
type IntentOf = (ctx: EditingKeyContext) => EditingIntent | null;

const CLAIM: EditingIntent = { type: "claim" };

/**
 * An intent that restructures the outline, which a projected row
 * swallows where `swallows` holds. Its place under its source is
 * computed, not a child edge, so a structural edit would restructure the
 * node's real home — rows the user is not looking at.
 */
function structural(
  intent: IntentOf,
  swallows: (ctx: EditingKeyContext) => boolean = () => true,
): IntentOf {
  return (ctx) => (ctx.projectedRow && swallows(ctx) ? CLAIM : intent(ctx));
}

/**
 * Enter. Expanded parent ⇒ first child; otherwise sibling-after (D07). A row
 * whose text is not its own is never cut: Enter only opens the next row. An
 * empty row that ends its parent's rows is the way out of them: it moves out
 * a level, where it may, rather than another blank being added under it.
 */
function enterIntent(ctx: EditingKeyContext): EditingIntent {
  if (ctx.outdents && ctx.endsItsParent && ctx.text === "" && ctx.childCount === 0) {
    return { type: "outdent", nodeId: ctx.nodeId, cursor: 0 };
  }
  return {
    type: "split",
    nodeId: ctx.nodeId,
    instanceKey: ctx.instanceKey,
    cursor: ctx.ownsText(ctx.nodeId) ? ctx.cursor : "end",
  };
}

/** Delete the subtree and hand focus to a surviving neighbour. */
function deleteSubtree(ctx: EditingKeyContext): EditingIntent {
  return { type: "deleteSubtree", nodeId: ctx.nodeId, instanceKey: ctx.instanceKey };
}
/**
 * Unmodified Backspace, in the order the row's shape decides it.
 *
 * Mid-text is the browser's; at offset 0 an empty leaf deletes itself, a first
 * child outdents rather than swallowing its parent (D08), and anything deeper
 * merges into the VISIBLE predecessor (D09). The forest's top edge has nothing
 * above it, so the key stays native.
 */
function backspaceIntent(ctx: EditingKeyContext): EditingIntent | null {
  if (ctx.cursor !== 0) return null;
  if (ctx.text === "" && ctx.childCount === 0) {
    return { type: "deleteEmptyRow", nodeId: ctx.nodeId, instanceKey: ctx.instanceKey };
  }
  if (ctx.siblingIndex === 0) {
    return { type: "outdent", nodeId: ctx.nodeId, cursor: ctx.cursor };
  }
  if (ctx.siblingIndex > 0) {
    // A merge joins this text onto the row above; either row not joining
    // (`joins`) leaves nothing to merge, so the key is claimed inert.
    const above = ctx.previousInstance;
    if (!ctx.joins(ctx.nodeId) || (above !== null && !ctx.joins(above.nodeId))) {
      return { type: "claim" };
    }
    return { type: "mergeIntoPrevious", nodeId: ctx.nodeId, instanceKey: ctx.instanceKey };
  }
  return null;
}

/** Unmodified forward delete: at end of text, merge the next visible row in (F13). */
function deleteIntent(ctx: EditingKeyContext): EditingIntent | null {
  if (ctx.cursor !== ctx.text.length) return null;
  const next = ctx.nextInstance;
  if (next === null || next.nodeId === ctx.nodeId) return null;
  if (!ctx.joins(ctx.nodeId) || !ctx.joins(next.nodeId)) return { type: "claim" };
  return {
    type: "mergeNextIn",
    nodeId: ctx.nodeId,
    instanceKey: ctx.instanceKey,
    nextNodeId: next.nodeId,
    caret: ctx.text.length,
  };
}

/**
 * A modified arrow reveals or hides: up closes an open row, else leaves for
 * the enclosing page; down opens a closed row that can open. Neither is ever
 * native, so a row with nothing to reveal still claims the key.
 */
function revealIntent(ctx: EditingKeyContext, key: string): EditingIntent {
  if (key === "ArrowUp") {
    if (ctx.canOpen && !ctx.collapsed) {
      return { type: "toggleCollapse", nodeId: ctx.nodeId, instanceKey: ctx.instanceKey };
    }
    return ctx.parentId === null
      ? { type: "claim" }
      : { type: "zoomToParent", parentId: ctx.parentId, host: ctx.host };
  }
  if (ctx.canOpen && ctx.collapsed) {
    return { type: "toggleCollapse", nodeId: ctx.nodeId, instanceKey: ctx.instanceKey };
  }
  return { type: "claim" };
}

/**
 * A bare arrow crosses rows only from the outermost visual line (D10/D11).
 * What is drawn between two rows is crossed on the way: going down, this
 * row's own field values; coming up, the values of the row above. Above the
 * page's first row is its title, selected; after its last, its sections.
 */
function crossRowIntent(ctx: EditingKeyContext, key: string): EditingIntent | null {
  const decision = ctx.readVerticalDecision(key);
  if (decision.kind === "within") return null;
  if (decision.direction === 1 && ctx.fieldSlotsOf(ctx.instanceKey) > 0) {
    return { type: "enterFields", instanceKey: ctx.instanceKey, which: "first" };
  }
  const neighbour = decision.direction === -1 ? ctx.previousInstance : ctx.nextInstance;
  if (neighbour === null) {
    if (decision.direction === -1 && ctx.title !== null) return { type: "select", ...ctx.title };
    return stepOnto(ctx.sectionLineBeside?.(ctx.instanceKey, decision.direction));
  }
  if (decision.direction === -1 && ctx.fieldSlotsOf(neighbour.instanceKey) > 0) {
    return { type: "enterFields", instanceKey: neighbour.instanceKey, which: "last" };
  }
  return {
    type: "moveCaretToRow",
    nodeId: neighbour.nodeId,
    instanceKey: neighbour.instanceKey,
    cursor: decision.direction === -1 ? ctx.textLengthOf(neighbour.nodeId) : 0,
    x: decision.x,
  };
}

/**
 * The editing row's intents, by the name a binding runs them by. Each
 * answers "which of this key's meanings" from the row's shape; the chord
 * that runs it is its binding's.
 */
const EDITING_INTENTS = new Map<string, IntentOf>([
  // Soft line break inside the node — never a split (§3.2).
  ["soft-break", () => ({ type: "softBreak" })],
  ["split", structural(enterIntent)],
  // A new row above: its place is the row's, so a projected row has none.
  [
    "create-before",
    structural(({ nodeId, instanceKey }) => ({ type: "createBefore", nodeId, instanceKey })),
  ],
  ["outdent", structural((ctx) => ({ type: "outdent", nodeId: ctx.nodeId, cursor: ctx.cursor }))],
  ["indent", structural((ctx) => ({ type: "indent", nodeId: ctx.nodeId, cursor: ctx.cursor }))],
  // Delete the subtree — an offset-0 gesture: mid-text the caret check
  // returns first, so the modifier alone never restructures a row.
  ["delete-subtree-at-start", structural((ctx) => (ctx.cursor === 0 ? deleteSubtree(ctx) : null))],
  ["backspace", structural(backspaceIntent, (ctx) => ctx.cursor === 0)],
  ["delete-subtree", structural(deleteSubtree)],
  // Forward delete at the end merges the next row in — a structural join too.
  ["delete-forward", structural(deleteIntent, (ctx) => ctx.cursor === ctx.text.length)],
  ["move-up", structural((ctx) => ({ type: "moveUp", nodeId: ctx.nodeId }))],
  ["move-down", structural((ctx) => ({ type: "moveDown", nodeId: ctx.nodeId }))],
  // The row's box (DESIGN-UI.md → A tag's box); a row with none says so.
  ["toggle-check", (ctx) => ({ type: "toggleCheck", nodeId: ctx.nodeId })],
  ["collapse-or-leave", (ctx) => revealIntent(ctx, "ArrowUp")],
  ["expand", (ctx) => revealIntent(ctx, "ArrowDown")],
  // Opening and closing is the reader's, never structure: a projected row's too.
  ["expand-subtree", ({ instanceKey, host }) => ({ type: "expandSubtree", instanceKey, host })],
  ["collapse-subtree", ({ instanceKey, host }) => ({ type: "collapseSubtree", instanceKey, host })],
  ["zoom", (ctx) => ({ type: "zoom", nodeId: ctx.nodeId, host: ctx.host })],
  ["zoom-out", (ctx) => ({ type: "zoomOut", host: ctx.host })],
  ["line-up", (ctx) => crossRowIntent(ctx, "ArrowUp")],
  ["line-down", (ctx) => crossRowIntent(ctx, "ArrowDown")],
  // Popups handle Escape before delegating; bare Escape leaves the text.
  ["select", (ctx) => ({ type: "leaveText", nodeId: ctx.nodeId, instanceKey: ctx.instanceKey })],
]);

/**
 * The intent a chord means on this row under `keymap` (the editing
 * context's, `currentKeymap(EDITING_CONTEXT_ID)`), or null to leave the key to
 * the browser. A non-null intent is always claimed with `preventDefault`.
 */
export function mapEditingKey(
  ev: KeyChordEvent,
  ctx: EditingKeyContext,
  keymap: Keymap,
): EditingIntent | null {
  const binding = keymap.resolve(ev);
  if (binding === undefined) return null;
  const { run } = binding.value;
  if (!("intent" in run)) return keyCallOf(run, ctx.nodeId);
  const intent = EDITING_INTENTS.get(run.intent)?.(ctx) ?? null;
  if (intent === null || !keepsItsPlace(intent.type, ctx)) return intent;
  // Tab goes on through the page, to what the row offers; no other key is the text's here.
  return ev.key === "Tab" ? null : CLAIM;
}
