/**
 * An action as the page's history holds it: what takes a write back, or makes
 * it again, and which empty rows its place counts, since such a row goes again
 * by itself once it is left (DESIGN-UI.md → A row left empty goes).
 */
import type { ActionRequest } from "@kb/contracts";

/** One action of a step of the history. */
export interface HistoryAction extends ActionRequest {
  /** The empty rows ahead of the place it gives a node, which its `position` counts. */
  readonly counts?: readonly string[];
}

/** `action`, whose place counts the empty rows `counts`, if any. */
export const counting = (action: ActionRequest, counts: readonly string[]): HistoryAction =>
  counts.length === 0 ? action : { ...action, counts };

/** `action` with its place one nearer the start where that counted the row `id`, which has gone. */
export function uncounted(action: HistoryAction, id: string): HistoryAction {
  const { input, counts } = action;
  if (counts?.includes(id) !== true || typeof input !== "object" || input === null) return action;
  if (!("position" in input && typeof input.position === "number")) return action;
  return counting(
    { id: action.id, input: { ...input, position: input.position - 1 } },
    counts.filter((counted) => counted !== id),
  );
}

/** `actions` as they are written: what they count is the history's to know. */
export const requestsOf = (actions: readonly HistoryAction[]): ActionRequest[] =>
  actions.map(({ id, input }) => ({ id, input }));
