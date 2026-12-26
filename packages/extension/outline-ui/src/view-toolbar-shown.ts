/**
 * Whether a frame's view toolbar is shown (DESIGN-UI.md → Outline layout,
 * the view toolbar):
 *
 * - **Default:** shown while its view is told to leave rows out or to put
 *   them in an order, so a page never shows fewer rows, or another order,
 *   than its node holds without saying so; else tucked away.
 * - **A person's choice wins** for the rest of the session: showing or
 *   hiding it is the page's screen state (`BrowserHost.viewToolbars`), never
 *   a write to the graph.
 */
import { cn, type FrameView, useFrameView, useViewToolbarChosen } from "@kb/ui-sdk";
import { useOutlineNode } from "./outline.store";

/** The toolbar's element id, which the control that shows it points at (`aria-controls`). */
export const viewToolbarId = (frameId: string): string => `view-toolbar-${frameId}`;

/** The control that shows and hides frame `frameId`'s toolbar, on the page. */
export const viewButtonOf = (frameId: string): string =>
  `[data-view-button][data-frame-id="${CSS.escape(frameId)}"]`;

/** Whether a frame's toolbar is shown, and whether its view leaves rows out. */
interface ToolbarShown {
  readonly shown: boolean;
  readonly filtered: boolean;
}

function toolbarShown(view: FrameView | null, chosen: boolean | undefined): ToolbarShown {
  const filtered = (view?.params.filters ?? []).length > 0;
  const sorted = (view?.params.sort ?? []).length > 0;
  return { shown: chosen ?? (filtered || sorted), filtered };
}

export function useViewToolbarShown(frameId: string): ToolbarShown {
  return toolbarShown(useFrameView(useOutlineNode(frameId)), useViewToolbarChosen(frameId));
}

/**
 * Whether an open row shows its view control even as a plain list: its
 * toolbar is shown, and the control hides it; or its view (`view`) leaves
 * rows out, and the control says so.
 */
export function useViewSaid(frameId: string, view: FrameView | null): boolean {
  const { shown, filtered } = toolbarShown(view, useViewToolbarChosen(frameId));
  return shown || filtered;
}

/** A button of the bar: one box, so nothing in the bar moves as a setting is made. */
export const TOOLBAR_BUTTON = cn(
  "flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-sm",
  "text-faint-foreground transition duration-100 hover:bg-foreground/[0.06] hover:text-foreground",
  "aria-expanded:bg-foreground/[0.08] pointer-coarse:w-11",
);
