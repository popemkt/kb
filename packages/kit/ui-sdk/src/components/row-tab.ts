/**
 * Where Tab stops among a list's rows (DESIGN-UI.md → Outline editor, "One
 * Tab stop"). A row's own controls (its chips, its box, its fields' buttons)
 * are Tab stops only while the row is the one the keyboard is on, so Tab
 * crosses a list of any length in one row's worth of presses. The row says
 * whether it is that row; a control outside any such list always is a stop.
 */
import { createContext, useContext } from "react";

const RowHoldsTab = createContext(true);

/** Says, for the controls drawn in it, whether Tab stops at them now. */
export const RowTabProvider = RowHoldsTab.Provider;

/** The `tabIndex` of a control that a row may draw. */
export function useRowTab(): 0 | -1 {
  return useContext(RowHoldsTab) ? 0 : -1;
}
