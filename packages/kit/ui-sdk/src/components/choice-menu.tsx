import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cn } from "../lib/cn";
import { type PickerCandidate, type PickerRow, pickerRows } from "../lib/picker";
import { useFocusReturn, usePickerKeys } from "../lib/use-picker";
import { PickerList } from "./picker-list";
import { useRowTab } from "./row-tab";
import { SearchField } from "./search-field";
import { useAnchoredPosition } from "./use-anchored-position";
import { useDismiss } from "./use-dismiss";

/** The most choices a person reads down; past it the menu has a search box. */
const SCANNED = 10;

/** What a menu lists at one of its steps. */
interface ChoiceMenuStep {
  readonly items: readonly PickerCandidate[];
  readonly chosen?: readonly string[];
  /** The search box shown whatever the count: what is typed is itself a choice (`takesQuery`). */
  readonly typed?: boolean;
}

/** What picking a choice leaves: the menu shut, open as it is, or open at the next step. */
type Picked = "close" | "stay" | { readonly step: string };

export interface ChoiceMenuProps {
  /** What it sets, and what it holds, for its tooltip and a screen reader. */
  label: string;
  /** What the button shows. */
  children: ReactNode;
  className?: string;
  /** What it lists at `step`, null being the first; read while it is open. */
  stepOf: (step: string | null, query: string) => ChoiceMenuStep;
  /** The step it opens at. */
  from?: string | null;
  onPick: (id: string, step: string | null, query: string) => Picked;
}

/**
 * A button and the menu it opens: one list to pick from, under the button,
 * which stays where it is and says what is set. A choice that needs another
 * (a filter's field, then its value) goes on in the same menu. A form's one
 * choice from a closed set is `EnumSelect`.
 */
export function ChoiceMenu({ label, children, className, ...menu }: ChoiceMenuProps) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={button}
        type="button"
        tabIndex={useRowTab()}
        title={label}
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        className={className}
        onClick={() => setOpen(!open)}
      >
        {children}
      </button>
      {open
        ? createPortal(
            <MenuPanel {...menu} label={label} button={button} onClose={() => setOpen(false)} />,
            document.body,
          )
        : null}
    </>
  );
}

function MenuPanel({
  label,
  button,
  stepOf,
  from = null,
  onPick,
  onClose,
}: Omit<ChoiceMenuProps, "children" | "className"> & {
  readonly button: React.RefObject<HTMLButtonElement | null>;
  readonly onClose: () => void;
}) {
  const [step, setStep] = useState(from);
  const [query, setQuery] = useState("");
  const panel = useRef<HTMLDivElement>(null);
  const place = useAnchoredPosition(button, panel, true);
  useFocusReturn();
  useDismiss(true, { inside: [panel], trigger: button }, onClose);
  const { items, chosen = [], typed = false } = stepOf(step, query);
  const searched = typed || items.length > SCANNED;
  const rows = useMemo(
    () => pickerRows(items, { query, selected: new Set(chosen) }),
    [items, query, chosen],
  );
  const pick = (row: PickerRow | null) => {
    if (row?.kind !== "item" || row.disabled) return;
    const next = onPick(row.id, step, query);
    if (next === "close") onClose();
    else if (next !== "stay") {
      // The row that was pressed goes with its step; the keyboard stays in the menu.
      panel.current?.focus({ preventScroll: true });
      setQuery("");
      setStep(next.step);
    }
  };
  const keys = usePickerKeys({ rows, query, scope: step ?? "", onPick: pick, onCancel: onClose });
  // With no search box the panel itself has the keyboard.
  useEffect(() => {
    if (!searched) panel.current?.focus({ preventScroll: true });
  }, [searched]);
  return (
    <div
      ref={panel}
      tabIndex={-1}
      style={place ?? { position: "fixed", opacity: 0 }}
      className={cn(
        "z-50 flex w-56 max-w-[calc(100vw-1rem)] flex-col overflow-hidden outline-none",
        "rounded-lg border border-border bg-popover shadow-overlay",
      )}
      data-choice-menu="true"
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (!searched) keys.handleKeyDown(e);
      }}
    >
      {searched ? (
        <SearchField
          key={step ?? ""}
          autoFocus
          label={label}
          value={query}
          onChange={setQuery}
          onKeyDown={keys.handleKeyDown}
        />
      ) : null}
      <PickerList
        placement="inline"
        className="max-h-72 min-h-0"
        rows={rows}
        activeIndex={keys.activeIndex}
        onHover={keys.setActiveIndex}
        onPick={pick}
        emptyText="Nothing to pick"
        aria-label={label}
      />
    </div>
  );
}
