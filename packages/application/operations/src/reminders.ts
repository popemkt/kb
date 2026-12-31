import { DateTime } from "effect";
import type { NoticeReader, Notice } from "@kb/contracts";
import { conformsToType, firstStr } from "@kb/model";

export const REMIND_AT = "sys.f.remindAt";
export const reminders: NoticeReader = (nodes, { from, to }) => {
  const items: Notice[] = [];
  for (const node of nodes.values()) {
    const value = firstStr(REMIND_AT)(node.props);
    if (value === undefined || value === "" || !conformsToType("instant", { t: "str", v: value }))
      continue;
    const at = DateTime.toEpochMillis(DateTime.makeUnsafe(value));
    if (at >= from && at < to) items.push({ key: node.id, title: node.text, at, node: node.id });
  }
  return items;
};
