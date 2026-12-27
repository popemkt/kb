import { FunnelIcon, MagnifyingGlassIcon, SlidersHorizontalIcon } from "@phosphor-icons/react";
import { queryTextOf } from "@kb/model";
import { browserHost, cn, IconButton, Reveal, useFrameViews } from "@kb/ui-sdk";
import { type FrameViewKey, localIdOf } from "@kb/views";
import { useOutlineNode } from "./outline.store";
import { useViewToolbarShown, viewToolbarId } from "./view-toolbar-shown";
import { queryBuilderId, setQueryBuilderOpen, useQueryBuilderOpen } from "./query-builder/open";

/**
 * A frame's view control: one button, the view its rows are shown in, which
 * opens and closes the view toolbar over them (`view-toolbar`), and on a query node,
 * before it, the one that opens its query. It stands at the end of the
 * frame's own line, which keeps it room, so it covers nothing.
 *
 * It is quiet until the line is pointed at, holds focus or has the bar open
 * (`Reveal`). While the view is filtered it always shows, as a tinted
 * funnel: rows are missing, and this is what says so.
 */
export function ViewControl({
  frameId,
  view,
  by,
}: {
  frameId: string;
  /** The view the frame's children are shown in now; null while none is provided. */
  view: FrameViewKey | null;
  /** The line that shows it (`Reveal`); null draws it at rest. */
  by: "node" | "header" | null;
}) {
  const views = useFrameViews();
  const frame = useOutlineNode(frameId);
  const { shown: open, filtered } = useViewToolbarShown(frameId);
  const query = queryTextOf(frame);
  const queryOpen = useQueryBuilderOpen(frameId, query);
  const shown = view === null ? undefined : views.find(({ key }) => key === view);
  const Glyph = filtered ? FunnelIcon : (shown?.picker.icon ?? SlidersHorizontalIcon);

  return (
    <Reveal
      by={filtered ? null : by}
      // A page draws one of these per open row: a finger sees the row's it is on.
      touch={by === "node" ? "focus" : "rest"}
      className="kb-view-control select-none"
      data-view-control={frameId}
      data-active-mode={view === null ? undefined : localIdOf(view)}
      onClick={(e) => e.stopPropagation()}
    >
      {query === null ? null : (
        <IconButton
          icon={MagnifyingGlassIcon}
          size="md"
          weight={queryOpen ? "bold" : "regular"}
          label={queryOpen ? "Hide query" : "Edit query"}
          className={cn(queryOpen && "text-foreground")}
          data-query-toggle={frameId}
          aria-expanded={queryOpen}
          aria-controls={queryOpen ? queryBuilderId(frameId) : undefined}
          onClick={() => setQueryBuilderOpen(frameId, !queryOpen)}
        />
      )}
      <IconButton
        icon={Glyph}
        size="md"
        weight={open ? "bold" : "regular"}
        label={open ? "Hide view toolbar" : "Show view toolbar"}
        className={cn(open && "text-foreground", filtered && "text-primary hover:text-primary")}
        data-view-button="true"
        data-frame-id={frameId}
        aria-expanded={open}
        aria-controls={open ? viewToolbarId(frameId) : undefined}
        onClick={() => browserHost().viewToolbars.show(frameId, !open)}
      />
    </Reveal>
  );
}
