/**
 * The capture target as an elected role (DESIGN.md → Provider roles): core's
 * declaration owns `ui.capture-target` and its default answers the top
 * level; the days declaration's manifest claims a replacement at 50, so
 * days answers when it is loaded, a days failure falls back to core, and
 * choosing core on the role node elects it over days. A capture days was
 * refused a place for goes to the top level, and the next one asks again.
 */
import { Effect } from "effect";
import { afterAll, describe, expect, it } from "vitest";
import { bundledPlugin } from "@kb/contracts";
import { daysExtension } from "@kb/days";
import { coreExtension } from "@kb/operations";
import { definePlugin, makeKernel, Role, roleCall, type Kernel } from "@kb/plugin";
import { StoreState, SYSTEM_IDS, type KbNode } from "@kb/model";
import {
  capturePlace,
  CaptureTargetService,
  pageCapturePlanner,
  Refused,
  setToastSink,
  syncUiPlugins,
  topLevelCapture,
  type PageCaptureTarget,
} from "@kb/ui-sdk";
import { syncPagePlugins } from "@/test-support/page-plugins";

const role = Role(CaptureTargetService);

const node = (id: string, children: string[] = []): KbNode => ({
  id,
  text: id,
  props: {},
  children,
  createdAt: "",
  updatedAt: "",
});

function provider(name: string, answer: PageCaptureTarget) {
  return definePlugin({ name, apply: (ctx) => ctx.provide(CaptureTargetService, answer) });
}

function kernelWith(days: PageCaptureTarget | null): Kernel {
  const kernel = makeKernel({ host: "page" });
  Effect.runSync(kernel.load(bundledPlugin(coreExtension, provider("core", topLevelCapture))));
  if (days !== null)
    Effect.runSync(kernel.load(bundledPlugin(daysExtension, provider("days", days))));
  return kernel;
}

const ask = (kernel: Kernel) =>
  Effect.runPromise(roleCall(kernel, role, (target) => Effect.promise(target), 1_000));

describe("ui.capture-target", () => {
  it("core's default answers the top level when no family replaces it", async () => {
    const kernel = kernelWith(null);
    expect(await ask(kernel)).toBeNull();
    expect(kernel.roles().find((r) => r.role === role.name)?.elected).toBe("core");
  });

  it("days' manifest claim is elected over core's default", async () => {
    const kernel = kernelWith(() => Promise.resolve("days.2026-11-11"));
    expect(await ask(kernel)).toBe("days.2026-11-11");
    expect(kernel.roles().find((r) => r.role === role.name)?.elected).toBe("days");
  });

  it("a failing days provider is demoted and core's default answers", async () => {
    const kernel = kernelWith(() => Promise.reject(new Error("refused")));
    expect(await ask(kernel)).toBeNull();
  });

  it("choosing core on the role node elects core over days", async () => {
    const kernel = kernelWith(() => Promise.resolve("days.2026-11-11"));
    Effect.runSync(kernel.configureRoles(new Map([[role.name, "core"]])));
    expect(await ask(kernel)).toBeNull();
  });
});

describe("the page's own capture", () => {
  afterAll(() => syncUiPlugins([]));

  it("goes to the top level when its place is refused, says so, and asks again next time", async () => {
    const told: string[] = [];
    setToastSink((message) => told.push(message));
    let away = true;
    const days: PageCaptureTarget = () =>
      away ? Promise.reject(new Refused("kb is not reachable.")) : Promise.resolve("days.today");
    syncPagePlugins([bundledPlugin(daysExtension, provider("days", days))]);
    expect(await capturePlace()).toEqual({ parent: null });
    expect(told).toEqual([
      "Added at the top level, as its usual place did not open: kb is not reachable.",
    ]);
    away = false;
    expect(await capturePlace()).toEqual({ parent: "days.today" });
  });

  it("is the top level for an action's add while its place is in Trash", async () => {
    const days = provider("days", () => Promise.resolve("days.today"));
    syncPagePlugins([bundledPlugin(daysExtension, days)]);
    const planned = (...inTrash: string[]) =>
      Effect.runPromise(
        pageCapturePlanner(
          StoreState.of([
            node(SYSTEM_IDS.trash, inTrash),
            node("days.week", ["days.today"]),
            node("days.today"),
          ]),
        ),
      );
    expect(await planned()).toEqual({ parent: "days.today", upserts: [] });
    expect(await planned("days.week")).toEqual({ parent: null, upserts: [] });
  });
});
