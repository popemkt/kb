/**
 * The outline's move of rows anywhere (DESIGN-UI.md → Outline editor, "A row
 * moves anywhere"), the one both Move to… and a drag make: the rows go as
 * one write (`PageWrites.moveNodes`), and the selection goes with them where
 * they are drawn, to the references they left, or else to the row before
 * where they were, as after Delete. It then says where they went
 * (`aboutToWrite`), which a page that shows them there need not.
 */
import { aboutToWrite, browserHost, type MovePlace, nameIn, textOr } from "@kb/ui-sdk";
import { useOutlineStore } from "./outline.store";

/**
 * Move `ids`, whose rows run from instance `firstKey` to `lastKey`, to
 * `place`, leaving a reference behind each when `leaveReferences`.
 */
export async function moveRows(
  ids: readonly string[],
  rows: { readonly firstKey: string; readonly lastKey: string },
  place: MovePlace,
  leaveReferences: boolean,
): Promise<void> {
  const head = ids[0];
  const tail = ids.at(-1);
  if (head === undefined || tail === undefined) return;
  const store = useOutlineStore.getState();
  const moved = new Set(ids);
  // The row before them (else after them) that stays where it is.
  let fallback = store.getPreviousVisibleInstance(rows.firstKey);
  while (fallback !== null && moved.has(fallback.nodeId)) {
    fallback = store.getPreviousVisibleInstance(fallback.instanceKey);
  }
  fallback ??= store.getNextVisibleInstance(rows.lastKey);
  const say = aboutToWrite();
  const made = await browserHost().writes.moveNodes(ids, place, leaveReferences);
  if (made === null) return;
  const after = useOutlineStore.getState();
  // The references they left are where they were; else the rows, where they went.
  after.selectRange(made.references[0] ?? head, made.references.at(-1) ?? tail);
  const shown = made.references.length > 0 || useOutlineStore.getState().selectedRows().length > 0;
  // Not drawn where they went: the selection stays near where they were.
  if (!shown) after.selectNode(fallback?.nodeId ?? null, fallback?.instanceKey);
  const where =
    place.parent === null
      ? "the top level"
      : textOr(nameIn(browserHost().schema(), place.parent), "a node");
  say(`${ids.length === 1 ? "Moved" : `Moved ${ids.length} nodes`} to ${where}`, shown);
}
