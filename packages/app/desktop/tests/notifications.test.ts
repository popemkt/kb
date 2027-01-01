import { test, expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { DesktopConfig } from "../src/core/config.ts";
import { pollNotifications, testNotifications } from "../src/core/notifications.ts";
import type { Store } from "../src/core/stores.ts";

test("local and paired hosts share the action and persist separate receipts across restart", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kb-notices-"));
  let at = Date.now() - 1000;
  let answered = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const { id, input } = (await req.json()) as {
        id: string;
        input: { from: number; to: number };
      };
      const auth = req.headers.get("authorization");
      if (auth === "Bearer old") return new Response("unknown action", { status: 404 });
      if (id !== "notifications.upcoming" || input.from > at || input.to <= at)
        return new Response(null, { status: 400 });
      answered++;
      return Response.json({
        status: "succeeded",
        output: {
          items: [
            { title: auth === "Bearer remote" ? "Dentist" : "Home", node: "event", id: "occ", at },
          ],
        },
      });
    },
  });
  try {
    const origin = server.url.origin;
    const config = new DesktopConfig(dir);
    config.updateSettings((s) => ({
      ...s,
      remotes: ["old", "remote"].map((key) => ({
        key,
        name: key,
        deviceId: key,
        origin,
        accepts: [1],
      })),
    }));
    const store: Store = { kind: "local", name: "Here", key: "here", status: "served", root: dir };
    const shown: string[] = [];
    const alerts: string[] = [];
    const ctx = {
      config,
      stores: { credential: (s: Store) => Effect.succeed(s.kind === "local" ? undefined : s.key) },
      windows: new Map([[store.key, { store, origin }]]),
      shell: {
        alert: (message: string) => alerts.push(message),
        notify(title: string, name: string) {
          shown.push(name + " " + title);
          return undefined;
        },
      },
      quitting: false,
    };
    await Effect.runPromise(pollNotifications(ctx));
    await Effect.runPromise(pollNotifications({ ...ctx, config: new DesktopConfig(dir) }));
    expect(answered).toBe(4);
    expect(shown.toSorted()).toEqual(["Here Home", "remote Dentist"]);
    const before = config.deliveries(0);
    await Effect.runPromise(testNotifications(ctx));
    expect(answered).toBe(6);
    expect(shown.splice(2).toSorted()).toEqual([
      "Here Test notification",
      "remote Test notification",
    ]);
    expect(alerts).toEqual(["Could not read notifications from old."]);
    expect(config.deliveries(0)).toEqual(before);
    at += 1;
    await Effect.runPromise(
      testNotifications({ ...ctx, shell: { ...ctx.shell, notify: () => "Missing notifier." } }),
    );
    expect(alerts.at(-1)).toBe("Missing notifier.\nCould not read notifications from old.");
    expect(config.deliveries(0)).toEqual(before);
    ctx.windows.clear();
    at += 1;
    await Effect.runPromise(pollNotifications(ctx));
    expect(shown.slice(2)).toEqual(["remote Dentist"]);
  } finally {
    await server.stop(true);
    rmSync(dir, { recursive: true, force: true });
  }
});
