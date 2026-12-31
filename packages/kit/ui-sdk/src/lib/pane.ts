/**
 * Which pane a point of the tree is drawn in. The workspace arranges panes
 * (DESIGN-UI.md → Panes and layouts); each pane's body provides its id here,
 * so a view reports its screen, follows a link or opens a node beside itself
 * for its own pane without being told which one by its host.
 */
import { createContext, useContext } from "react";

/** The pane every tab starts with, and the one a tree outside any pane belongs to. */
export const MAIN_PANE = "main";

export const PaneContext = createContext<string>(MAIN_PANE);

/** The pane the caller is drawn in. */
export function usePane(): string {
  return useContext(PaneContext);
}

/**
 * The page view and subject node this pane currently shows as its own page
 * (e.g. `/node/<id>` or `/node/<id>/<view>`). Embedded views (`inline`,
 * `preview`, `row`) inherit it without replacing it, so a tag chip's
 * "Open in …" action knows whether navigating the pane would change anything.
 */
export interface PanePage {
  readonly view: string;
  readonly nodeId: string;
}

export const PanePageContext = createContext<PanePage | null>(null);

/** The view and subject node this pane shows as its own page, or null. */
export function usePanePage(): PanePage | null {
  return useContext(PanePageContext);
}
