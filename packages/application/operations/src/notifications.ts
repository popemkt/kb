import { Effect } from "effect";
import { z } from "zod";
import {
  FamilyKernels,
  KbCtx,
  NotificationPoint,
  type ActionDefinition,
  type NoticeWindow,
  type NoticeReader,
} from "@kb/contracts";
import { domainError, trashedIn, type NodeLike } from "@kb/model";
import { digestText } from "./capture-model.ts";

const instant = z.int().min(0).max(253402041600000);
const fields = { title: z.string().trim().min(1), at: instant, node: z.string().min(1) };
const candidate = z.object({ ...fields, key: z.string().min(1) });
const receipt = z.object({ ...fields, id: z.string() });
const limit = 128;
const outputSchema = z.object({ items: z.array(receipt).max(limit) });
export const upcomingDef = {
  id: "notifications.upcoming",
  title: "Upcoming notifications",
  description: "Read up to 128 notifications in [from, to) in Unix milliseconds, up to seven days.",
  mode: { kind: "read" },
  callers: ["person", "program", "capture-device"],
  callerOutput: { "capture-device": outputSchema },
  inputSchema: z.object({ from: instant, to: instant }),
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
