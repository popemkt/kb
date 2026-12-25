import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { CheckIcon, PlusIcon } from "@phosphor-icons/react";
import { cn } from "../lib/cn";
import { labelRuns, type PickerRow } from "../lib/picker";
import { useAnchoredPosition } from "./use-anchored-position";

export interface PickerListProps {
  rows: readonly PickerRow[];
  /** The highlighted row (`usePickerKeys`). */
  activeIndex: number;
  /** A row clicked, and whether Alt was held: the picker's alternate pick (`usePickerKeys`). */
  onPick: (row: PickerRow, alternate: boolean) => void;
  /** Hovering a row moves the highlight to it. */
  onHover?: (index: number) => void;
  /**
   * `popover` floats next to the input that owns the query (anchored to
   * `anchorRef` when given: fixed, flipped and clamped to the viewport);
   * `inline` is the list slot of a panel that is already a popover.
   */
  placement: "popover" | "inline";
  /** How many rows stand side by side, as tiles of a name each (`usePickerKeys`). */
  columns?: number;
  /** Its height, where the panel it is in sets one. */
  className?: string;
  anchorRef?: RefObject<HTMLElement | null>;
  /** What the create row says for a name (`Create tag "x"`). */
  createLabel?: (name: string) => string;
  /** What leads a row's label: a glyph, or an option's live preview (`useOptionPreview`). */
  leadOf?: (row: PickerRow) => ReactNode;
  /** Shown in place of rows when there are none. Absent: an empty list renders nothing. */
  emptyText?: string;
  /** A line of key hints under the rows. */
  hint?: string;
  "aria-label"?: string;
}

const defaultCreateLabel = (name: string): string => `Create “${name}”`;

/**
 * The one picker list: every surface that asks "which node?" draws its
 * candidates with this (see `lib/picker`). It renders what the engine
 * decided — rows, where the query matched, what is already picked, the
 * create row, the highlight — and decides nothing.
 *
 * A mousedown in the list is swallowed, so the input that owns the query
 * keeps focus (and its blur never races the pick); a row's click picks.
 */
export function PickerList({
  rows,
  activeIndex,
  onPick,
  onHover,
  placement,
  columns = 1,
  className,
  anchorRef,
  createLabel = defaultCreateLabel,
  leadOf,
  emptyText,
  hint,
  "aria-label": ariaLabel,
}: PickerListProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const noAnchor = useRef<HTMLElement | null>(null);
  const anchored = placement === "popover" && anchorRef !== undefined;
  const place = useAnchoredPosition(anchorRef ?? noAnchor, listRef, anchored);
  // The highlight is kept in view as keys move it; under the pointer it already is.
  useEffect(() => {
    const active = listRef.current?.querySelectorAll('[role="option"]')[activeIndex];
    if (active?.matches(":hover") === false) active.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);
  if (rows.length === 0 && emptyText === undefined) return null;
  // Picked rows carry a check; the column is reserved only when one does.
  const checks = rows.some((row) => row.kind === "item" && row.selected);
  return (
    <div
      ref={listRef}
      role="listbox"
      aria-label={ariaLabel}
      aria-multiselectable={checks || undefined}
      className={cn(
        "text-ui",
        placement === "popover"
          ? cn(
              "z-30 w-72 overflow-auto rounded-md border border-foreground/10 bg-popover p-1 shadow-lifted",
              place === undefined && "absolute left-1 top-full mt-1 max-h-60",
            )
          : "max-h-[240px] overflow-y-auto p-1",
        columns > 1 && rows.length > 0 && "grid content-start gap-1",
        className,
      )}
      style={
        columns > 1
          ? { ...place, gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }
          : place
      }
      data-picker-list={placement}
      onMouseDown={(e) => e.preventDefault()}
    >
      {rows.length === 0 ? (
        <div className="px-2 py-2 text-center text-meta text-foreground/30">{emptyText}</div>
      ) : (
        rows.map((row, i) => (
          <PickerRowButton
            key={row.id}
            row={row}
            active={i === activeIndex}
            checks={checks}
            tile={columns > 1}
            lead={(row.kind === "item" ? row.glyph : undefined) ?? leadOf?.(row)}
            createLabel={createLabel}
            onHover={() => onHover?.(i)}
            onPick={(alternate) => onPick(row, alternate)}
          />
        ))
      )}
      {hint !== undefined && rows.length > 0 && (
        <div className="sticky -bottom-1 -mx-1 -mb-1 mt-1 border-t border-foreground/[0.06] bg-popover px-3 py-1 text-caption text-foreground/25">
          {hint}
        </div>
      )}
    </div>
  );
}

function PickerRowButton({
  row,
  active,
  checks,
  tile,
  lead,
  createLabel,
  onHover,
  onPick,
}: {
  row: PickerRow;
  active: boolean;
  checks: boolean;
  /** One of several side by side: its name, and its hint for a tooltip. */
  tile: boolean;
  lead: ReactNode;
  createLabel: (name: string) => string;
  onHover: () => void;
  onPick: (alternate: boolean) => void;
}) {
  const disabled = row.kind === "item" && row.disabled;
  return (
    <button
      type="button"
      role="option"
      title={tile && row.kind === "item" ? row.hint : undefined}
      aria-selected={active}
      aria-checked={row.kind === "item" && checks ? row.selected : undefined}
      aria-disabled={disabled || undefined}
      data-picker-id={row.kind === "item" ? row.id : undefined}
      data-picker-create={row.kind === "create" ? "true" : undefined}
      className={cn(
        "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left",
        "transition-colors duration-75",
        disabled
          ? "cursor-not-allowed text-foreground/25"
          : active
            ? "bg-accent text-accent-foreground"
            : "text-foreground/75 hover:bg-foreground/[0.04]",
      )}
      onMouseEnter={onHover}
      onClick={(e) => {
        if (!disabled) onPick(e.altKey);
      }}
    >
      {checks && !tile && row.kind === "item" && (
        <span className="flex w-3 shrink-0 justify-center" aria-hidden>
          <Picked row={row} />
        </span>
      )}
      <RowLead row={row} lead={lead} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate">
          {row.kind === "item" ? <RowLabel row={row} /> : createLabel(row.name)}
        </span>
        {row.kind === "item" && !tile && <RowHint hint={row.hint} />}
      </span>
      {tile && <Picked row={row} />}
      <RowNote row={row} />
    </button>
  );
}

/** What stands before a row's label: the create row's plus, or what the picker leads it with. */
function RowLead({ row, lead }: { row: PickerRow; lead: ReactNode }) {
  if (row.kind === "create")
    return (
      <span className="shrink-0 opacity-60">
        <PlusIcon size={12} weight="bold" />
      </span>
    );
  if (lead === undefined || lead === null) return null;
  return <span className="flex shrink-0 items-center">{lead}</span>;
}

/** The check a row already picked carries. */
function Picked({ row }: { row: PickerRow }) {
  if (row.kind !== "item" || !row.selected) return null;
  return <CheckIcon size={11} weight="bold" className="shrink-0" aria-hidden />;
}

/** The few muted words after a row's label, if it has any. */
function RowNote({ row }: { row: PickerRow }) {
  if (row.kind !== "item" || row.note === undefined || row.note === "") return null;
  return <span className="shrink-0 text-caption">{row.note}</span>;
}

/** The node's description under its label: one line here, whole in its title. */
function RowHint({ hint }: { hint: string | undefined }) {
  if (hint === undefined) return null;
  return (
    <span className="truncate text-meta text-foreground/70" title={hint} data-picker-hint="true">
      {hint}
    </span>
  );
}

/** A row's label with the runs the query matched made bold. */
function RowLabel({ row }: { row: Extract<PickerRow, { kind: "item" }> }) {
  const label = row.label || row.id;
  if (row.matches.length === 0) return <>{label}</>;
  return (
    <>
      {labelRuns(label, row.matches).map((run) =>
        run.matched ? (
          <mark
            key={run.from}
            className="bg-transparent font-semibold text-inherit"
            data-picker-match="true"
          >
            {run.text}
          </mark>
        ) : (
          <span key={run.from}>{run.text}</span>
        ),
      )}
    </>
  );
}
