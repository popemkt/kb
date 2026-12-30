import { Effect } from "effect";
import type { z } from "zod";
import {
  FamilyKernels,
  Upcoming,
  KbCtx,
  NotificationPoint,
  type ActionDefinition,
  type NoticeWindow,
  type NoticeReader,
} from "@kb/contracts";
import { domainError, trashedIn, type NodeLike } from "@kb/model";
import { digestText } from "./capture-model.ts";

const { outputSchema, candidate, receipt, limit } = Upcoming;
export const upcomingDef = {
  id: Upcoming.id,
  title: "Upcoming notifications",
  description: "Read up to 128 notifications in [from, to) in Unix milliseconds, up to seven days.",
  mode: { kind: "read" },
  callers: ["person", "program", "capture-device"],
  callerOutput: { "capture-device": outputSchema },
  inputSchema: Upcoming.inputSchema,
  outputSchema,
} satisfies ActionDefinition;

function collect(reader: NoticeReader, nodes: ReadonlyMap<string, NodeLike>, window: NoticeWindow) {
  const valid = new Map<string, z.infer<typeof candidate>>();
  try {
    for (const raw of reader(nodes, window)) {
      const item = candidate.safeParse(raw).data;
      if (
        item &&
        nodes.has(item.node) &&
        item.at >= window.from &&
        item.at < window.to &&
        !valid.has(item.key)
      )
        valid.set(item.key, item);
    }
  } catch {
    // A trusted reader can still throw on bad data. Discard its partial answer.
    valid.clear();
  }
  return [...valid.values()];
}

export const upcomingEffect = Effect.fn("notifications.upcoming")(function* (window: NoticeWindow) {
  if (window.from >= window.to || window.to - window.from > 604800000)
    return yield* domainError("invalid_input", "Choose a positive window of at most seven days");
  const nodes = new Map((yield* KbCtx).nodes.map((n) => [n.id, n]));
  for (const id of trashedIn(nodes).keys()) nodes.delete(id);
  const readers = (yield* FamilyKernels).flatMap(({ kernel }) =>
    kernel.contributions(NotificationPoint),
  );
  const items: z.infer<typeof receipt>[] = [];
  for (const reader of readers) {
    for (const { key, title, at, node } of collect(reader.value, nodes, window)) {
      const id = yield* digestText(JSON.stringify([reader.id, key]));
      items.push({ id, title: Array.from(title).slice(0, 200).join(""), at, node });
    }
  }
  return {
    items: items.toSorted((a, b) => a.at - b.at || a.id.localeCompare(b.id)).slice(0, limit),
  };
});
