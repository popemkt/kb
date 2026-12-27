/**
 * Where a page that loads at the root opens (DESIGN.md → Provider roles,
 * DESIGN-UI.md → Days): the `ui.landing` role, which core owns and days
 * replaces through its manifest, asked once per page load, only for a page
 * that has stood at the root since its load began, with nothing in its URL,
 * and for about 4 s at most.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { bundledPlugin } from "@kb/contracts";
import { daysExtension } from "@kb/days";
import { definePlugin } from "@kb/plugin";
import {
  getPath,
  landOnce,
  LandingService,
  navigate,
  setToastSink,
  syncUiPlugins,
  type Landing,
  watchLanding,
} from "@kb/ui-sdk";
import { installDomGlobals } from "@kb/ui-test-kit";
import { syncPagePlugins } from "@/test-support/page-plugins";

let restore: () => void = () => {};
beforeAll(() => {
  restore = installDomGlobals().restore;
});
afterAll(() => {
  syncUiPlugins([]);
  restore();
});
afterEach(() => {
  window.history.replaceState({}, "", "/");
});

/** Days' page half reduced to its landing, under days' own declaration. */
function daysLanding(answer: Landing) {
  return bundledPlugin(
    daysExtension,
    definePlugin({ name: "days", apply: (ctx) => ctx.provide(LandingService, answer) }),
  );
}

/** A days landing that counts its calls and answers `id`. */
function counted(id: string) {
  const calls = { n: 0 };
  const answer: Landing = () => {
    calls.n += 1;
    return Promise.resolve(id);
  };
  return { calls, answer };
}

describe("ui.landing", () => {
  it("with only core's default, a page at the root stays home", async () => {
    syncPagePlugins([]);
    await watchLanding()();
    expect(getPath()).toBe("/");
  });

  it("days, elected over core, opens today's node in place of the root", async () => {
    syncPagePlugins([daysLanding(() => Promise.resolve("days.2026-11-11"))]);
    const depth = window.history.length;
    await watchLanding()();
    expect(getPath()).toBe("/node/days.2026-11-11");
    expect(window.history.length).toBe(depth);
  });

  it("waits for a slow answer that comes within its budget", async () => {
    vi.useFakeTimers();
    try {
      const pending = Promise.withResolvers<string>();
      syncPagePlugins([daysLanding(() => pending.promise)]);
      const landing = watchLanding()();
      await vi.advanceTimersByTimeAsync(3_500);
      expect(getPath()).toBe("/");
      pending.resolve("days.2026-11-11");
      await landing;
      expect(getPath()).toBe("/node/days.2026-11-11");
    } finally {
      vi.useRealTimers();
    }
  });

  it("a landing that fails stays home and tells the person why", async () => {
    const told: string[] = [];
    setToastSink((message) => told.push(message));
    syncPagePlugins([
      daysLanding(() => Promise.reject(new Error("2026-11-11's node was refused: locked"))),
    ]);
    await watchLanding()();
    expect(getPath()).toBe("/");
    expect(told).toEqual(["Stayed home: 2026-11-11's node was refused: locked"]);
  });

  it("a landing that answers home says nothing", async () => {
    const told: string[] = [];
    setToastSink((message) => told.push(message));
    syncPagePlugins([daysLanding(() => Promise.resolve(null))]);
    await watchLanding()();
    expect(getPath()).toBe("/");
    expect(told).toEqual([]);
  });

  it("a page that loads anywhere but the root, or with a query, is not asked", async () => {
    const { calls, answer } = counted("days.2026-11-11");
    syncPagePlugins([daysLanding(answer)]);
    window.history.replaceState({}, "", "/settings");
    await watchLanding()();
    expect(getPath()).toBe("/settings");
    window.history.replaceState({}, "", "/?q=x");
    await watchLanding()();
    expect(getPath()).toBe("/");
    expect(calls.n).toBe(0);
  });

  it("a person who moves while the answer is pending stays where they went", async () => {
    const pending = Promise.withResolvers<string>();
    syncPagePlugins([daysLanding(() => pending.promise)]);
    const landing = watchLanding()();
    await Promise.resolve();
    navigate("/settings");
    // It settles at the move, not at the answer: a shell that holds its
    // first paint on it draws where the person went.
    await landing;
    expect(getPath()).toBe("/settings");
    pending.resolve("days.2026-11-11");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(getPath()).toBe("/settings");
  });

  it.each([
    ["loaded elsewhere", "/node/x"],
    ["loaded at the root and left it", "/"],
  ])("a page that %s, and goes home while it loads, stays home", async (_, loadedAt) => {
    const { calls, answer } = counted("days.2026-11-11");
    syncPagePlugins([daysLanding(answer)]);
    window.history.replaceState({}, "", loadedAt);
    const land = watchLanding();
    navigate("/settings");
    navigate("/");
    await land();
    expect(getPath()).toBe("/");
    expect(calls.n).toBe(0);
  });

  it("is asked once per page load: days switched on later, or reloaded, never moves the page", async () => {
    syncPagePlugins([]);
    await landOnce()();
    expect(getPath()).toBe("/");
    const { calls, answer } = counted("days.2026-11-11");
    syncPagePlugins([daysLanding(answer)]);
    await landOnce()();
    syncPagePlugins([]);
    syncPagePlugins([daysLanding(answer)]);
    await landOnce()();
    expect(getPath()).toBe("/");
    expect(calls.n).toBe(0);
  });
});
