/**
 * A place off the outline that takes rows dragged onto it (DESIGN-UI.md →
 * Outline editor, "A row moves anywhere"): an element says which node they go
 * under, and the row's drag lights it while a drop there would land.
 */
const NODE = "data-drop-node";
const LIT = "data-drop-lit";

/** What marks an element a drop on which puts rows under `nodeId`; nothing for no node. */
export const dropPlaceProps = (nodeId: string | undefined) =>
  nodeId === undefined ? {} : { [NODE]: nodeId };

/** The classes a place is lit with: an edge as well as a ground, so not by colour alone. */
export const DROP_LIT =
  "data-drop-lit:bg-primary/8 data-drop-lit:text-foreground data-drop-lit:outline-2 data-drop-lit:-outline-offset-2 data-drop-lit:outline-primary";

/** The place the pointer at (`x`, `y`) is over, and the node it is for. */
export function dropPlaceAt(
  x: number,
  y: number,
): { readonly place: Element; readonly nodeId: string } | null {
  const place = document.elementFromPoint(x, y)?.closest(`[${NODE}]`) ?? null;
  const nodeId = place?.getAttribute(NODE) ?? null;
  return place === null || nodeId === null ? null : { place, nodeId };
}

/** Light `place`, or let go of its light. */
export function lightDropPlace(place: Element, isLit: boolean): void {
  place.toggleAttribute(LIT, isLit);
}
