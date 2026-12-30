/**
 * An action as the page's history holds it: what takes a write back, or makes
 * it again, and the siblings its place is counted over, since one of them may
 * go by itself once it is left empty (DESIGN-UI.md → A row left empty goes).
 */
import type { ActionRequest } from "@kb/contracts";

/** Which way a press goes through the history. */
export type HistoryDirection = "undo" | "redo";

/** Where a node sits: its place as action input, and the group its position is counted over. */
export interface Placement {
  readonly place: { readonly parent: string | null; readonly position: number };
  readonly among: readonly string[];
}

/** One action of a step of the history. */
export interface HistoryAction extends ActionRequest {
  /** The rows its `position` is counted over, in order, where it gives a node a place. */
  readonly among?: readonly string[];
}

/** `action`, whose place, if it gives one, is counted over the rows `among`. */
export const placedAmong = (action: ActionRequest, among?: readonly string[]): HistoryAction =>
  among === undefined ? action : { ...action, among };

/** A place inside a vanished row now stands where the row stood.
 * A place beside it no longer counts it. */
export function uncounted(action: HistoryAction, id: string, dropped: Placement): HistoryAction {
  const { input, among } = action;
  if (among === undefined || typeof input !== "object" || input === null) return action;
  if (!("position" in input && typeof input.position === "number")) return action;
  if ("parent" in input && input.parent === id) {
    // A child moved out may already be beside the blank. Count it only once.
    const children = new Set(among);
    const siblings = dropped.among.filter((other) => !children.has(other));
    const slot = siblings.indexOf(id);
    return {
      ...action,
      input: { ...input, parent: dropped.place.parent, position: slot + input.position },
      among: siblings.toSpliced(slot, 1, ...among),
    };
  }
  const at = among.indexOf(id);
  if (at < 0 || at >= input.position) return action;
  return {
    id: action.id,
    input: { ...input, position: input.position - 1 },
    among: among.filter((row) => row !== id),
  };
}

/** `actions` as they are written: what they count is the history's to know. */
export const requestsOf = (actions: readonly HistoryAction[]): ActionRequest[] =>
  actions.map(({ id, input }) => ({ id, input }));
