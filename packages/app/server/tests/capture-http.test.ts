import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Schema } from "effect";
import {
  ActionPoint,
  ActionReceiptSchema,
  CAPTURE_CONTRACT,
  CAPTURE_PAIR,
  CAPTURE_PAIR_CODE,
  CAPTURE_REVOKE,
  CAPTURE_SUBMIT,
  CapturePairReceiptSchema,
  CaptureReceiptSchema,
  CoreInvoke,
  CurrentCall,
  defineExtension,
  extensionNamespace,
  provideAction,
  type ExtensionEntry,
} from "@kb/contracts";
import { pairedDevices } from "@kb/operations";
import { definePlugin } from "@kb/plugin";
import { STORE_BACKENDS, bunFileSystemLayer, createStore, invoke, openKb } from "@kb/runtime";
import { FakeTab } from "@kb/test-kit";
import { startUi } from "../src/server.ts";

async function read(response: Response) {
  return ActionReceiptSchema.parse(await response.json());
}

for (const backend of STORE_BACKENDS) {
  test(`the capture HTTP wire pairs once, stays scoped, and observes revocation (${backend})`, async () => {
    const root = await mkdtemp(join(tmpdir(), "kb-capture-http-"));
    await Effect.runPromise(createStore(root, backend).pipe(Effect.provide(bunFileSystemLayer)));
    const ctx = await openKb(root);
    let handle = await Effect.runPromise(startUi({ root, port: 0, captureOnly: true }));
    try {
      const post = (id: string, input: unknown = {}, token?: string) =>
        fetch(`${handle.url}/api/action`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }),
          },
          body: JSON.stringify({ id, input, approved: true }),
        });
      const discovery = await read(await post("kb.manifest"));
      expect(discovery).toMatchObject({
        status: "succeeded",
        output: { captureContract: CAPTURE_CONTRACT },
      });
      if (discovery.status === "succeeded")
        expect(discovery.output).toEqual({ captureContract: 1 });

      expect((await post("node.add", { text: "forbidden" })).status).toBe(403);
      expect((await fetch(`${handle.url}/api/graph`)).status).toBe(403);
      expect((await post(CAPTURE_PAIR_CODE)).status).toBe(403);

      const issued = await invoke(ctx, { id: CAPTURE_PAIR_CODE, input: {}, approved: true });
      if (issued.status !== "succeeded") throw new Error(JSON.stringify(issued));
      const { code } = issued.output as { code: string };
      const input = { code, deviceName: "Phone" };
      const paired = await read(await post(CAPTURE_PAIR, input));
      if (paired.status !== "succeeded") throw new Error(JSON.stringify(paired));
      const { token, deviceId, store } = CapturePairReceiptSchema.parse(paired.output);
      expect(await read(await post(CAPTURE_PAIR, input))).toMatchObject({
        status: "failed",
        code: "forbidden",
      });
      expect((await post("graph.search", { text: "query" }, token)).status).toBe(403);
      expect((await post("kb.manifest", {}, "kbcap_bad")).status).toBe(403);

      expect((await post("notifications.subscribe")).status).toBe(403);
      expect(await read(await post("notifications.subscribe", {}, token))).toMatchObject({
        status: "succeeded",
        output: { enabled: false },
      });
      expect(await invoke(ctx, { id: "notifications.subscribe", input: {} })).toMatchObject({
        status: "failed",
        code: "forbidden",
      });
      const window = { from: 1800000000000, to: 1800000000001 };
      const reminder = await invoke(ctx, {
        id: "node.add",
        input: {
          parent: null,
          text: "Dentist",
          props: [{ field: "sys.f.remindAt", value: { t: "str", v: "2027-01-15T15:00:00+07:00" } }],
        },
      });
      if (reminder.status !== "succeeded") throw new Error(reminder.message);
      const node = (reminder.output as { id: string }).id;
      expect((await post("notifications.upcoming", window)).status).toBe(403);
      expect((await post("node.get", { id: node }, token)).status).toBe(403);
      const upcoming = await read(await post("notifications.upcoming", window, token));
      if (upcoming.status !== "succeeded") throw new Error(upcoming.message);
      expect(upcoming.output).toEqual({
        items: [{ id: expect.any(String), title: "Dentist", node, at: window.from }],
      });

      const share = {
        captureId: crypto.randomUUID(),
        capturedAt: "2026-11-18T01:00:00Z",
        text: "Hello from my phone",
        target: { store: store.key },
      };
      expect((await post(CAPTURE_SUBMIT, share)).status).toBe(403);
      const sent = await read(await post(CAPTURE_SUBMIT, share, token));
      if (sent.status !== "succeeded") throw new Error(JSON.stringify(sent));
      expect(CaptureReceiptSchema.parse(sent.output)).toMatchObject({
        captureId: share.captureId,
        store: store.key,
      });

      await Effect.runPromise(handle.stop);
      handle = await Effect.runPromise(startUi({ root, port: 0, captureOnly: true }));
      expect(await read(await post(CAPTURE_SUBMIT, share, token))).toEqual(sent);
      expect(await invoke(ctx, { id: CAPTURE_SUBMIT, input: share })).toMatchObject({
        status: "failed",
        code: "conflict",
      });
      expect(
        await invoke(ctx, { id: CAPTURE_REVOKE, input: { deviceId }, approved: true }),
      ).toMatchObject({
        status: "succeeded",
      });
      expect((await post(CAPTURE_SUBMIT, share, token)).status).toBe(403);
      expect((await post("notifications.upcoming", window, token)).status).toBe(403);
      expect((await post("notifications.subscribe", {}, token)).status).toBe(403);
      expect((await post("kb.manifest", {}, token)).status).toBe(403);
      expect(JSON.stringify(ctx.nodes)).not.toContain(token);
      expect(JSON.stringify(ctx.nodes)).not.toContain(code);
    } finally {
      await Effect.runPromise(handle.stop);
      await rm(root, { recursive: true, force: true });
    }
  });
}

for (const backend of STORE_BACKENDS) {
  test(`a person issues and revokes a device's credential from the page, and no program does (${backend})`, async () => {
    const root = await mkdtemp(join(tmpdir(), "kb-capture-person-"));
    await Effect.runPromise(createStore(root, backend).pipe(Effect.provide(bunFileSystemLayer)));
    const ctx = await openKb(root);
    const ui = await Effect.runPromise(startUi({ root, port: 0, openBrowser: false }));
    const call = async (from: "page" | "program", id: string, input: unknown, envelope = {}) => {
      const response = await fetch(`${ui.url}/api/action`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(from === "page" ? { origin: ui.url } : {}),
        },
        body: JSON.stringify({ id, input, approved: true, ...envelope }),
      });
      return read(response);
    };
    const issue = async () => {
      const receipt = await call("page", CAPTURE_PAIR_CODE, {});
      if (receipt.status !== "succeeded") throw new Error(JSON.stringify(receipt));
      return Schema.decodeUnknownSync(
        Schema.Struct({ code: Schema.String, deviceId: Schema.String }),
      )(receipt.output);
    };
    const pair = (code: string, deviceName: string) =>
      call("program", CAPTURE_PAIR, { code, deviceName });
    const stored = async () => (await openKb(root)).index.stored;
    const paired = async () => pairedDevices(await stored()).map((device) => device.text);
    const records = async () => (await stored()).get("sys.capture.devices")?.children.length;
    const asked = { status: "failed", code: "approval_required" };
    try {
      expect(await call("program", CAPTURE_PAIR_CODE, {})).toMatchObject(asked);
      // What the page relays for an agent is the agent's, not the person's click.
      const relayed = { caller: "program" };
      expect(await call("page", CAPTURE_PAIR_CODE, {}, relayed)).toMatchObject(asked);
      expect(await records()).toBe(0);

      const phone = await issue();
      const laptop = await issue();
      expect(await paired()).toEqual([]);
      expect(await pair(phone.code, "Phone")).toMatchObject({ status: "succeeded" });
      expect(await paired()).toEqual(["Phone"]);

      const revoke = { deviceId: phone.deviceId };
      expect(await call("program", CAPTURE_REVOKE, revoke)).toMatchObject(asked);
      expect(await paired()).toEqual(["Phone"]);
      expect(await call("page", CAPTURE_REVOKE, revoke)).toMatchObject({ status: "succeeded" });
      expect(await paired()).toEqual([]);

      // A code nobody used in time stops working, and the next one takes its record.
      const past = { t: "str", v: "2026-01-01T00:00:00.000Z" };
      const expiry = "sys.f.capture.expiry";
      const expired = await invoke(ctx, {
        id: "node.update",
        input: {
          id: laptop.deviceId,
          unsetProps: [{ field: expiry }],
          setProps: [{ field: expiry, value: past }],
          force: true,
        },
      });
      expect(expired).toMatchObject({ status: "succeeded" });
      expect(await pair(laptop.code, "Laptop")).toMatchObject({ code: "forbidden" });
      const before = await records();
      const again = await issue();
      expect(again.deviceId).toBe(laptop.deviceId);
      expect(await records()).toBe(before);
      expect(await pair(laptop.code, "Laptop")).toMatchObject({ code: "forbidden" });
      expect(await pair(again.code, "Laptop")).toMatchObject({ status: "succeeded" });
      expect(await paired()).toEqual(["Laptop"]);
    } finally {
      await Effect.runPromise(ui.stop);
      await rm(root, { recursive: true, force: true });
    }
  });
}

const deviceEchoDecl = defineExtension({ name: "device-echo", label: "Device Echo" });
const DEVICE_ECHO: ExtensionEntry = {
  declaration: deviceEchoDecl,
  entry: definePlugin({
    name: deviceEchoDecl.name,
    namespace: extensionNamespace(deviceEchoDecl.name),
    apply: (ctx) =>
      Effect.all(
        [
          ctx.contribute(
            ActionPoint,
            provideAction({
              id: "ping",
              title: "Device ping",
              description: "Admits paired capture devices via declaration, with no server edit.",
              mode: { kind: "read" },
              callers: ["person", "program", "capture-device"],
              context: { note: "subject" },
              inputSchema: Schema.toStandardSchemaV1(
                Schema.toStandardJSONSchemaV1(Schema.Struct({ note: Schema.String })),
              ),
              outputSchema: {
                parse: Schema.decodeUnknownSync(
                  Schema.Struct({ pong: Schema.String, via: Schema.optional(Schema.String) }),
                ),
              },
              effect: (input: { note: string }) =>
                Effect.gen(function* () {
                  const call = yield* CurrentCall;
                  return { pong: input.note, via: call?.invocation.via };
                }),
            }),
          ),
          ctx.contribute(
            ActionPoint,
            provideAction({
              id: "private",
              title: "Private action",
              description: "Omits callers, so defaults to person and program only.",
              mode: { kind: "read" },
              inputSchema: { parse: (v: unknown) => v },
              outputSchema: {
                parse: Schema.decodeUnknownSync(Schema.Struct({ secret: Schema.Boolean })),
              },
              effect: () => Effect.succeed({ secret: true }),
            }),
          ),
          ctx.contribute(
            ActionPoint,
            provideAction({
              id: "nested",
              title: "Nested CoreInvoke probe",
              description:
                "Invokes another action via CoreInvoke while running under a device caller.",
              mode: { kind: "read" },
              callers: ["person", "program", "capture-device"],
              inputSchema: {
                parse: Schema.decodeUnknownSync(Schema.Struct({ target: Schema.String })),
              },
              outputSchema: { parse: (v: unknown) => v },
              effect: (input: { target: string }) =>
                Effect.gen(function* () {
                  const coreInvoke = yield* CoreInvoke;
                  if (coreInvoke === null) return { status: "no-core" };
                  return yield* coreInvoke({ id: input.target, input: {} }, "read");
                }),
            }),
          ),
        ],
        { discard: true },
      ),
  }),
};

function postAction(base: string, id: string, input: unknown = {}, token?: string) {
  return fetch(`${base}/api/action`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify({ id, input }),
  });
}

test("a new action declaring device access is admitted with no server edit, and undeclared actions are refused", async () => {
  const root = await mkdtemp(join(tmpdir(), "kb-capture-declared-"));
  const ctx = await openKb(root);
  const captureOnly = await Effect.runPromise(
    startUi({ root, port: 0, captureOnly: true, extensions: [DEVICE_ECHO] }),
  );
  const mainUi = await Effect.runPromise(
    startUi({ root, port: 0, openBrowser: false, extensions: [DEVICE_ECHO] }),
  );
  const tab = await Effect.runPromise(FakeTab.open(mainUi.at, "tab.capture-test"));
  try {
    // Pair against the main kb ui listener (one store URL serves both UI and capture).
    const issued = await invoke(ctx, { id: CAPTURE_PAIR_CODE, input: {}, approved: true });
    if (issued.status !== "succeeded") throw new Error(JSON.stringify(issued));
    const { code } = issued.output as { code: string };
    const pairRes = await postAction(mainUi.url, CAPTURE_PAIR, { code, deviceName: "Android" });
    expect(pairRes.status).toBe(200);
    expect(pairRes.headers.get("cache-control")).toBe("no-store");
    const paired = await read(pairRes);
    if (paired.status !== "succeeded") throw new Error(JSON.stringify(paired));
    const { token, store } = CapturePairReceiptSchema.parse(paired.output);

    const ping = (input: unknown, fromPage: boolean) =>
      fetch(`${mainUi.url}/api/action`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(fromPage ? { origin: mainUi.url } : { Authorization: `Bearer ${token}` }),
        },
        body: JSON.stringify({
          id: "ext.device-echo.ping",
          input,
          session: tab.id,
          via: "capture-test",
        }),
      });
    const pageReceipt = await ping({}, true);
    expect(await pageReceipt.json()).toMatchObject({
      status: "succeeded",
      output: { pong: "n.fake-tab-root", via: "capture-test" },
      context: { note: { from: "subject", value: "n.fake-tab-root" } },
    });
    const baseline = await postAction(mainUi.url, "ext.device-echo.ping", {}, token);
    const baselineBody: unknown = await baseline.json();
    expect(baselineBody).toMatchObject({ status: "failed", code: "invalid_input" });
    expect(await (await ping({}, false)).json()).toEqual(baselineBody);
    const plainPing = await postAction(
      mainUi.url,
      "ext.device-echo.ping",
      { note: "public" },
      token,
    );
    const plainBody: unknown = await plainPing.json();
    expect(plainBody).toEqual({
      status: "succeeded",
      id: "ext.device-echo.ping",
      output: { pong: "public" },
      rev: expect.any(Number),
      manifest: expect.any(String),
    });
    expect(await (await ping({ note: "public" }, false)).json()).toEqual(plainBody);

    // Main kb ui listener accepts a paired device credential for discovery and capture.
    const mainManifest = await read(await postAction(mainUi.url, "kb.manifest", {}, token));
    expect(mainManifest).toMatchObject({
      status: "succeeded",
      output: { captureContract: CAPTURE_CONTRACT },
    });
    if (mainManifest.status === "succeeded") {
      expect(mainManifest.output).toEqual({ captureContract: CAPTURE_CONTRACT });
    }
    const share = {
      captureId: crypto.randomUUID(),
      capturedAt: "2026-11-20T12:00:00Z",
      text: "Captured on the main UI URL",
      target: { store: store.key },
    };
    const submitted = await read(await postAction(mainUi.url, CAPTURE_SUBMIT, share, token));
    expect(submitted).toMatchObject({ status: "succeeded" });

    // Main kb ui listener still serves regular UI/program callers normally.
    expect((await fetch(`${mainUi.url}/api/graph`)).status).toBe(200);
    expect((await fetch(`${mainUi.url}/api/manifest`)).status).toBe(200);
    expect((await fetch(`${captureOnly.url}/api/manifest`)).status).toBe(403);
    expect((await fetch(captureOnly.url)).status).toBe(403);
    const captureFromPage = await fetch(`${captureOnly.url}/api/action`, {
      method: "POST",
      headers: { origin: captureOnly.url, "content-type": "application/json" },
      body: JSON.stringify({ id: "kb.manifest", input: {} }),
    });
    expect(captureFromPage.status).toBe(403);
    expect(
      (await fetch(`${mainUi.url}/api/graph`, { headers: { Authorization: `Bearer ${token}` } }))
        .status,
    ).toBe(403);

    // The newly declared device action works on both --capture-only and main kb ui with no server edit.
    for (const base of [captureOnly.url, mainUi.url]) {
      const manifestRoute = await fetch(`${base}/api/manifest`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(manifestRoute.status).toBe(403);
      const ok = await postAction(base, "ext.device-echo.ping", { note: "hello" }, token);
      expect(ok.status).toBe(200);
      expect(await read(ok)).toMatchObject({ status: "succeeded", output: { pong: "hello" } });

      // Undeclared action is refused with the same 403 text.
      const denied = await postAction(base, "ext.device-echo.private", {}, token);
      expect(denied.status).toBe(403);
      expect(await read(denied)).toMatchObject({
        status: "failed",
        code: "forbidden",
        message: "this listener or credential only admits capture actions",
      });

      // Nested CoreInvoke from a device action cannot reach an undeclared action,
      // and still projects kb.manifest for capture-device.
      const nestedDenied = await read(
        await postAction(
          base,
          "ext.device-echo.nested",
          { target: "ext.device-echo.private" },
          token,
        ),
      );
      expect(nestedDenied).toMatchObject({
        status: "succeeded",
        output: { status: "failed", code: "forbidden" },
      });
      for (const target of ["node.add", "ext.device-echo.unknown"]) {
        const nested = await read(
          await postAction(base, "ext.device-echo.nested", { target }, token),
        );
        expect(nested).toEqual({
          status: "succeeded",
          id: "ext.device-echo.nested",
          output: {
            status: "failed",
            id: target,
            code: "forbidden",
            message: "this listener or credential only admits capture actions",
          },
        });
      }
      const nestedManifest = await read(
        await postAction(base, "ext.device-echo.nested", { target: "kb.manifest" }, token),
      );
      expect(nestedManifest).toMatchObject({
        status: "succeeded",
        output: { status: "succeeded", output: { captureContract: CAPTURE_CONTRACT } },
      });
      if (nestedManifest.status === "succeeded") {
        expect((nestedManifest.output as { output: unknown }).output).toEqual({
          captureContract: CAPTURE_CONTRACT,
        });
      }
    }

    // Without a device credential on --capture-only, device-only action is refused.
    expect(
      (await postAction(captureOnly.url, "ext.device-echo.ping", { note: "anon" })).status,
    ).toBe(403);
    // With a device credential, capture.pair is refused (pairing-only on capture wire).
    expect(
      (await postAction(captureOnly.url, CAPTURE_PAIR, { code, deviceName: "Dup" }, token)).status,
    ).toBe(403);
  } finally {
    await Effect.runPromise(tab.close);
    await Effect.runPromise(captureOnly.stop);
    await Effect.runPromise(mainUi.stop);
    await rm(root, { recursive: true, force: true });
  }
});
