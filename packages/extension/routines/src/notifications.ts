import { DateTime } from "effect";
import {
  conformsToType,
  extensionNodeId,
  firstBool,
  firstNum,
  firstStr,
  type NodeLike,
} from "@kb/model";
import type { NoticeReader, Notice } from "@kb/contracts";
import { calendarEntries, instantOf } from "./calendar.ts";
import { readCalendar } from "./config.ts";
import { ROUTINE_FIELDS as F } from "./seed.ts";

function synced(node: NodeLike | undefined) {
  if (!node) return false;
  try {
    const calendar = readCalendar(node);
    return calendar.mode === "on";
  } catch {
    return false;
  }
}

const utcDay = (at: number) => DateTime.formatIsoDateUtc(DateTime.makeUnsafe(at));
export const eventNotices: NoticeReader = (nodes, { from, to }) => {
  const settings = nodes.get(extensionNodeId("routines"))?.props ?? {};
  const minutes = firstNum(F.lead)(settings) ?? 10;
  const lead =
    (Number.isInteger(minutes) && minutes >= 0 && minutes <= 1440 ? minutes : 10) * 60000;
  const allDay = firstStr(F.allDay)(settings);
  const google = firstBool(F.notifyGoogle)(settings);
  // Include local days on either side of UTC and starts beyond the window by the lead.
  const { entries } = calendarEntries(nodes, utcDay(from - 86400000), utcDay(to + lead + 86400000));
  const items: Notice[] = [];
  for (const e of entries) {
    if (
      e.state === "done" ||
      e.state === "skipped" ||
      (google !== true && synced(nodes.get(e.calendar)))
    )
      continue;
    const at =
      e.start === null
        ? allDay !== undefined && allDay !== "" && conformsToType("time", { t: "str", v: allDay })
          ? instantOf(e.day, allDay, e.zone)
          : null
        : e.start - lead;
    if (at !== null && at >= from && at < to)
      items.push({ key: e.series ? e.key : e.routine, node: e.routine, title: e.title, at });
  }
  return items;
};
