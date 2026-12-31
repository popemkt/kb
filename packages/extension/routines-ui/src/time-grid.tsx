import { useLayoutEffect, useRef, type PointerEvent } from "react";
import { ROUTINE_FIELDS, wallClock, type CalendarEntry } from "@kb/routines";
import { cn, may } from "@kb/ui-sdk";
import { DayNumber, weekdayShort } from "@kb/calendar-kit";
import type { Drag, Spot } from "./drag";
import { EntryChip } from "./entry-chip";
import { HOUR_PX, placeDay, type Placed } from "./layout";
import type { CalendarModel } from "./model";
import { DAY_MINUTES } from "./time-text";

/** What a layout hands its instances and slots: the presses that start a gesture, and opening. */
interface LayoutPresses {
  readonly pressEntry: (
    event: PointerEvent<HTMLElement>,
    entry: CalendarEntry,
    start: Spot,
  ) => void;
  readonly pressEdge: (
    event: PointerEvent<HTMLElement>,
    entry: CalendarEntry,
    day: string,
    top: number,
    height: number,
  ) => void;
  readonly pressSlot: (event: PointerEvent<HTMLElement>) => void;
  readonly open: (entry: CalendarEntry, element: HTMLElement) => void;
}

export interface LayoutProps {
  readonly days: readonly string[];
  readonly model: CalendarModel;
  readonly zone: string;
  readonly today: string;
  readonly now: number;
  readonly drag: Drag | null;
  readonly presses: LayoutPresses;
}

type TimeGridMode = "day" | "week";

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const px = (minutes: number) => (minutes / 60) * HOUR_PX;
/** The fewest minutes an instance is drawn as, so its one line stays readable. */
const MIN_DRAWN = 25;
/** Below this many minutes an instance is drawn on one line, its time before its title. */
const ONE_LINE = 45;
/** The hour the grid opens at: seven, or the hour of the earliest instance shown when it is earlier. */
const OPEN_HOUR = 7;
/**
 * The time grid's columns, the hour gutter and then its days: every row
 * (days, all day, hours) is laid on it inside one scroller, so a scrollbar
 * narrows them alike and the columns stay one grid.
 */
const GRID_COLUMNS: Readonly<Record<TimeGridMode, string>> = {
  day: "grid grid-cols-[3.5rem_minmax(0,1fr)]",
  week: "grid grid-cols-[3.5rem_repeat(7,minmax(0,1fr))]",
};
/** Room above the hour the grid opens at, so that hour's label is drawn whole under the header. */
const LABEL_ROOM = 10;

function openHour({ days, model, zone, today, now }: LayoutProps, mode: TimeGridMode): number {
  const starts = days
    .flatMap((day) => model.byDay.get(day) ?? [])
    .flatMap((entry) => (entry.start === null ? [] : [wallClock(entry.start, zone).minutes]));
  if (mode === "day") {
    if (days[0] === today) return Math.floor(wallClock(now, zone).minutes / 60);
    return starts.length > 0 ? Math.floor(Math.min(...starts) / 60) : OPEN_HOUR;
  }
  return Math.min(OPEN_HOUR, Math.floor(Math.min(...starts, OPEN_HOUR * 60) / 60));
}

function TimedEntry({
  placed,
  layout,
  day,
}: {
  readonly placed: Placed;
  readonly layout: LayoutProps;
  readonly day: string;
}) {
  const { entry, top, lane, lanes } = placed;
  const { drag, presses, model, zone } = layout;
  const resizing = drag?.kind === "resize" && drag.entry.key === entry.key ? drag : null;
  const height = resizing === null ? placed.height : resizing.bottom - resizing.top;
  const dragged = drag?.kind === "move" && drag.entry.key === entry.key;
  const draggable = entry.state === "scheduled" || entry.state === "moved";
  return (
    <div
      className="absolute px-px"
      style={{
        top: px(top),
        height: px(Math.max(height, MIN_DRAWN)),
        left: `${String((lane / lanes) * 100)}%`,
        width: `${String(100 / lanes)}%`,
      }}
    >
      <EntryChip
        entry={entry}
        calendar={model.calendars.get(entry.calendar)}
        zone={zone}
        block={height >= ONE_LINE}
        ghost={dragged}
        style={{ height: "100%" }}
        onOpen={(element) => presses.open(entry, element)}
        onPointerDown={(event) => presses.pressEntry(event, entry, { day, minutes: top })}
      />
      {draggable &&
      may({ kind: "value", id: entry.routine, field: ROUTINE_FIELDS.duration }) === true ? (
        <div
          aria-hidden
          data-resize={entry.key}
          className="absolute inset-x-1 bottom-0 h-1.5 cursor-ns-resize touch-none"
          onPointerDown={(event) => presses.pressEdge(event, entry, day, top, placed.height)}
        />
      ) : null}
    </div>
  );
}

function Ghost({ layout, day }: { readonly layout: LayoutProps; readonly day: string }) {
  const { drag, model, zone } = layout;
  if (drag === null) return null;
  if (drag.kind === "create")
    return drag.day === day ? (
      <div
        data-calendar-ghost="create"
        className="pointer-events-none absolute inset-x-1 rounded-sm border border-primary bg-primary/15"
        style={{
          top: px(Math.min(drag.from, drag.to)),
          height: px(Math.abs(drag.to - drag.from) + 15),
        }}
      />
    ) : null;
  if (drag.kind !== "move" || drag.to.day !== day || drag.to.minutes === null) return null;
  return (
    <div
      data-calendar-ghost="move"
      className="pointer-events-none absolute inset-x-1"
      style={{ top: px(drag.to.minutes), height: px(Math.max(drag.entry.duration, MIN_DRAWN)) }}
    >
      <EntryChip
        entry={drag.entry}
        calendar={model.calendars.get(drag.entry.calendar)}
        zone={zone}
        block={drag.entry.duration >= ONE_LINE}
        style={{ height: "100%" }}
        onOpen={() => undefined}
      />
    </div>
  );
}

function DayColumn({ layout, day }: { readonly layout: LayoutProps; readonly day: string }) {
  const entries = layout.model.byDay.get(day) ?? [];
  const now = wallClock(layout.now, layout.zone);
  return (
    <div
      data-calendar-day={day}
      data-calendar-timed=""
      className="relative border-l border-border"
      style={{ height: px(DAY_MINUTES) }}
      onPointerDown={layout.presses.pressSlot}
    >
      {HOURS.map((hour) => (
        <div
          key={hour}
          className="pointer-events-none absolute inset-x-0 border-t border-border/60"
          style={{ top: px(hour * 60) }}
        />
      ))}
      {placeDay(entries, day, layout.zone).map((placed) => (
        <TimedEntry key={placed.entry.key} placed={placed} layout={layout} day={day} />
      ))}
      <Ghost layout={layout} day={day} />
      {now.day === day ? (
        <div
          aria-hidden
          data-calendar-now=""
          className="pointer-events-none absolute inset-x-0 h-px bg-destructive"
          style={{ top: px(now.minutes) }}
        />
      ) : null}
    </div>
  );
}

function AllDayRow({
  layout,
  columns,
}: {
  readonly layout: LayoutProps;
  readonly columns: string;
}) {
  const { days, model, zone, presses } = layout;
  return (
    <div className={cn(columns, "border-t border-border")}>
      <div className="py-1 pr-1.5 text-right text-caption text-faint-foreground">all day</div>
      {days.map((day) => (
        <div
          key={day}
          data-calendar-day={day}
          className="flex min-h-7 flex-col gap-px border-l border-border p-0.5"
          onPointerDown={presses.pressSlot}
        >
          {(model.byDay.get(day) ?? [])
            .filter((entry) => entry.start === null)
            .map((entry) => (
              <EntryChip
                key={entry.key}
                entry={entry}
                calendar={model.calendars.get(entry.calendar)}
                zone={zone}
                ghost={layout.drag?.kind === "move" && layout.drag.entry.key === entry.key}
                onOpen={(element) => presses.open(entry, element)}
                onPointerDown={(event) => presses.pressEntry(event, entry, { day, minutes: null })}
              />
            ))}
        </div>
      ))}
    </div>
  );
}

/**
 * One or seven days as a 24-hour time grid: a header of days and an all-day
 * row held at the top, then the hours inside one scroller so a scrollbar
 * narrows every row alike. Stepping days puts the scroll at that day's
 * opening hour; stepping weeks keeps where the person scrolled, unless
 * something earlier opens the week there. The scroller itself stays, so
 * the keyboard on it stays on it as the calendar steps.
 */
export function TimeGrid({ mode, ...layout }: LayoutProps & { readonly mode: TimeGridMode }) {
  const scroller = useRef<HTMLDivElement>(null);
  const columns = GRID_COLUMNS[mode];
  const opensAt = openHour(layout, mode);
  // What the scroll is placed for: a day in Day mode, the mode itself in Week.
  const place = mode === "day" ? layout.days[0] : mode;
  const placedFor = useRef<string | null>(null);
  useLayoutEffect(() => {
    const box = scroller.current;
    const at = `${place}@${opensAt}`;
    if (box === null || placedFor.current === at) return;
    placedFor.current = at;
    box.scrollTop = Math.max(0, opensAt * HOUR_PX - LABEL_ROOM);
  }, [place, opensAt]);
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-calendar-layout={mode}>
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto" data-calendar-scroller="">
        <div className="sticky top-0 z-10 border-b border-border bg-background">
          <div className={columns}>
            <div />
            {layout.days.map((day) => (
              <div
                key={day}
                data-calendar-head={day}
                className="flex flex-col items-center border-l border-border py-1.5 text-meta sm:flex-row sm:items-baseline sm:justify-center sm:gap-1"
              >
                <span className="text-muted-foreground">{weekdayShort(day)}</span>
                <DayNumber day={day} today={layout.today} />
              </div>
            ))}
          </div>
          <AllDayRow layout={layout} columns={columns} />
        </div>
        <div className={columns}>
          <div className="relative" style={{ height: px(DAY_MINUTES) }} aria-hidden>
            {HOURS.slice(1).map((hour) => (
              <span
                key={hour}
                className="absolute right-1.5 -translate-y-1/2 text-caption text-faint-foreground tabular-nums"
                style={{ top: px(hour * 60) }}
              >
                {String(hour).padStart(2, "0")}:00
              </span>
            ))}
          </div>
          {layout.days.map((day) => (
            <DayColumn key={day} layout={layout} day={day} />
          ))}
        </div>
      </div>
    </div>
  );
}
