import { Effect } from "effect";
import { NotificationPoint } from "@kb/contracts";
import { definePlugin } from "@kb/plugin";
import { routinesExtension } from "./seed.ts";

export const routinesRegistryPlugin = definePlugin({
  name: routinesExtension.name,
  apply: Effect.fn("routines.registry")(function* (ctx) {
    const { eventNotices } = yield* Effect.promise(() => import("./notifications.ts"));
    yield* ctx.contribute(NotificationPoint, { id: "events", value: eventNotices });
  }),
});
