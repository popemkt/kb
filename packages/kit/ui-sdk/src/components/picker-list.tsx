import { useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import { CheckIcon, PlusIcon } from "@phosphor-icons/react";
import { UNTITLED } from "@kb/model";
import { cn } from "../lib/cn";
import { labelRuns, type MatchRange, pickerOptionId, type PickerRow } from "../lib/picker";
import { useAnchoredPosition } from "./use-anchored-position";
import { useDismiss, type DismissedBy } from "./use-dismiss";

/**
 * Where a list stands. `popover` floats next to the input that owns the
 * query (anchored to `anchorRef`: fixed, flipped and clamped to
 * the viewport); `inline` is the list slot of a panel that is already a
 * popover; `page` is that of a panel over the whole page (⌘K), whose rows
 * are read more than recognised: on a narrow screen it is as tall as the
 * panel lets it be, a name takes a second line and its note goes under it;
 * `keys` is the row of keys over an on-screen keyboard: names side by side,
 * a finger tall, the one Enter picks ringed, and nothing under a name.
 */
type PickerPlacement = "popover" | "inline" | "page" | "keys";

/**
 * What the placement decides of the list and of each row's words, name and
 * note, and how many letters of a name a row shows (`labelRuns`).
 */
const PLACED: Readonly<
  Record<
    PickerPlacement,
    { list: string; row: string; words: string; name: string; note: string; letters: number }
  >
> = {
  popover: {
    list: "z-30 w-72 overflow-auto rounded-md border border-foreground/10 bg-popover p-1 shadow-lifted",
    row: "w-full rounded-md px-2 py-1.5 pointer-coarse:min-h-11",
    words: "",
    name: "truncate",
    note: "max-w-2/5",
    letters: 32,
  },
  inline: {
    list: "max-h-[240px] overflow-y-auto p-1",
    row: "w-full rounded-md px-2 py-1.5 pointer-coarse:min-h-11",
    words: "",
    name: "truncate",
    note: "max-w-2/5",
    letters: 32,
  },
  page: {
    list: "overflow-y-auto p-1 sm:max-h-[min(40rem,50vh)]",
    row: "w-full rounded-md px-2 py-1.5 pointer-coarse:min-h-11",
    words: "max-sm:flex-col max-sm:items-stretch max-sm:gap-0",
    name: "truncate max-sm:line-clamp-2 max-sm:whitespace-normal",
    note: "max-w-2/5 max-sm:max-w-none",
    letters: 60,
  },
  keys: {
    list: "flex h-full min-w-0 flex-1 items-center gap-1.5 overflow-x-auto pr-6 [mask-image:linear-gradient(to_right,var(--foreground)_calc(100%-1.5rem),transparent)]",
    row: "h-8 shrink-0 rounded-lg bg-foreground/10 px-3 aria-selected:ring-[1.5px] aria-selected:ring-inset aria-selected:ring-foreground/50",
    words: "",
    name: "max-w-52 truncate",
    note: "hidden",
    letters: 32,
  },
};

/** The row of keys, picks in it or not: a press on one of them dismisses no list among them. */
const KEYS = "[data-text-keys]";

/**
 * What a list has by where it stands: one that floats is a popover of its
 * own, over whatever its input is in, and says how it is closed, as one among
 * the keys over a keyboard does; any other is part of a panel, which is.
 */
type PickerStand =
  | {
      readonly placement: "popover" | "keys";
      /** The input the list completes: a press in it is one in the list. */
      readonly anchorRef: RefObject<HTMLElement | null>;
      /** Close it: Escape, or a press elsewhere (`useDismiss`). */
      readonly onDismiss: (by: DismissedBy) => void;
    }
  | {
      readonly placement: Exclude<PickerPlacement, "popover" | "keys">;
      readonly anchorRef?: undefined;
      readonly onDismiss?: undefined;
    };

interface PickerListContent {
  /** The list's DOM id, for the input that owns the query to name it and its active row (`pickerOptionId`). */
  id?: string;
  rows: readonly PickerRow[];
  /** The highlighted row (`usePickerKeys`). */
  activeIndex: number;
  /** A row clicked, and whether Alt was held: the picker's alternate pick (`usePickerKeys`). */
  onPick: (row: PickerRow, alternate: boolean) => void;
  /** A mouse moved over a row moves the highlight to it. One at rest, under a list that opens or scrolls, does not. */
  onHover?: (index: number) => void;
  /** How many rows stand side by side, as tiles of a name each (`usePickerKeys`). */
  columns?: number;
  /** Its height, where the panel it is in sets one. */
  className?: string;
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

export type PickerListProps = PickerListContent & PickerStand;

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
  columns = 1,
  className,
  anchorRef,
  onDismiss,
  createLabel = defaultCreateLabel,
  leadOf,
  emptyText,
  hint,
  "aria-label": ariaLabel,
}: PickerListProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const hintRef = useRef<HTMLDivElement>(null);
  const noAnchor = useRef<HTMLElement | null>(null);
  const closes = anchorRef !== undefined;
  const floats = placement === "popover";
  const place = useAnchoredPosition(anchorRef ?? noAnchor, listRef, floats);
  const drawn = rows.length > 0 || emptyText !== undefined;
  useDismiss(
    closes && drawn,
    { inside: [floats ? listRef : KEYS, anchorRef ?? noAnchor], trigger: null },
    (by) => onDismiss?.(by),
  );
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
  if (!drawn) return null;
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
        floats && place === undefined && "absolute left-1 top-full mt-1 max-h-60",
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
        <div className="px-2 py-2 text-center text-meta text-faint-foreground">{emptyText}</div>
      ) : (
        rows.map((row, i) => (
          <PickerRowButton
            key={row.id}
            id={id === undefined ? undefined : pickerOptionId(id, row.id)}
            row={row}
            placement={placement}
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
        <div
          ref={hintRef}
          className="sticky -bottom-1 -mx-1 -mb-1 mt-1 border-t border-foreground/[0.06] bg-popover px-3 py-1 text-caption text-faint-foreground"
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
  tile,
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
      id={id}
      type="button"
      role="option"
      tabIndex={-1}
      title={tile && row.kind === "item" ? row.hint : undefined}
      aria-selected={active}
      aria-checked={row.kind === "item" && checks ? row.selected : undefined}
      aria-disabled={disabled || undefined}
      data-picker-id={row.kind === "item" ? row.id : undefined}
      data-picker-create={row.kind === "create" ? "true" : undefined}
      className={cn(
        "group/option flex items-center gap-2 text-left transition-colors duration-75",
        PLACED[placement].row,
        disabled
          ? "cursor-not-allowed text-faint-foreground"
          : active
            ? "bg-accent text-accent-foreground"
            : "text-muted-foreground hover:bg-foreground/[0.04]",
      )}
      onMouseMove={() => {
        if (!active) onHover();
      }}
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
      <span className={cn("flex min-w-0 flex-1 items-center gap-2", PLACED[placement].words)}>
        <span className="flex min-w-0 flex-1 flex-col">
          {row.kind === "item" ? (
            <>
              <RowLabel row={row} placement={placement} />
              {!tile && <RowHint row={row} placement={placement} />}
            </>
          ) : (
            <span className="truncate">{createLabel(row.name)}</span>
          )}
        </span>
        {row.kind === "item" && <RowNote row={row} placement={placement} />}
      </span>
      {tile && row.kind === "item" && <Picked row={row} />}
    </button>
  );
}

/** What stands before a row's label: the create row's plus, or what the picker leads it with. */
function RowLead({ row, lead }: { row: PickerRow; lead: ReactNode }) {
  if (row.kind === "create")
    return (
      <span className={cn("shrink-0", SECOND_INK)}>
        <PlusIcon size={12} weight="bold" />
      </span>
    );
  if (lead === undefined || lead === null) return null;
  return <span className="flex shrink-0 items-center">{lead}</span>;
}

/** The check a row already picked carries. */
function Picked({ row }: Pick<RowPart, "row">) {
  return row.selected ? (
    <CheckIcon size={11} weight="bold" className="shrink-0" aria-hidden />
  ) : null;
}

interface RowPart {
  readonly row: Extract<PickerRow, { kind: "item" }>;
  readonly placement: PickerPlacement;
}

const NO_MATCHES: readonly MatchRange[] = [];

/**
 * What a row says beside or under its label: a step quieter than the label,
 * on the active row's ground too. The row is named (`group/option`), since
 * what a picker is opened in may be selected itself: a row being written.
 */
const SECOND_INK = "text-faint-foreground group-aria-selected/option:text-muted-foreground";

/** The few muted words after a row's label, if it has any. */
function RowNote({ row: { note }, placement }: RowPart) {
  if (note === undefined || note === "") return null;
  return (
    <span
      className={cn("shrink-0 truncate text-caption", SECOND_INK, PLACED[placement].note)}
      title={note}
      data-picker-note="true"
    >
      {note}
    </span>
  );
}

/**
 * What the row says under its label: the node's description, or the line of
 * it that answered the query. One line here, whole in its title.
 */
function RowHint({ row: { hint, hintMatches }, placement }: RowPart) {
  if (hint === undefined) return null;
  return (
    <span className={cn("truncate text-meta", SECOND_INK)} title={hint} data-picker-hint="true">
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
