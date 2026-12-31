import { FunnelIcon, MagnifyingGlassIcon, SlidersHorizontalIcon } from "@phosphor-icons/react";
import { queryTextOf } from "@kb/model";
import { browserHost, cn, IconButton, Reveal, useFrameViews } from "@kb/ui-sdk";
import { type FrameViewKey, localIdOf } from "@kb/views";
import { useOutlineNode } from "./outline.store";
import { type ToolbarShown, useViewToolbarShown, viewToolbarId } from "./view-toolbar-shown";
import { queryBuilderId, setQueryBuilderOpen, useQueryBuilderOpen } from "./query-builder/open";

export function QueryButton({ frameId, query }: { frameId: string; query: string }) {
  const open = useQueryBuilderOpen(frameId, query);
  return (
    <IconButton
      icon={MagnifyingGlassIcon}
      size="md"
      weight={open ? "bold" : "regular"}
      label={open ? "Hide query" : "Edit query"}
      className={cn(open && "text-foreground")}
      data-query-toggle={frameId}
      aria-expanded={open}
      aria-controls={open ? queryBuilderId(frameId) : undefined}
      onClick={() => setQueryBuilderOpen(frameId, !open)}
    />
  );
}

interface Frame {
  frameId: string;
  view: FrameViewKey | null;
}

/** A filtered view always shows its funnel, even when the toolbar is closed. */
export function ViewButton({ frameId, view, toolbar }: Frame & { toolbar: ToolbarShown }) {
  const views = useFrameViews();
  const shown = view === null ? undefined : views.find(({ key }) => key === view);
  const { shown: open, filtered } = toolbar;
  return (
    <IconButton
      icon={filtered ? FunnelIcon : (shown?.picker.icon ?? SlidersHorizontalIcon)}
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
  );
}

/** The page's own controls stay in sight on touch screens. */
export function ViewControl({ frameId, view, by }: Frame & { by: "header" | null }) {
  const toolbar = useViewToolbarShown(frameId);
  const query = queryTextOf(useOutlineNode(frameId));
  return (
    <Reveal
      by={toolbar.filtered ? null : by}
      touch="rest"
      className="kb-view-control select-none"
      data-view-control={frameId}
      data-active-mode={view === null ? undefined : localIdOf(view)}
      onClick={(e) => e.stopPropagation()}
    >
      {query !== null && <QueryButton frameId={frameId} query={query} />}
      <ViewButton frameId={frameId} view={view} toolbar={toolbar} />
    </Reveal>
  );
}
