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
  function* (ctx: Delivery, extra?: string) {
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
        const notices: { title: string; receipt?: { key: string; at: number } }[] = [];
        for (const { id, at, title } of items) {
          if (at >= now - recent && at <= now)
            notices.push({ title, receipt: { key: JSON.stringify([store.key, id, at]), at } });
        }
        if (extra !== undefined) notices.push({ title: extra });
        for (const { title, receipt } of notices) {
          if (receipt && delivered.has(receipt.key)) continue;
          const problem = shell.notify(title, store.name);
          if (problem !== undefined) return { store, read: true, problem };
          if (receipt) {
            delivered.set(receipt.key, receipt.at);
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

export const testNotifications = Effect.fn("desktop.notifications.test")(function* (
  ctx: Delivery & { shell: Pick<Shell, "alert"> },
) {
  const results = yield* pollNotifications(ctx, "Test notification");
  if (ctx.quitting) return;
  if (!results) {
    ctx.shell.alert("Could not deliver notifications.");
    return;
  }
  const active = results.filter((result) => result !== undefined);
  if (active.length === 0) {
    ctx.shell.alert("Open a local store or pair a remote store first.");
    return;
  }
  const failed = active.filter((result) => !result.read).map(({ store }) => store.name);
  const problems = new Set(
    active.flatMap((result) => (result.problem !== undefined ? [result.problem] : [])),
  );
  if (failed.length > 0) problems.add(`Could not read notifications from ${failed.join(", ")}.`);
  if (problems.size > 0) ctx.shell.alert([...problems].join("\n"));
});
