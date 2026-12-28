/**
 * How the state of the node a reference names is drawn (`RefState`;
 * DESIGN-UI.md → References to what is deleted). It is decided here for the
 * inline tree's pill (`md-edit.ts`) and for every surface that draws a name
 * itself (`RefName`), so a node in Trash, and one that is gone, looks and
 * sounds the same wherever it is still named.
 */
import { DELETED, type RefState } from "@kb/model";

/** The state a reference's element wears, which `tokens.css` gives its look. */
const REF_STATE_ATTR = "data-ref-state";

/** What a reference's element wears for its state, and what is said after its name. */
export interface RefStateLook {
  readonly attrs: Readonly<Record<string, string>>;
  /** Heard and not seen: the eye has the look. "" where the name says all there is. */
  readonly said: string;
}

const LIVE: RefStateLook = { attrs: {}, said: "" };

/** The words for a node that is in Trash: a reference's tooltip, and what a page says of one opened. */
const IN_TRASH = "In Trash";

/** How a reference that reads as `name` is drawn in `state`. */
export function refStateLook(state: RefState, name: string): RefStateLook {
  if (state === "live") return LIVE;
  if (state === "trashed")
    return { attrs: { [REF_STATE_ATTR]: state, title: IN_TRASH }, said: `, ${IN_TRASH}` };
  // With no name kept, the word it reads as says it already.
  if (name === DELETED) return { attrs: { [REF_STATE_ATTR]: state }, said: "" };
  return { attrs: { [REF_STATE_ATTR]: state, title: "Deleted" }, said: `, ${DELETED}` };
}
