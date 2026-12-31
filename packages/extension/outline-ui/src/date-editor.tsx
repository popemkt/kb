import { useImperativeHandle, useRef, useState } from "react";
import { CaretLeftIcon, CaretRightIcon, CheckIcon } from "@phosphor-icons/react";
import { addMonths, formatDay, type LocalDate } from "@kb/model";
import {
  cn,
  IconButton,
  KB_TEXT_CLASS,
  keyHint,
  useAnchoredPosition,
  type EditHandle,
} from "@kb/ui-sdk";
import {
  type CalendarFormat,
  dayFormat,
  firstDayOfWeek,
  longDateLabel,
  monthLabel,
  todayLocal,
  weekdayInitials,
} from "./date-display.ts";
import { calendarWeeks, dateMoveOf, sameDay } from "./date-calendar";
import { useValueAnchor } from "./value-anchor";

export interface DateEditorProps {
  /** What the input starts with: the stored date, or input the slot kept. */
  initialText: string;
  format?: CalendarFormat;
  /** Leave with what is typed (or picked): the slot parses and commits it. */
  onCommit: (text: string) => void;
  /** Leave without changing anything. */
  onCancel: () => void;
  /** The editor's side of the value slot's keymap: the slot's Enter, Tab and Escape land here. */
  handleRef?: React.Ref<EditHandle>;
}

/**
 * A date, typed or picked: a text input that reads phrases (`tomorrow`,
 * `next fri`, `oct 3`, `in 2 weeks` — `parseDateInput`, the reader every
 * surface shares) with a live preview of the date it names, over a calendar
 * that follows it. Keyboard-first: ↑/↓ move a day, ⇧↑/⇧↓ a week,
 * PageUp/PageDown a month; the pointer picks a day. Every other key is the
 * value slot's, as on any value: Enter sets the date (and, at the end of a
 * many-valued field's, opens the next value), Tab sets it and moves on,
 * Escape leaves. The calendar stands below the value (`useValueAnchor`) and
 * flips above it when there is no room.
 */
export function DateEditor({
  format = dayFormat,
  initialText,
  onCommit,
  onCancel,
  handleRef,
}: DateEditorProps) {
  const today = todayLocal();
  const [text, setText] = useState(initialText);
  const inputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const place = useAnchoredPosition(useValueAnchor(inputRef), panelRef, true);

  const { date: preview, time, error } = format.read(text, today);
  /** The date keys move from: what is typed, else today. */
  const current = preview ?? today;
  /** The month the calendar shows: the typed date's, until the arrows page it. */
  const [month, setShownMonth] = useState<LocalDate>(current);

  const setDate = (date: LocalDate, clock = time) => {
    setText(clock !== undefined && clock !== "" ? formatDay(date) + " " + clock : formatDay(date));
    setShownMonth(date);
  };

  const { finish, leave } = useCalendarEdit(
    { initialText, onCommit, onCancel, handleRef },
    inputRef,
    text,
  );
  return (
    <div
      className="relative min-w-0 flex-1"
      data-date-editor="true"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) finish();
      }}
    >
      <input
        ref={inputRef}
        type="text"
        value={text}
        placeholder={time === undefined ? "today, next fri, oct 3…" : "tomorrow 15:00"}
        aria-label={time === undefined ? "Date" : "Date and time"}
        aria-invalid={
          text.trim() !== "" && (preview === null || error !== undefined) ? true : undefined
        }
        className={cn(
          "w-full rounded-sm border-none bg-transparent px-1 outline-none",
          KB_TEXT_CLASS,
          "text-muted-foreground placeholder:text-faint-foreground",
        )}
        autoFocus
        onChange={(e) => {
          setText(e.target.value);
          const { date } = format.read(e.target.value, today);
          if (date !== null) setShownMonth(date);
        }}
        onKeyDown={(e) => {
          // A move is the editor's; any other key goes on to the slot.
          const move = dateMoveOf(e);
          if (move === null) return;
          e.stopPropagation();
          e.preventDefault();
          setDate(move(current));
        }}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-label="Calendar"
        className={cn(
          "z-30 w-60 overflow-auto rounded-lg border border-border bg-popover p-2 shadow-overlay",
          place === undefined && "absolute left-0 top-full mt-1",
        )}
        style={place}
        // Calendar buttons keep the current input focused.
        onMouseDown={(e) => {
          if (!(e.target instanceof HTMLInputElement)) e.preventDefault();
        }}
      >
        <CalendarHeading
          time={time}
          preview={preview}
          text={text}
          setClock={(clock) => {
            if (preview !== null || text.trim() === "") setDate(current, clock);
            else {
              const phrase =
                time === undefined || time === "" ? text : text.trim().slice(0, -time.length);
              setText((phrase.trim() + " " + clock).trim());
            }
          }}
          finish={finish}
        />
        <CalendarMonth
          month={month}
          picked={preview}
          today={today}
          onPage={(n) => setShownMonth(addMonths(month, n))}
          onPick={(day) =>
            time === undefined ? leave(() => onCommit(formatDay(day))) : setDate(day)
          }
        />
        <CalendarStatus time={time} error={error} />
      </div>
    </div>
  );
}

function useCalendarEdit(
  { initialText, onCommit, onCancel, handleRef }: DateEditorProps,
  inputRef: React.RefObject<HTMLInputElement | null>,
  text: string,
) {
  /**
   * The editor is left once: by a commit, a cancel or a pick. The focus
   * moving on after a cancel blurs the input while it is still drawn, and
   * that blur must not keep what the cancel put back.
   */
  const left = useRef(false);
  const leave = (how: () => void) => {
    if (left.current) return;
    left.current = true;
    how();
  };
  /** Leave with what is typed, or — nothing changed — without a write. */
  const finish = () => leave(() => (text === initialText ? onCancel() : onCommit(text)));
  const cancel = () => leave(onCancel);

  useImperativeHandle(handleRef, () => ({
    commit: finish,
    cancel,
    softBreak: () => undefined,
    draft: () => (text === initialText ? null : text),
    atEnd: () => {
      const at = inputRef.current?.selectionStart ?? text.length;
      return text.trim() !== "" && at >= text.length;
    },
    caret: () => ({ at: inputRef.current?.selectionStart ?? text.length, length: text.length }),
    caretAtPoint: () => "end",
  }));

  return { finish, leave };
}

function CalendarHeading({
  time,
  preview,
  text,
  setClock,
  finish,
}: {
  time: string | undefined;
  preview: LocalDate | null;
  text: string;
  setClock: (clock: string) => void;
  finish: () => void;
}) {
  return time !== undefined ? (
    <div className="mb-1 flex items-center justify-between gap-2 px-1">
      <input
        aria-label="Time"
        type="time"
        value={time}
        className="min-w-0 flex-1 bg-transparent text-ui tabular-nums"
        onChange={(e) => setClock(e.target.value)}
        onKeyDown={(e) => {
          if (!["Escape", "Enter", "Tab"].includes(e.key)) e.stopPropagation();
        }}
      />
      <IconButton label="Set date and time" icon={CheckIcon} onClick={finish} />
    </div>
  ) : (
    <p
      className={cn(
        "mb-1.5 truncate px-1 text-meta",
        preview === null && text.trim() !== "" ? "text-warning" : "text-faint-foreground",
      )}
      data-date-preview="true"
    >
      {preview !== null
        ? longDateLabel(preview)
        : text.trim() === ""
          ? "Type a date, or pick one"
          : "Not a date yet"}
    </p>
  );
}

function CalendarStatus({ time, error }: { time: string | undefined; error: string | undefined }) {
  return time === undefined ? (
    <p className="mt-1.5 px-1 text-caption text-faint-foreground">
      ↑↓ day · {keyHint({ shift: true }, "↑↓")} week · PgUp/PgDn month · ↵ set · esc
    </p>
  ) : (
    error !== undefined && (
      <p role="alert" className="mt-1.5 px-1 text-meta text-warning">
        {error}
      </p>
    )
  );
}

/** A month of days: its name and paging, the weekday heads, and a button per day. */
function CalendarMonth({
  month,
  picked,
  today,
  onPage,
  onPick,
}: {
  month: LocalDate;
  picked: LocalDate | null;
  today: LocalDate;
  onPage: (months: number) => void;
  onPick: (day: LocalDate) => void;
}) {
  const firstDay = firstDayOfWeek();
  return (
    <>
      <div className="mb-1 flex items-center justify-between px-1">
        <span className="text-ui font-medium text-foreground">{monthLabel(month)}</span>
        <span className="flex gap-0.5 kb-finger-targets">
          <IconButton
            label="Previous month"
            icon={CaretLeftIcon}
            tabIndex={-1}
            onClick={() => onPage(-1)}
          />
          <IconButton
            label="Next month"
            icon={CaretRightIcon}
            tabIndex={-1}
            onClick={() => onPage(1)}
          />
        </span>
      </div>
      <div role="grid" aria-label={monthLabel(month)} className="grid grid-cols-7 gap-px">
        {weekdayInitials(firstDay).map((initial, i) => (
          // oxlint-disable-next-line react/no-array-index-key -- a weekday's column is its identity
          <span key={i} className="py-0.5 text-center text-caption text-faint-foreground">
            {initial}
          </span>
        ))}
        {calendarWeeks(month, firstDay)
          .flat()
          .map((day) => {
            const isPicked = picked !== null && sameDay(day, picked);
            const inMonth = day.month === month.month;
            return (
              <button
                key={formatDay(day)}
                type="button"
                tabIndex={-1}
                role="gridcell"
                aria-selected={isPicked}
                aria-label={longDateLabel(day)}
                data-date={formatDay(day)}
                className={cn(
                  "h-7 rounded-md text-center text-meta tabular-nums transition-colors duration-75",
                  isPicked
                    ? "bg-accent text-accent-foreground font-medium"
                    : inMonth
                      ? "text-foreground hover:bg-foreground/[0.06]"
                      : "text-faint-foreground hover:bg-foreground/[0.04]",
                  sameDay(day, today) && !isPicked && "ring-1 ring-primary/40",
                )}
                onClick={() => onPick(day)}
              >
                {day.day}
              </button>
            );
          })}
      </div>
    </>
  );
}
