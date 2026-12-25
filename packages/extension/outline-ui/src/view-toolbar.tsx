import { useCallback, useState } from "react";
import { MagnifyingGlassIcon } from "@phosphor-icons/react";
import { queryTextOf } from "@kb/model";
import {
  browserHost,
  cn,
  useViewSettingsFrame,
  useFrameViews,
  ViewOptionsGlyph,
  useRowTab,
} from "@kb/ui-sdk";
import { type FrameViewKey, localIdOf } from "@kb/views";
import { useOutlineNode } from "./outline.store";
import { queryBuilderId, setQueryBuilderOpen, useQueryBuilderOpen } from "./query-builder/open";

interface ViewToolbarProps {
  frameId: string;
  /** The view the frame's children are shown in now; null while none is provided. */
  view: FrameViewKey | null;
  className?: string;
  /**
   * Modes and settings wait behind a single gear until expanded on demand
   * (or while this frame's settings popover is open): on a list page's head,
   * and on a row where nothing hovers.
   */
  tucked?: boolean;
}

/**
 * The bar's frame. The tucked gear stands in the same frame as the open bar,
 * around a button of the bar's height, so opening or closing it moves
 * nothing under it.
 */
const BAR_FRAME = "rounded-md border border-foreground/[0.06] bg-foreground/[0.04] p-0.5";

/**
 * A button's label, bold while it is the one chosen. Its box is always as
 * wide as its bold words (an invisible bold copy under them), so choosing
 * a view moves nothing beside it.
 */
function SteadyLabel({
  text,
  strong,
  className,
}: {
  text: string;
  strong: boolean;
  className?: string;
}) {
  return (
    <span
      data-label={text}
      className={cn(
        "inline-flex flex-col whitespace-nowrap after:invisible after:h-0 after:overflow-hidden after:font-semibold after:content-[attr(data-label)] after:select-none",
        strong && "font-semibold",
        className,
      )}
    >
      {text}
    </span>
  );
}

/** On a query node, the button that opens and closes its query builder (`query-builder/open.ts`). */
function QueryToggle({ frameId, open }: { frameId: string; open: boolean }) {
  const tab = useRowTab();
  return (
    <button
      type="button"
      tabIndex={tab}
      className={cn(
        "flex items-center gap-1 rounded-xs px-2 py-0.5 text-label font-medium transition-colors cursor-pointer",
        open
          ? "bg-background text-foreground shadow-edge"
          : "text-foreground/50 hover:bg-foreground/[0.04] hover:text-foreground/80",
      )}
      data-query-toggle={frameId}
      aria-expanded={open}
      aria-controls={open ? queryBuilderId(frameId) : undefined}
      title={open ? "Hide query" : "Edit query"}
      onClick={(e) => {
        e.stopPropagation();
        setQueryBuilderOpen(frameId, !open);
      }}
    >
      <MagnifyingGlassIcon size={12} weight={open ? "bold" : "regular"} />
      <SteadyLabel text="Query" strong={open} />
    </button>
  );
}

/**
 * A frame's settings, beside it: one button per frame view provided, in its
 * picker's order (the stored name is the key's local id); on a query node,
 * the toggle that opens its query builder; and its filters.
 */
export function ViewToolbar({ frameId, view, className, tucked = false }: ViewToolbarProps) {
  const options = useFrameViews();
  const settingsOpen = useViewSettingsFrame() === frameId;
  const setViewSettingsFrame = browserHost().setViewSettingsFrame;
  const query = queryTextOf(useOutlineNode(frameId));
  const queryOpen = useQueryBuilderOpen(frameId, query);
  const [expanded, setExpanded] = useState(false);
  const showChrome = !tucked || expanded || settingsOpen;
  const tab = useRowTab();

  const handleSelect = useCallback(
    (next: FrameViewKey, e: React.MouseEvent) => {
      e.stopPropagation();
      if (next !== view) {
        void browserHost().writes.setFrameView(frameId, next);
      }
    },
    [frameId, view],
  );

  if (!showChrome) {
    return (
      <div className={cn("inline-flex", BAR_FRAME, className)}>
        <button
          type="button"
          tabIndex={tab}
          className="flex h-6 w-6 items-center justify-center rounded-xs text-foreground/40 hover:bg-foreground/[0.04] hover:text-foreground/70"
          data-view-toolbar-gear="true"
          data-frame-id={frameId}
          aria-expanded={false}
          title="View options"
          aria-label="View options"
          onClick={(e) => {
            e.stopPropagation();
            setExpanded(true);
          }}
        >
          <ViewOptionsGlyph size={14} />
        </button>
      </div>
    );
  }

  return (
    <div
      className={cn(
        "view-toolbar relative inline-flex max-w-full items-center gap-0.5 overflow-x-auto select-none",
        BAR_FRAME,
        className,
      )}
      data-view-toolbar="true"
      data-frame-id={frameId}
      data-active-mode={view === null ? undefined : localIdOf(view)}
      data-tucked={tucked ? "true" : undefined}
    >
      {options.map(({ key: option, picker }) => (
        <button
          key={option.id}
          type="button"
          tabIndex={tab}
          className={cn(
            "flex shrink-0 items-center gap-1 rounded-xs px-2 py-0.5 text-label font-medium transition-colors cursor-pointer",
            view === option
              ? "bg-background text-foreground shadow-edge"
              : "text-foreground/50 hover:bg-foreground/[0.04] hover:text-foreground/80",
          )}
          data-mode-button={localIdOf(option)}
          aria-label={option.label}
          title={option.label}
          onClick={(e) => handleSelect(option, e)}
        >
          <span aria-hidden="true">{picker.glyph}</span>
          {/* In a host with little room (its `viewbar` container), glyphs only: one row, never split. */}
          <SteadyLabel
            text={option.label}
            strong={view === option}
            className="@max-[30rem]/viewbar:hidden"
          />
        </button>
      ))}
      {query !== null && <QueryToggle frameId={frameId} open={queryOpen} />}
      <button
        type="button"
        tabIndex={tab}
        className={cn(
          "flex h-6 w-6 items-center justify-center rounded-xs text-foreground/40 hover:bg-foreground/[0.04] hover:text-foreground/70",
          settingsOpen && "bg-background text-foreground shadow-edge",
        )}
        data-view-settings-button="true"
        aria-expanded={settingsOpen}
        title="View settings"
        aria-label="View settings"
        onClick={(e) => {
          e.stopPropagation();
          setViewSettingsFrame(settingsOpen ? null : frameId);
        }}
      >
        <ViewOptionsGlyph size={12} weight={settingsOpen ? "bold" : "regular"} />
      </button>
      {tucked ? (
        <button
          type="button"
          tabIndex={tab}
          className="flex h-6 w-6 items-center justify-center rounded-xs text-foreground/30 hover:text-foreground/60"
          // Open, the bar is what this button opened: it stays while it is.
          aria-expanded
          title="Collapse view options"
          aria-label="Collapse view options"
          onClick={(e) => {
            e.stopPropagation();
            setExpanded(false);
            if (settingsOpen) setViewSettingsFrame(null);
          }}
        >
          ×
        </button>
      ) : null}
    </div>
  );
}
