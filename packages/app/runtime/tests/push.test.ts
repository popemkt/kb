import { definePlugin, makeKernel } from "@kb/plugin";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { coreExtension, observeUpcoming } from "@kb/operations";
import { invoke, openKb, kbRuntimeLayer } from "../src/index.ts";
import { expect, test } from "bun:test";
import { Effect } from "effect";
import {
  type PushProvider,
  type PushTransport,
  NotificationPush,
  bundledPlugin,
  defineExtension,
  CAPTURE_PAIR_CODE,
  CAPTURE_PAIR,
  CapturePairReceiptSchema,
} from "@kb/contracts";
import { configureNtfy, ntfyWith } from "../src/ntfy.ts";
import { systemSecrets } from "../src/secrets.ts";

interface PushFixture {
  readonly provider: PushProvider;
  readonly enable: (root: string) => Promise<void>;
  readonly disable: (root: string) => Promise<void>;
  readonly endpoint: (name: string) => string;
  readonly delivered: string[];
  readonly close: () => Promise<void>;
}

function pushContract(name: string, make: () => PushFixture) {
  test(
    name +
      " wakes only registered current devices, replaces destinations, isolates roots and carries no content",
    async () => {
      const fixture = make();
      const { provider, delivered, endpoint } = fixture;
      const root = crypto.randomUUID();
      try {
        expect(await Effect.runPromise(provider(root))).toBeUndefined();
        await fixture.enable(root);
        expect(await Effect.runPromise(provider(root + "2"))).toBeUndefined();
        const push = await Effect.runPromise(provider(root));
        if (!push) throw new Error("provider missing");
        for (const [device, topic] of [
          ["one", "old"],
          ["two", "second"],
          ["one", "first"],
          ["one", "first"],
        ] as const) {
          expect(await Effect.runPromise(push.subscribe(device, endpoint(topic)))).toBe(true);
        }
        for (const bad of [
          "https://elsewhere.invalid/upfirst?up=1",
          endpoint("../other"),
          endpoint("first").replace("up=1", "a=1"),
          endpoint("first") + "#x",
        ]) {
          expect(await Effect.runPromise(push.subscribe("one", bad))).toBe(false);
        }
        const reopened = await Effect.runPromise(provider(root));
        if (!reopened) throw new Error("provider missing on restart");
        await Effect.runPromise(reopened.wake(["one", "one", "unregistered"]));
        expect(delivered).toEqual(["first"]);
        await Effect.runPromise(reopened.wake(["broken", "two"]));
        expect(delivered).toEqual(["first", "second"]);
        await fixture.disable(root);
        expect(await Effect.runPromise(provider(root))).toBeUndefined();
      } finally {
        await fixture.close();
      }
    },
  );
}

pushContract("ntfy", () => {
  const secrets = systemSecrets({ platform: "freebsd" });
  const delivered: string[] = [];
  const token = crypto.randomUUID();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const valid =
        req.method === "POST" &&
        req.headers.get("authorization") === "Bearer " + token &&
        url.search === "?up=1" &&
        (await req.text()) === "refresh";
      delivered.push(valid ? url.pathname.slice(3) : "unexpected request");
      return new Response(null, { status: 204 });
    },
  });
  return {
    provider: ntfyWith(secrets),
    endpoint: (name) => server.url.origin + "/up" + name + "?up=1",
    enable: (root) =>
      Effect.runPromise(configureNtfy(root, { origin: server.url.origin, token }, secrets)),
    disable: (root) => Effect.runPromise(configureNtfy(root, undefined, secrets)),
    delivered,
    close: () => server.stop(true),
  };
});

test("only a changed projection wakes paired devices, including removal", async () => {
  const root = await mkdtemp(join(tmpdir(), "kb-push-"));
  try {
    const ctx = await openKb(root);
    const issued = await invoke(ctx, { id: CAPTURE_PAIR_CODE, input: {}, approved: true });
    if (issued.status !== "succeeded") throw new Error(issued.message);
    const paired = await invoke(ctx, {
      id: CAPTURE_PAIR,
      input: { code: (issued.output as { code: string }).code, deviceName: "Phone" },
    });
    if (paired.status !== "succeeded") throw new Error(paired.message);
    const { deviceId } = CapturePairReceiptSchema.parse(paired.output);
    const wakes: string[][] = [];
    const push: PushTransport = {
      subscribe: () => Effect.succeed(true),
      wake: (devices) =>
        Effect.sync(() => {
          wakes.push([...devices]);
        }),
    };
    const check = (previous?: string) =>
      Effect.runPromise(
        observeUpcoming(previous).pipe(
          Effect.provideService(NotificationPush.current, Effect.succeed(push)),
          Effect.provide(kbRuntimeLayer(ctx)),
        ),
      );
    const before = await check();
    await invoke(ctx, { id: "node.add", input: { parent: null, text: "Ordinary" } });
    expect(await check(before)).toEqual(before);
    const created = await invoke(ctx, {
      id: "node.add",
      input: {
        parent: null,
        text: "Appointment",
        props: [
          {
            field: "sys.f.remindAt",
            value: { t: "str", v: new Date(Date.now() + 60000).toISOString() },
          },
        ],
      },
    });
    if (created.status !== "succeeded") throw new Error(created.message);
    const due = await check(before);
    expect(wakes).toEqual([[deviceId]]);
    await invoke(ctx, {
      id: "node.update",
      input: {
        id: (created.output as { id: string }).id,
        unsetProps: [{ field: "sys.f.remindAt" }],
      },
    });
    expect(await check(due)).toEqual(before);
    expect(wakes).toEqual([[deviceId], [deviceId]]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("only the elected push provider receives a store", async () => {
  const kernel = makeKernel({ host: "registry" });
  const role = NotificationPush.role.role;
  const other = defineExtension({
    name: "other",
    label: "Other",
    manifest: { replaces: [{ role, priority: 50, why: "Use this team's distributor" }] },
  });
  const opened: string[] = [];
  try {
    for (const declaration of [coreExtension, other]) {
      const { name } = declaration;
      const plugin = definePlugin({
        name,
        apply: (ctx) =>
          ctx.provide(NotificationPush.service, (root) =>
            Effect.sync(() => {
              opened.push(name + "/" + root);
              return undefined;
            }),
          ),
      });
      await Effect.runPromise(kernel.load(bundledPlugin(declaration, plugin)));
    }
    await Effect.runPromise(NotificationPush.forStore(kernel, "first"));
    await Effect.runPromise(kernel.configureRoles(new Map([[role, coreExtension.name]])));
    await Effect.runPromise(NotificationPush.forStore(kernel, "second"));
    expect(opened).toEqual(["other/first", "core/second"]);
  } finally {
    await Effect.runPromise(kernel.shutdown);
  }
});
