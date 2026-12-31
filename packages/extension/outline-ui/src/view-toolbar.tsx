/**
 * A frame's view toolbar (DESIGN-UI.md → Outline layout, the view toolbar): one line
 * of the page over the frame's rows, holding the views they can be shown in
 * and the settings of the one they are. It stands in the page, as a query's
 * builder does, so it covers nothing: opening it moves the rows down, and
 * closing it moves them back. The frame's view control (`view-control`)
 * opens and closes it, and so does ⌘K; Escape in it closes it.
 */
import {
  browserHost,
  cn,
  lazy,
  LazyPart,
  indentStyle,
  useFrameView,
  useFrameViews,
  useRowTab,
} from "@kb/ui-sdk";
import { RowsIcon } from "@phosphor-icons/react";
import { OUTLINE_IDS } from "@kb/outline";
import { localIdOf } from "@kb/views";
import { useOutlineNode } from "./outline.store";
import type { ToolbarFrame } from "./view-toolbar-settings";
import {
  TOOLBAR_BUTTON,
  useViewToolbarShown,
  viewButtonOf,
  viewToolbarId,
} from "./view-toolbar-shown";

const ViewToolbarSettings = lazy(() => import("./view-toolbar-settings"));

/** The views provided, in their picker's order: the one the rows are in now is pressed. */
function Views({ frameId, shown }: { frameId: string; shown: string | null }) {
  const tab = useRowTab();
  return (
    <span className="flex items-center" role="group" aria-label="View">
      {useFrameViews().map(({ key, picker: { icon: Glyph } }) => {
        const on = key.id === shown;
        return Glyph === undefined ? null : (
          <button
            key={key.id}
            type="button"
            tabIndex={tab}
            title={key.label}
            aria-label={key.label}
            aria-pressed={on}
            className={cn(TOOLBAR_BUTTON, on && "bg-foreground/[0.07] text-foreground")}
            data-mode-button={localIdOf(key)}
            onClick={() => {
              if (!on) void browserHost().writes.setFrameView(frameId, key);
            }}
          >
            <Glyph size={14} weight={on ? "bold" : "regular"} aria-hidden />
          </button>
        );
      })}
    </span>
  );
}

/** The bar of `frameId`, while it is open; its rows stand under it at `depth`. */
export function ViewToolbar({ frameId, rowIds, depth }: ToolbarFrame & { readonly depth: number }) {
  const { shown } = useViewToolbarShown(frameId);
  const view = useFrameView(useOutlineNode(shown ? frameId : null));
  if (!shown) return null;
  return (
    <div
      id={viewToolbarId(frameId)}
      role="toolbar"
      aria-label="View options"
      className="kb-view-toolbar my-1 flex flex-wrap items-center gap-x-0.5 gap-y-1 border-y border-foreground/[0.08] py-1"
      style={indentStyle(depth)}
      data-view-toolbar={frameId}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key !== "Escape") return;
        e.preventDefault();
        browserHost().viewToolbars.show(frameId, false);
        document.querySelector<HTMLElement>(viewButtonOf(frameId))?.focus();
      }}
    >
      <Views frameId={frameId} shown={view?.key.id ?? null} />
      <span className="mx-1.5 h-3.5 w-px shrink-0 bg-foreground/10" aria-hidden />
      {depth === 0 && (
        <button
          type="button"
          className={cn(
            TOOLBAR_BUTTON,
            "w-auto gap-1 whitespace-nowrap px-2 text-caption pointer-coarse:w-auto pointer-coarse:min-w-11",
          )}
          onClick={() => void browserHost().runCommand(OUTLINE_IDS.arrangeCommand, frameId)}
        >
          <RowsIcon size={14} aria-hidden /> Arrange rows
        </button>
      )}
      {view === null ? null : (
        <LazyPart>
          <ViewToolbarSettings frame={{ frameId, rowIds }} params={view.params} />
        </LazyPart>
      )}
    </div>
  );
}
