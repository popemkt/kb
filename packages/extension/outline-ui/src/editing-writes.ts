/**
 * The outline's own gestures over the page's write path: the writes are the
 * write path's (`mutations`), and what the outline adds is what it draws: a
 * row is made only where its view shows it, holding what the view asks
 * there, and "the row above" is the one the outline draws above (r1 D09).
 */
import { queryDefOf } from "@kb/model";
import { heldUnder, planFrameRow } from "./frame-add";
import { outlineNodes, outlineSource, useOutlineStore } from "./outline.store";
import {
  browserHost,
  declined,
  may,
  toggleOffer,
  frameViewOf,
  rowTextOf,
  shownNodeId,
  type FrameSubject,
  type HeldFromStart,
  type RowCondition,
  WORKSPACE_ROOT_ID,
} from "@kb/ui-sdk";

/**
 * What a row with `text` made at a place holds from the start: what the view
 * that lays the place out asks of its rows there, as the add row there fills it
 * (DESIGN-UI.md → Adding to a frame). Beside the row drawn at `instanceKey`
 * that is its filter and its group's value (`VisibleInstance.beside`); under
 * `parentId`, with no row named, its filter. Null, with a toast that says
 * why, when such a row would not be shown there.
 */
function heldThere(
  parentId: string,
  instanceKey: string | undefined,
  text: string,
): HeldFromStart | null {
  if (declined(may({ kind: "children", id: parentId }))) return null;
  const { instanceAt, frameViews } = useOutlineStore.getState();
  if (instanceKey !== undefined)
    return heldUnder(parentId, instanceAt(instanceKey)?.beside ?? [], text);
  const views = frameViews().map((view) => view.key);
  const view = frameViewOf(outlineNodes().get(parentId), browserHost().schema(), views);
  return heldUnder(parentId, view?.params.filters ?? [], text);
}

/** The node row `id` is under. */
const parentOf = (id: string): string => outlineNodes().get(id)?.parentId ?? WORKSPACE_ROOT_ID;

/**
 * Tana transient create: mint a real empty node (root, first child, or after
 * sibling, beside its instance when that is named), focused at offset 0. The
 * write marks it transient (`markTransient`). Null when none is made.
 */
export async function createTransientNode(
  parentId: string,
  afterSiblingId: string | null,
  instanceKey?: string,
): Promise<string | null> {
  const held = heldThere(parentId, instanceKey, "");
  return held === null
    ? null
    : browserHost().writes.createEmptyNode(parentId, afterSiblingId, held);
}

/**
 * A transient first row of `parentId`, focused: Enter from a page's title
 * opens one above whatever the page holds, as Tana's does.
 */
export async function createFirstChild(parentId: string): Promise<string | null> {
  const [first] = outlineNodes().get(parentId)?.children ?? [];
  return first === undefined ? createTransientNode(parentId, null) : createNodeBefore(first);
}

/** A transient last row of `parentId`, focused. */
export function createLastChild(parentId: string): Promise<string | null> {
  return createTransientNode(parentId, outlineNodes().get(parentId)?.children.at(-1) ?? null);
}

/** A transient sibling directly ABOVE the anchor, focused ('O' key), beside its instance when that is named. */
export async function createNodeBefore(
  beforeId: string,
  instanceKey?: string,
): Promise<string | null> {
  const held = heldThere(parentOf(beforeId), instanceKey, "");
  return held === null ? null : browserHost().writes.createEmptyNodeBefore(beforeId, held);
}

/** Enter: split row `id` at `cursor` (`PageWrites.splitNode`), or say why the new row could not be one there. */
export function splitRow(
  id: string,
  cursor: number | "end",
  instanceKey: string,
): Promise<string | null> {
  const node = outlineNodes().get(id);
  const shown = node === undefined ? id : shownNodeId(node);
  return browserHost().writes.splitNode(id, cursor, instanceKey, ({ under, text }) =>
    under ? heldThere(shown, undefined, text) : heldThere(parentOf(id), instanceKey, text),
  );
}

/**
 * Backspace-merge. With the row's instance, the target is what the outline
 * draws directly above the caret: a preceding sibling with expanded children
 * merges into its deepest last descendant.
 */
export async function mergeWithPrevious(id: string, instanceKey?: string): Promise<void> {
  const previous =
    instanceKey === undefined
      ? null
      : (useOutlineStore.getState().getPreviousVisibleInstance(instanceKey)?.nodeId ?? null);
  if (previous !== null && declined(may({ kind: "text", id: previous }))) return;
  await browserHost().writes.mergeWithPrevious(id, previous);
}

/**
 * Toggle the boxes of the rows `nodeIds` together (DESIGN-UI.md → A tag's
 * box): each row's box is the node its text is, a reference's target for a
 * reference. Every gesture that toggles a row's box comes here: its click,
 * ⌘Enter on the row being edited, or on the rows selected.
 */
export function toggleRowChecks(nodeIds: readonly string[]): Promise<boolean> {
  const source = outlineSource();
  const targets = nodeIds.map((id) => rowTextOf(source, id).textNodeId);
  return declined(toggleOffer(targets).offer)
    ? Promise.resolve(false)
    : browserHost().writes.toggleChecks(targets);
}

/**
 * Once the query `queryId` has answered the graph as it is now: a result is
 * drawn only then, so a row just added is opened after it, not before.
 */
async function answered(queryId: string): Promise<void> {
  const edn = queryDefOf(outlineNodes().get(queryId))?.edn;
  const queries = browserHost().graph.state().queries;
  if (edn !== undefined && queries !== null) await queries.ask(edn);
}

/**
 * A row where a frame view asks for one (`FrameSubject.addRow`, DESIGN-UI.md
 * → Adding to a frame): empty, carrying what makes it a row of the frame
 * there (`planFrameRow`), or none and a toast that says why. It is transient
 * like any row the outline mints, and opens its text at the instance the
 * frame draws it at (`rowKey`): a query's result shows once the query answers
 * it, so the bare id names no row drawn yet.
 */
export async function addFrameRow(
  frame: Pick<FrameSubject, "frameId" | "isQuerySource" | "rowKey">,
  where: readonly RowCondition[],
): Promise<string | null> {
  const add = await planFrameRow({ frame, where });
  const id = add === null ? null : await browserHost().writes.addMatchingNode(add);
  if (add === null || id === null) return null;
  const { markTransient, activateNode } = useOutlineStore.getState();
  markTransient(id);
  if (frame.isQuerySource) await answered(frame.frameId);
  activateNode(id, 0, frame.rowKey(id));
  return id;
}
