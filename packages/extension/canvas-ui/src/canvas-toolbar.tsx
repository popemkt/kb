import { useRef, useState, type RefObject } from "react";
import { CaretRightIcon } from "@phosphor-icons/react";
import {
  type CanvasProjectionKind,
  TOOL_FAMILIES,
  type CanvasTool,
  type CanvasToolFamily,
} from "@kb/canvas";
import { familyOf, lastOf, type ToolState } from "./canvas-tool";

import { cn, useAnchoredPosition, useDismiss } from "@kb/ui-sdk";
import { STAGE_CHROME, STRIP_BOTTOM } from "./canvas-stage-layout";
import { CanvasToolSheet } from "./canvas-tool-sheet";
import { shortcutHint } from "./canvas-keymap";
import { ProjectionToggle, ToolButton } from "./canvas-tool-buttons";
import { STRIP, TOOL_LOOKS, type StripEntry } from "./canvas-tool-looks";

export interface CanvasToolbarProps {
  /** The stage is compact (`compactStage`): one row along the bottom, the rest behind More. */
  compact: boolean;
  projection: CanvasProjectionKind;
  onProjectionChange: (projection: CanvasProjectionKind) => void;
  toolState: ToolState;
  onToolChange: (tool: CanvasTool) => void;
  onToolDoubleClick: (tool: CanvasTool) => void;
}

/** What each family's picker is called. */
const FAMILY_LOOKS: { readonly [F in CanvasToolFamily]: { readonly label: string } } = {
  shape: { label: "Shapes" },
  solid: { label: "Solids" },
};

type ToolProps = Pick<
  CanvasToolbarProps,
  "compact" | "toolState" | "onToolChange" | "onToolDoubleClick"
>;

/** The strip's one picker, as a family's button has it. */
interface PickerProps {
  /** The family whose picker is open. */
  readonly picking: CanvasToolFamily | null;
  /** The button of that family, which the picker opened from. */
  readonly trigger: RefObject<HTMLButtonElement | null>;
  readonly onPicking: (family: CanvasToolFamily) => void;
}

/**
 * A family's tool (`TOOL_FAMILIES`): one button wearing the tool last
 * picked, which a click picks again and opens the picker with every tool of
 * the family — the solids' box, pillar, sphere, cone, shelf and wall — as
 * tldraw's geo tool does.
 */
function FamilyTool({
  compact,
  family,
  picking,
  trigger,
  onPicking,
  toolState,
  onToolChange,
  onToolDoubleClick,
}: ToolProps & PickerProps & { readonly family: CanvasToolFamily }) {
  const last = lastOf(toolState, family);
  return (
    <ToolButton
      ref={picking === family ? trigger : undefined}
      compact={compact}
      tool={last}
      active={familyOf(toolState.tool) === family}
      sticky={toolState.sticky === true}
      onClick={() => {
        onToolChange(last);
        onPicking(family);
      }}
      onDoubleClick={() => onToolDoubleClick(last)}
    >
      <CaretRightIcon
        size={7}
        weight="bold"
        className="absolute right-0 bottom-0.5 text-foreground/35"
      />
    </ToolButton>
  );
}

/** How far a picker stands off its tool's button, CSS pixels: clear of the strip's edge. */
const PICKER_GAP = 8;

/**
 * A family's picker, beside its button in the column, or over the row along
 * the bottom as marks a finger reaches, four across; in view whole, or
 * scrolling inside itself (`useAnchoredPosition`). It stands beside the
 * strip in the page, not in it: the strip's own look (its blur, its
 * transform) would otherwise be what a fixed box is placed in.
 */
function FamilyPicker({
  compact,
  family,
  trigger,
  toolState,
  onToolChange,
  onClose,
}: Pick<ToolProps, "compact" | "toolState" | "onToolChange"> & {
  readonly family: CanvasToolFamily;
  readonly trigger: RefObject<HTMLButtonElement | null>;
  readonly onClose: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  // The tool's button is its trigger: its click toggles the picker.
  useDismiss(true, { inside: [panel], trigger }, onClose);
  const place = useAnchoredPosition(trigger, panel, true, {
    side: compact ? "under" : "beside",
    gap: PICKER_GAP,
  });
  const last = lastOf(toolState, family);
  const hint = shortcutHint({ type: "tool", tool: family });
  return (
    <div
      ref={panel}
      role="menu"
      aria-label={FAMILY_LOOKS[family].label}
      data-testid={`canvas-${family}-picker`}
      className={cn(
        "fixed z-30 overflow-y-auto rounded-lg border border-border bg-popover/95 p-1 shadow-floating backdrop-blur-sm",
        compact ? "grid w-max grid-cols-4 gap-0.5" : "flex flex-col gap-0.5",
      )}
      style={place}
    >
      {TOOL_FAMILIES[family].map((preset) => (
        <button
          key={preset}
          type="button"
          role="menuitemradio"
          aria-checked={preset === last}
          aria-label={TOOL_LOOKS[preset].label}
          data-tool={preset}
          className={cn(
            "flex shrink-0 items-center gap-2 rounded-md text-ui text-foreground/65 transition-colors",
            "hover:bg-foreground/5 hover:text-foreground/90",
            compact ? "h-10 w-10 justify-center" : "h-8 pr-3 pl-2",
            preset === last && "bg-foreground/8 text-foreground/90",
          )}
          onClick={() => {
            onToolChange(preset);
            onClose();
          }}
        >
          {TOOL_LOOKS[preset].icon}
          {!compact && TOOL_LOOKS[preset].label}
        </button>
      ))}
      {hint !== "" && !compact && (
        <div className="px-2 pt-1 pb-0.5 text-label text-foreground/35">
          {hint} picks the last one
        </div>
      )}
    </div>
  );
}

/** One entry of the strip: a tool's button, or a family's. */
function StripButton({
  entry,
  ...props
}: ToolProps & PickerProps & { readonly entry: StripEntry }) {
  const { compact, toolState, onToolChange, onToolDoubleClick } = props;
  if ("family" in entry) return <FamilyTool family={entry.family} {...props} />;
  const { tool } = entry;
  return (
    <ToolButton
      compact={compact}
      tool={tool}
      active={toolState.tool === tool}
      sticky={toolState.sticky === true}
      onClick={() => onToolChange(tool)}
      onDoubleClick={() => onToolDoubleClick(tool)}
    />
  );
}

/**
 * The strip of tools. On a wide stage it stands down the stage's left
 * edge, within the stage: where the stage is too short for one column (a
 * side panel's), it wraps into a second rather than running over the page
 * strip above. On a compact stage it is one row along the bottom, clear of
 * the safe area, holding the strip's first tools and More, which opens the
 * rest and the projection toggle (`CanvasToolSheet`).
 */
export function CanvasToolbar(props: CanvasToolbarProps) {
  const { compact } = props;
  const shown = compact ? STRIP.filter((entry) => entry.more !== true) : STRIP;
  const [family, setFamily] = useState<CanvasToolFamily | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  // A family gone behind More as the stage turned compact has no button to pick from.
  const picking = shown.some((entry) => "family" in entry && entry.family === family)
    ? family
    : null;
  return (
    <>
      <div
        className={cn(
          "absolute z-20 flex gap-0.5 rounded-lg border border-border bg-popover/95 p-1 shadow-floating backdrop-blur-sm",
          compact
            ? cn(STRIP_BOTTOM, "left-1/2 -translate-x-1/2 flex-row")
            : "top-1/2 left-2 max-h-[calc(100%-1rem)] -translate-y-1/2 flex-col flex-wrap content-start",
        )}
        {...STAGE_CHROME}
        data-testid="canvas-toolbar"
        data-compact={compact ? "" : undefined}
        role="toolbar"
        aria-label="Canvas tools"
      >
        {shown.map((entry) => (
          <StripButton
            key={"tool" in entry ? entry.tool : entry.family}
            entry={entry}
            picking={picking}
            trigger={trigger}
            onPicking={(pressed) => setFamily((was) => (was === pressed ? null : pressed))}
            {...props}
          />
        ))}
        <div
          className={
            compact ? "mx-0.5 my-1.5 w-px bg-foreground/10" : "mx-1.5 my-1 h-px bg-foreground/10"
          }
          role="separator"
        />
        {compact ? <CanvasToolSheet {...props} /> : <ProjectionToggle {...props} />}
      </div>
      {picking !== null && (
        <FamilyPicker
          {...props}
          key={picking}
          family={picking}
          trigger={trigger}
          onClose={() => setFamily(null)}
        />
      )}
    </>
  );
}
