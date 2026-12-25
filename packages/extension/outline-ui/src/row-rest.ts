import { createContext, useContext } from "react";
import { useOutlineStore } from "./outline.store";

/** Whether a row is drawn in a tree of rows (`RowTree`), which has one Tab stop. */
export const InRowTree = createContext(false);

/**
 * Whether the keyboard rests on the row at `instanceKey` (it was last on it,
 * or on something drawn for it), and whether Tab stops at what the row draws:
 * in a tree only while it rests there, anywhere else always.
 */
export function useRowRest(instanceKey: string): { isResting: boolean; holdsTab: boolean } {
  const isResting = useOutlineStore((s) => s.restingKey === instanceKey);
  return { isResting, holdsTab: !useContext(InRowTree) || isResting };
}

/**
 * What a part drawn between a tree's rows and no row itself (a row's fields,
 * its add row) says it is there: an item of the tree at `level`, 0 being the
 * page's own rows. A tree holds only items, or a screen reader drops what is
 * in it. Nothing outside a tree.
 */
export function useRowPart(level: number): { role?: "treeitem"; "aria-level"?: number } {
  return useContext(InRowTree) ? { role: "treeitem", "aria-level": level + 1 } : {};
}
