import { useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { MagnifyingGlassIcon, XIcon } from "@phosphor-icons/react";
import { queryTextOf } from "@kb/model";
import {
  browserHost,
  cn,
  IconButton,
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
 * A button of the bar is a finger wide to a finger, and the bar's line high.
 * Its views scroll and cut what stands out of them, so each is drawn that
 * size (the lone gear is not: `kb-finger-targets`).
 */
const FINGER_WIDE = "pointer-coarse:min-h-6 pointer-coarse:min-w-11";

/** A button of the bar that is chosen, or whose popover is open. */
const CHOSEN = "bg-background text-foreground shadow-edge";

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

interface BarButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type"> {
  readonly chosen: boolean;
  readonly glyph: ReactNode;
  /** Its words, which may be left out where there is little room. */
  readonly text: string;
  readonly textClassName?: string;
}

/** A button of the bar with a glyph and its words. */
function BarButton({ chosen, glyph, text, textClassName, ...rest }: BarButtonProps) {
  const tab = useRowTab();
  return (
    <button
      type="button"
      tabIndex={tab}
      className={cn(
        "flex shrink-0 items-center justify-center gap-1 rounded-xs px-2 py-0.5 text-label font-medium transition-colors cursor-pointer",
        chosen
          ? CHOSEN
          : "text-faint-foreground hover:bg-foreground/[0.04] hover:text-muted-foreground",
        FINGER_WIDE,
      )}
      {...rest}
    >
      {glyph}
      <SteadyLabel text={text} strong={chosen} className={textClassName} />
    </button>
  );
}

/** On a query node, the button that opens and closes its query builder (`query-builder/open.ts`). */
function QueryToggle({ frameId, open }: { frameId: string; open: boolean }) {
  return (
    <BarButton
      chosen={open}
      glyph={<MagnifyingGlassIcon size={12} weight={open ? "bold" : "regular"} />}
      text="Query"
      data-query-toggle={frameId}
      aria-expanded={open}
      aria-controls={open ? queryBuilderId(frameId) : undefined}
      title={open ? "Hide query" : "Edit query"}
      onClick={(e) => {
        e.stopPropagation();
        setQueryBuilderOpen(frameId, !open);
      }}
    />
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
  const frame = useRef<HTMLDivElement>(null);

  /**
   * A press that opens or closes the bar. Where that takes away the button
   * that held the keyboard, the first one drawn in its place has it: the
   * views when the bar opens, the gear when it closes.
   */
  const press = (e: React.MouseEvent<HTMLElement>, change: () => void) => {
    e.stopPropagation();
    const pressed = e.currentTarget;
    const held = pressed === document.activeElement;
    flushSync(change);
    if (held && !pressed.isConnected) frame.current?.querySelector("button")?.focus();
  };

  if (tucked && !expanded && !settingsOpen) {
    return (
      <div ref={frame} className={cn("inline-flex kb-finger-targets", BAR_FRAME, className)}>
        <IconButton
          size="md"
          icon={ViewOptionsGlyph}
          weight="regular"
          label="View options"
          data-view-toolbar-gear="true"
          data-frame-id={frameId}
          aria-expanded={false}
          onClick={(e) => press(e, () => setExpanded(true))}
        />
      </div>
    );
  }

  return (
    <div
      ref={frame}
      className={cn(
        "view-toolbar relative inline-flex max-w-full items-center gap-0.5 select-none",
        BAR_FRAME,
        className,
      )}
      data-view-toolbar="true"
      data-frame-id={frameId}
      data-active-mode={view === null ? undefined : localIdOf(view)}
      data-tucked={tucked ? "true" : undefined}
    >
      {/* The views scroll where they do not fit, and the bar's own buttons stay in sight. */}
      <div className="-m-0.75 flex min-w-0 items-center gap-0.5 overflow-x-auto p-0.75">
        {options.map(({ key: option, picker: { icon: Icon } }) => (
          <BarButton
            key={option.id}
            chosen={view === option}
            aria-pressed={view === option}
            glyph={
              Icon === undefined ? null : (
                <Icon size={12} weight={view === option ? "bold" : "regular"} aria-hidden />
              )
            }
            text={option.label}
            // In a host with little room (its `viewbar` container), icons only: one row, never split.
            textClassName={cn(Icon !== undefined && "@max-[30rem]/viewbar:hidden")}
            data-mode-button={localIdOf(option)}
            aria-label={option.label}
            title={option.label}
            onClick={(e) => {
              e.stopPropagation();
              if (option !== view) void browserHost().writes.setFrameView(frameId, option);
            }}
          />
        ))}
      </div>
      {query !== null && <QueryToggle frameId={frameId} open={queryOpen} />}
      <IconButton
        size="md"
        icon={ViewOptionsGlyph}
        weight={settingsOpen ? "bold" : "regular"}
        label="View settings"
        className={cn(FINGER_WIDE, settingsOpen && CHOSEN)}
        data-view-settings-button="true"
        aria-expanded={settingsOpen}
        onClick={(e) => press(e, () => setViewSettingsFrame(settingsOpen ? null : frameId))}
      />
      {tucked ? (
        <IconButton
          size="md"
          icon={XIcon}
          label="Collapse view options"
          className={FINGER_WIDE}
          // Open, the bar is what this button opened: it stays while it is.
          aria-expanded
          onClick={(e) =>
            press(e, () => {
              setExpanded(false);
              if (settingsOpen) setViewSettingsFrame(null);
            })
          }
        />
      ) : null}
    </div>
  );
}
