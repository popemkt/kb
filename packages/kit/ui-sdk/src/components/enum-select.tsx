import { useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { CaretDownIcon, ListIcon, SquaresFourIcon } from "@phosphor-icons/react";
import { cn } from "../lib/cn";
import { pickerRows } from "../lib/picker";
import { useFocusReturn, usePickerKeys } from "../lib/use-picker";
import { useNarrowViewport } from "../lib/viewport";
import { IconButton } from "./icon-button";
import { PickerList } from "./picker-list";
import { SearchField } from "./search-field";
import { useAnchoredPosition } from "./use-anchored-position";
import { useDismiss } from "./use-dismiss";

export interface EnumOption<T extends string> {
  value: T;
  label: string;
  /** What it is, in a line: read down the searched list, and a tile's tooltip (`SCANNED`). */
  hint?: string;
  /** A few muted words beside the label there, such as a count. */
  note?: string;
  glyph?: ReactNode;
}

interface EnumSelectProps<T extends string> {
  value: T;
  options: readonly EnumOption<T>[];
  onChange: (next: T) => void;
  className?: string;
  testId?: string;
  /** The element's id, so a `<label htmlFor>` names it. */
  id?: string;
}

/** The most options a person finds one among by reading down them; past it they search. */
const SCANNED = 10;

/**
 * One choice out of a closed set. A few options are the platform's own
 * `<select>`; more than a person scans open in a panel with a search box, as
 * a grid of their names or as a list that says what each one is.
 * How many there are decides, so a set that grows past it needs no change
 * where it is asked for.
 *
 * The option list is also the decoder: the list that rendered the options is
 * the list that resolves the change, so `onChange` receives a member of the
 * set and anything else is a no-op.
 */
export function EnumSelect<T extends string>(props: EnumSelectProps<T>) {
  return props.options.length > SCANNED ? (
    <SearchedSelect {...props} />
  ) : (
    <ShortSelect {...props} />
  );
}

/** `onChange` given the option `value` names, if it names one. */
function choose<T extends string>({ options, onChange }: EnumSelectProps<T>, value: string): void {
  const picked = options.find((option) => option.value === value);
  if (picked !== undefined) onChange(picked.value);
}

function ShortSelect<T extends string>(props: EnumSelectProps<T>) {
  const { value, options, className, testId, id } = props;
  return (
    <select
      id={id}
      className={className}
      value={value}
      data-testid={testId}
      onChange={(e) => choose(props, e.target.value)}
    >
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

function SearchedSelect<T extends string>(props: EnumSelectProps<T>) {
  const { value, options, className, testId, id } = props;
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={trigger}
        id={id}
        type="button"
        // A select's role: a label names it, and what it holds is said as its value.
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        data-testid={testId}
        onClick={() => setOpen(!open)}
        onKeyDown={(e) => {
          if (e.key !== "ArrowDown") return;
          e.preventDefault();
          setOpen(true);
        }}
        className={cn("inline-flex items-center gap-1.5 text-left", className)}
      >
        <span className="min-w-0 flex-1 truncate">
          {options.find((option) => option.value === value)?.label}
        </span>
        <CaretDownIcon size={10} className="shrink-0 opacity-60" aria-hidden />
      </button>
      {open
        ? createPortal(
            <OptionPanel {...props} trigger={trigger} onClose={() => setOpen(false)} />,
            document.body,
          )
        : null}
    </>
  );
}

/** The options as a panel under their trigger: searched, and shown as a list or a grid. */
function OptionPanel<T extends string>({
  trigger,
  onClose,
  ...props
}: EnumSelectProps<T> & {
  readonly trigger: RefObject<HTMLButtonElement | null>;
  readonly onClose: () => void;
}) {
  const { value, options } = props;
  const [query, setQuery] = useState("");
  const [tiled, setTiled] = useState(true);
  const narrow = useNarrowViewport();
  const columns = tiled ? (narrow ? 2 : 3) : 1;
  const panel = useRef<HTMLDivElement>(null);
  const place = useAnchoredPosition(trigger, panel, true);
  useFocusReturn(true);
  useDismiss(true, { inside: [panel], trigger }, onClose);
  const rows = useMemo(
    () =>
      pickerRows(
        options.map(({ value: option, ...said }) => ({ id: option, ...said })),
        { query, selected: new Set<string>([value]) },
      ),
    [options, query, value],
  );
  const pick = (picked: string | undefined) => {
    if (picked === undefined) return;
    choose(props, picked);
    onClose();
  };
  const keys = usePickerKeys({
    rows,
    query,
    columns,
    onPick: (row) => pick(row?.id),
    onCancel: onClose,
  });
  return (
    <div
      ref={panel}
      data-option-panel="true"
      // Unseen until it is placed, but there: its search box takes the focus as it opens.
      style={place ?? { position: "fixed", opacity: 0 }}
      className={cn(
        "z-50 flex w-[30rem] max-w-[calc(100vw-1rem)] flex-col overflow-hidden",
        "rounded-lg border border-border bg-popover shadow-overlay",
      )}
    >
      <SearchField
        autoFocus
        label="Search"
        value={query}
        onChange={setQuery}
        onKeyDown={keys.handleKeyDown}
      >
        <IconButton
          label="Names only"
          icon={SquaresFourIcon}
          size="md"
          aria-pressed={tiled}
          onClick={() => setTiled(true)}
        />
        <IconButton
          label="With descriptions"
          icon={ListIcon}
          size="md"
          aria-pressed={!tiled}
          onClick={() => setTiled(false)}
        />
      </SearchField>
      <PickerList
        placement="inline"
        className="max-h-96 min-h-0"
        columns={columns}
        rows={rows}
        activeIndex={keys.activeIndex}
        onHover={keys.setActiveIndex}
        onPick={(row) => pick(row.id)}
        emptyText="Nothing matches"
      />
    </div>
  );
}
