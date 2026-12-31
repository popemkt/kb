import { pairedDevices, captureCredential } from "./capture-devices.ts";
import { Clock, Effect } from "effect";
import { z } from "zod";
import {
  NotificationPush,
  CaptureDeviceDigest,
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

const subscription = z.object({ enabled: z.boolean() });
export const subscribeDef = {
  id: "notifications.subscribe",
  title: "Register for notification changes",
  description: "Check push availability or register this paired device's return address.",
  callers: ["capture-device"],
  callerOutput: { "capture-device": subscription },
  mode: { kind: "write", outsideRoot: true },
  inputSchema: z.object({ endpoint: z.string().max(2048).optional() }),
  outputSchema: subscription,
} satisfies ActionDefinition;

const transport = Effect.flatten(NotificationPush.current);

export const subscribeEffect = Effect.fn("notifications.subscribe")(function* (
  input: z.infer<typeof subscribeDef.inputSchema>,
) {
  const digest = yield* CaptureDeviceDigest;
  const ctx = yield* KbCtx;
  const device = digest === undefined ? undefined : captureCredential(ctx.index.stored, digest);
  if (!device) return yield* domainError("forbidden", "Pair this device first");
  const push = yield* transport;
  if (!push) return { enabled: false };
  if (input.endpoint === undefined) return { enabled: true };
  const enabled = yield* push.subscribe(device.id, input.endpoint).pipe(
    Effect.timeout("25 seconds"),
    Effect.catchCause(() => Effect.succeed(false)),
  );
  return { enabled };
});

/** Only a comparison cache lives in the observer. The read itself always starts at the store. */
export const observeUpcoming = Effect.fn("notifications.observe")(function* (
  previous: string | undefined,
) {
  const ctx = yield* KbCtx;
  if (!pairedDevices(ctx.index.stored).length) return undefined;
  const push = yield* transport;
  if (!push) return previous;
  const from = (yield* Clock.currentTimeMillis) - 1800000;
  const next = JSON.stringify(yield* upcomingEffect({ from, to: from + 604800000 }));
  if (previous !== undefined && previous !== next) {
    const devices = pairedDevices(ctx.index.stored).map((device) => device.id);
    yield* push.wake(devices).pipe(Effect.timeout("30 seconds"), Effect.ignoreCause);
  }
  return next;
});
