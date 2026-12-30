/**
 * How a date value reads: near today by its relation to today, otherwise by
 * its calendar date — and always from its local calendar day, never from a
 * UTC instant (`new Date("2026-09-28")` is the 27th west of Greenwich).
 */
import {
  addDays,
  dayNumber,
  formatDay,
  parseDateInput,
  parseDay,
  parseTypedValue,
  type ParsedValue,
  type LocalDate,
} from "@kb/model";

function browserLocale(): string {
  return typeof navigator === "undefined" ? "en-US" : navigator.language || "en-US";
}

/** Today on this browser's clock, as a calendar date. */
export function todayLocal(now: Date = new Date()): LocalDate {
  return { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() };
}

/** Local midnight of a calendar date, for `Intl` to name. */
function asLocalInstant({ year, month, day }: LocalDate): Date {
  return new Date(year, month - 1, day);
}

/**
 * `Today`, `Tomorrow`, `Yesterday`; a weekday for the six days after
 * tomorrow; `Sep 28` within this year; `Sep 28, 2027` otherwise.
 */
export function relativeDateLabel(
  date: LocalDate,
  today: LocalDate = todayLocal(),
  locale = browserLocale(),
): string {
  const delta = dayNumber(date) - dayNumber(today);
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  if (delta >= -1 && delta <= 1) return capitalize(relative.format(delta, "day"), locale);
  const at = asLocalInstant(date);
  if (delta > 1 && delta <= 7)
    return new Intl.DateTimeFormat(locale, { weekday: "short" }).format(at);
  return new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    ...(date.year === today.year ? {} : { year: "numeric" }),
  }).format(at);
}

/** The full date, for a title: `Monday, September 28, 2026`. */
export function longDateLabel(date: LocalDate, locale = browserLocale()): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: "full" }).format(asLocalInstant(date));
}

function capitalize(text: string, locale: string): string {
  return text.charAt(0).toLocaleUpperCase(locale) + text.slice(1);
}

/** The month's name and year, for a calendar's header. */
export function monthLabel(date: LocalDate, locale = browserLocale()): string {
  return new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" }).format(
    asLocalInstant({ ...date, day: 1 }),
  );
}

/** Narrow weekday names, from `firstDay` (0 = Sunday), for a calendar's head row. */
export function weekdayInitials(firstDay: number, locale = browserLocale()): string[] {
  const format = new Intl.DateTimeFormat(locale, { weekday: "narrow" });
  // 2026-09-27 is a Sunday.
  return Array.from({ length: 7 }, (_, i) =>
    format.format(asLocalInstant(addDays({ year: 2026, month: 9, day: 27 }, firstDay + i))),
  );
}

/** The locale's first day of the week (0 = Sunday), Monday when the browser cannot say. */
export function firstDayOfWeek(locale = browserLocale()): number {
  try {
    // `getWeekInfo` is missing from some engines; calling it there throws.
    return new Intl.Locale(locale).getWeekInfo().firstDay % 7;
  } catch {
    return 1;
  }
}

/** The calendar edits local days. Each kind owns how they read and display. */
export interface CalendarFormat {
  display: (stored: string) => { edit: string; label: string; title?: string };
  read: (
    text: string,
    today: LocalDate,
  ) => { date: LocalDate | null; time?: string; error?: string };
}

export const dayFormat: CalendarFormat = {
  display(stored) {
    // A stored date in an older form (an ISO timestamp) still reads as its day.
    const edit = stored === "" ? "" : (parseDateInput(stored) ?? stored);
    const day = parseDay(edit);
    return day === null
      ? { edit, label: stored }
      : { edit, label: relativeDateLabel(day), title: longDateLabel(day) };
  },
  read(text, today) {
    const named = parseDateInput(text, today);
    return { date: named === null ? null : parseDay(named) };
  },
};

function clockText(at: Date): string {
  return [at.getHours(), at.getMinutes()].map((n) => String(n).padStart(2, "0")).join(":");
}

/** Read the date phrase in the same browser zone that supplies today. Round
 * trip the wall clock because Date moves a skipped time into the next hour. */
function instantDraft(raw: string, today: LocalDate) {
  const text = raw.trim();
  const absolute = parseTypedValue(text, "instant");
  if (absolute.ok) {
    const at = text === "" ? null : new Date(text);
    return { date: at && todayLocal(at), time: at ? clockText(at) : "", parsed: absolute };
  }
  const split = text.lastIndexOf(" ");
  const last = text.slice(split + 1);
  const time = split >= 0 && parseTypedValue(last, "time").ok ? last : "";
  const phrase = time ? text.slice(0, split) : text;
  // A day slot also accepts legacy timestamps, dropping everything after T.
  // Here only a complete timestamp (above) can supply an offset.
  const { date } = /\d[Tt]/.test(phrase) ? { date: null } : dayFormat.read(phrase, today);
  const refuse = (error: string) => ({
    date,
    time,
    error,
    parsed: { ok: false as const, reason: error },
  });
  if (!date || !time) return refuse("Enter a date and time (HH:MM)");
  const at = new Date(formatDay(date) + "T" + time);
  if (clockText(at) !== time || formatDay(todayLocal(at)) !== formatDay(date)) {
    return refuse("This time does not exist on that day");
  }
  return { date, time, parsed: parseTypedValue(at.toISOString(), "instant") };
}

export function parseInstantInput(text: string, today = todayLocal()): ParsedValue {
  return instantDraft(text, today).parsed;
}

export const instantFormat: CalendarFormat = {
  read: instantDraft,
  display(stored) {
    if (stored === "" || !parseTypedValue(stored, "instant").ok)
      return { edit: stored, label: stored };
    const at = new Date(stored);
    const day = todayLocal(at);
    const label = new Intl.DateTimeFormat(browserLocale(), {
      weekday: "short",
      month: "short",
      day: "numeric",
      ...(day.year === todayLocal().year ? {} : { year: "numeric" }),
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(at);
    return {
      edit: formatDay(day) + " " + clockText(at),
      label,
      title: at.toLocaleString(browserLocale(), { dateStyle: "full", timeStyle: "long" }),
    };
  },
};
