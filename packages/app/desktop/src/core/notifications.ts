import { Clock, Effect, Option } from "effect";
import { Upcoming } from "@kb/contracts";
import { callAction, decodeAnswer } from "./host.ts";
import type { DesktopConfig } from "./config.ts";
import type { Shell } from "./shell.ts";
import type { Store, Stores } from "./stores.ts";

interface Delivery {
  readonly config: DesktopConfig;
  readonly stores: Pick<Stores, "credential">;
  readonly windows: ReadonlyMap<string, { readonly store: Store; readonly origin: string }>;
  readonly shell: Pick<Shell, "notify">;
  readonly quitting: boolean;
}

type Target = { store: Store; origin: string };
const recent = 30 * 60_000;

const read = Effect.fn("desktop.notifications.read")(
  function* (stores: Delivery["stores"], target: Target, now: number) {
    const token = yield* stores.credential(target.store);
    const body = yield* callAction(
      { origin: target.origin, ...(token === undefined ? {} : { token }) },
      Upcoming.id,
      { from: now - recent, to: now + 1 },
    );
    const answer = Option.getOrUndefined(decodeAnswer(body));
    if (answer?.status !== "succeeded") return undefined;
    return Upcoming.outputSchema.safeParse(answer.output).data?.items;
  },
  Effect.orElseSucceed(() => undefined),
);

export const pollNotifications = Effect.fn("desktop.notifications.poll")(
  function* (ctx: Delivery) {
    const { config, stores, windows, shell } = ctx;
    const now = yield* Clock.currentTimeMillis;
    const targets: Target[] = [...windows.values()].filter(({ store }) => store.kind === "local");
    for (const remote of config.settings.remotes) {
      if (remote.deviceId !== undefined)
        targets.push({ store: { kind: "remote", ...remote }, origin: remote.origin });
    }
    return yield* Effect.forEach(
      targets,
      Effect.fnUntraced(function* (target) {
        const { store } = target;
        const items = yield* read(stores, target, now);
        if (ctx.quitting) return undefined;
        if (
          store.kind === "local"
            ? !windows.has(store.key)
            : !config.settings.remotes.some(
                (r) => r.key === store.key && r.deviceId === store.deviceId,
              )
        )
          return undefined;
        if (items === undefined) return { store, read: false };
        // Read and save receipts together, after the last asynchronous step.
        const delivered = config.deliveries(now - recent);
        for (const { id, at, title } of items) {
          const key = JSON.stringify([store.key, id, at]);
          if (at <= now && at >= now - recent && !delivered.has(key)) {
            shell.notify(title, store.name);
            delivered.set(key, at);
            config.saveDeliveries(delivered);
          }
        }
        return { store, read: true };
      }),
      { concurrency: 4 },
    );
  },
  Effect.catchCause(() => Effect.logWarning("Could not deliver desktop notifications")),
);
