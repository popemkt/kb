import { useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import { CheckIcon, PlusIcon } from "@phosphor-icons/react";
import { UNTITLED } from "@kb/model";
import { cn } from "../lib/cn";
import { labelRuns, type MatchRange, pickerOptionId, type PickerRow } from "../lib/picker";
import { useAnchoredPosition } from "./use-anchored-position";

/**
 * Where a list stands. `popover` floats next to the input that owns the
 * query (anchored to `anchorRef` when given: fixed, flipped and clamped to
 * the viewport); `inline` is the list slot of a panel that is already a
 * popover; `page` is that of a panel over the whole page (⌘K), whose rows
 * are read more than recognised: on a narrow screen it is as tall as the
 * panel lets it be, a name takes a second line and its note goes under it.
 */
type PickerPlacement = "popover" | "inline" | "page";

/**
 * What the placement decides of the list and of each row's words, name and
 * note, and how many letters of a name a row shows (`labelRuns`).
 */
const PLACED: Readonly<
  Record<
    PickerPlacement,
    { list: string; words: string; name: string; note: string; letters: number }
  >
> = {
  popover: {
    list: "z-30 w-72 overflow-auto rounded-md border border-foreground/10 bg-popover p-1 shadow-lifted",
    words: "",
    name: "truncate",
    note: "max-w-2/5",
    letters: 32,
  },
  inline: {
    list: "max-h-[240px] overflow-y-auto p-1",
    words: "",
    name: "truncate",
    note: "max-w-2/5",
    letters: 32,
  },
  page: {
    list: "overflow-y-auto p-1 sm:max-h-[min(40rem,50vh)]",
    words: "max-sm:flex-col max-sm:items-stretch max-sm:gap-0",
    name: "truncate max-sm:line-clamp-2 max-sm:whitespace-normal",
    note: "max-w-2/5 max-sm:max-w-none",
    letters: 60,
  },
};

export interface PickerListProps {
  /** The list's DOM id, for the input that owns the query to name it and its active row (`pickerOptionId`). */
  id?: string;
  rows: readonly PickerRow[];
  /** The highlighted row (`usePickerKeys`). */
  activeIndex: number;
  /** A row clicked, and whether Alt was held: the picker's alternate pick (`usePickerKeys`). */
  onPick: (row: PickerRow, alternate: boolean) => void;
  /** A mouse moved over a row moves the highlight to it. One at rest, under a list that opens or scrolls, does not. */
  onHover?: (index: number) => void;
  placement: PickerPlacement;
  anchorRef?: RefObject<HTMLElement | null>;
  /** What the create row says for a name (`Create tag "x"`). */
  createLabel?: (name: string) => string;
  /** What leads a row's label: a glyph, or an option's live preview (`useOptionPreview`). A create row has a plus. */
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
 * keeps focus (and its blur never races the pick); a row's click picks. The
 * input's keys walk the rows, so neither they nor the list is a Tab stop: Tab
 * goes on from the input, past a list that its leaving closes.
 */
export function PickerList({
  id,
  rows,
  activeIndex,
  onPick,
  onHover,
  placement,
  anchorRef,
  createLabel = defaultCreateLabel,
  leadOf,
  emptyText,
  hint,
  "aria-label": ariaLabel,
}: PickerListProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const hintRef = useRef<HTMLDivElement>(null);
  const noAnchor = useRef<HTMLElement | null>(null);
  const anchored = placement === "popover" && anchorRef !== undefined;
  const place = useAnchoredPosition(anchorRef ?? noAnchor, listRef, anchored);
  // The highlight stays in view as the keys move it. Only the list scrolls, never the page it is on.
  const activeId = rows[activeIndex]?.id;
  useLayoutEffect(() => {
    const list = listRef.current;
    const row = list?.querySelectorAll<HTMLElement>('[role="option"]')[activeIndex];
    if (activeId === undefined || list === null || row === undefined) return;
    const over = list.getBoundingClientRect().top - row.getBoundingClientRect().top;
    // The key hints stand over the list's end.
    const end = hintRef.current?.getBoundingClientRect().top ?? list.getBoundingClientRect().bottom;
    const under = row.getBoundingClientRect().bottom - end;
    if (over > 0) list.scrollTop -= over;
    else if (under > 0) list.scrollTop += under;
  }, [activeIndex, activeId]);
  if (rows.length === 0 && emptyText === undefined) return null;
  // Picked rows carry a check; the column is reserved only when one does.
  const checks = rows.some((row) => row.kind === "item" && row.selected);
  return (
    <div
      ref={listRef}
      id={id}
      role="listbox"
      aria-label={ariaLabel}
      aria-multiselectable={checks || undefined}
      tabIndex={-1}
      className={cn(
        "text-ui",
        PLACED[placement].list,
        placement === "popover" && place === undefined && "absolute left-1 top-full mt-1 max-h-60",
      )}
      style={place}
      data-picker-list={placement}
      onMouseDown={(e) => e.preventDefault()}
    >
      {rows.length === 0 ? (
        <div className="px-2 py-2 text-center text-meta text-foreground/30">{emptyText}</div>
      ) : (
        rows.map((row, i) => (
          <PickerRowButton
            key={row.id}
            id={id === undefined ? undefined : pickerOptionId(id, row.id)}
            row={row}
            placement={placement}
            active={i === activeIndex}
            checks={checks}
            lead={(row.kind === "item" ? row.glyph : undefined) ?? leadOf?.(row)}
            createLabel={createLabel}
            onHover={() => onHover?.(i)}
            onPick={(alternate) => onPick(row, alternate)}
          />
        ))
      )}
      {hint !== undefined && rows.length > 0 && (
        <div
          ref={hintRef}
          className="sticky -bottom-1 -mx-1 -mb-1 mt-1 border-t border-foreground/[0.06] bg-popover px-3 py-1 text-caption text-foreground/25"
        >
          {hint}
        </div>
      )}
    </div>
  );
}

function PickerRowButton({
  id,
  row,
  placement,
  active,
  checks,
  lead,
  createLabel,
  onHover,
  onPick,
}: {
  id: string | undefined;
  row: PickerRow;
  placement: PickerPlacement;
  active: boolean;
  checks: boolean;
  lead: ReactNode;
  createLabel: (name: string) => string;
  onHover: () => void;
  onPick: (alternate: boolean) => void;
}) {
  const disabled = row.kind === "item" && row.disabled;
  return (
    <button
      id={id}
      type="button"
      role="option"
      tabIndex={-1}
      aria-selected={active}
      aria-checked={row.kind === "item" && checks ? row.selected : undefined}
      aria-disabled={disabled || undefined}
      data-picker-id={row.kind === "item" ? row.id : undefined}
      data-picker-create={row.kind === "create" ? "true" : undefined}
      className={cn(
        "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left",
        "transition-colors duration-75 pointer-coarse:min-h-11",
        disabled
          ? "cursor-not-allowed text-foreground/25"
          : active
            ? "bg-accent text-accent-foreground"
            : "text-foreground/75 hover:bg-foreground/[0.04]",
      )}
      onMouseMove={() => {
        if (!active) onHover();
      }}
      onClick={(e) => {
        if (!disabled) onPick(e.altKey);
      }}
    >
      {checks && row.kind === "item" && (
        <span className="flex w-3 shrink-0 justify-center" aria-hidden>
          {row.selected && <CheckIcon size={11} weight="bold" />}
        </span>
      )}
      {row.kind === "create" ? (
        <span className="shrink-0 opacity-60">
          <PlusIcon size={12} weight="bold" />
        </span>
      ) : (
        lead !== undefined &&
        lead !== null && <span className="flex shrink-0 items-center">{lead}</span>
      )}
      <span className={cn("flex min-w-0 flex-1 items-center gap-2", PLACED[placement].words)}>
        <span className="flex min-w-0 flex-1 flex-col">
          {row.kind === "item" ? (
            <>
              <RowLabel row={row} placement={placement} />
              <RowHint row={row} placement={placement} />
            </>
          ) : (
            <span className="truncate">{createLabel(row.name)}</span>
          )}
        </span>
        {row.kind === "item" && row.note !== undefined && row.note !== "" && (
          <span
            className={cn("shrink-0 truncate text-caption", PLACED[placement].note)}
            title={row.note}
            data-picker-note="true"
          >
            {row.note}
          </span>
        )}
      </span>
    </button>
  );
}

interface RowPart {
  readonly row: Extract<PickerRow, { kind: "item" }>;
  readonly placement: PickerPlacement;
}

const NO_MATCHES: readonly MatchRange[] = [];

/**
 * What the row says under its label: the node's description, or the line of
 * it that answered the query. One line here, whole in its title.
 */
function RowHint({ row: { hint, hintMatches }, placement }: RowPart) {
  if (hint === undefined) return null;
  return (
    <span className="truncate text-meta text-foreground/70" title={hint} data-picker-hint="true">
      <MarkedText
        text={hint}
        matches={hintMatches ?? NO_MATCHES}
        shown={PLACED[placement].letters}
      />
    </span>
  );
}

/** A row's label; whole in its title. */
function RowLabel({ row, placement }: RowPart) {
  const label = row.label || UNTITLED;
  return (
    <span className={PLACED[placement].name} title={label}>
      <MarkedText text={label} matches={row.matches} shown={PLACED[placement].letters} />
    </span>
  );
}

/** `text` from where the match shows, with the runs the query matched made bold (`labelRuns`). */
function MarkedText({
  text,
  matches,
  shown,
}: {
  text: string;
  matches: readonly MatchRange[];
  shown: number;
}) {
  return labelRuns(text, matches, shown).map((run) =>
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
  );
}
