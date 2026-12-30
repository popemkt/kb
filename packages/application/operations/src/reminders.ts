import { DateTime } from "effect";
import { z } from "zod";
import type { NoticeReader, Notice } from "@kb/contracts";
import { firstStr } from "@kb/model";

export const REMIND_AT = "sys.f.remindAt";
const timestamp = z.iso.datetime({ offset: true });
export const reminders: NoticeReader = (nodes, { from, to }) => {
  const items: Notice[] = [];
  for (const node of nodes.values()) {
    const value = firstStr(REMIND_AT)(node.props);
    if (value === undefined || !timestamp.safeParse(value).success) continue;
    const at = DateTime.toEpochMillis(DateTime.makeUnsafe(value));
    if (at >= from && at < to) items.push({ key: node.id, title: node.text, at, node: node.id });
  }
  return items;
};
