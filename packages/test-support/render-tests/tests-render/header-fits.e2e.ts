// Deliberately .e2e.ts: Bun's recursive unit-test discovery must not load it.
//
// The shell's header fits every width (DESIGN-UI.md → Shell → The header
// fits every width): with everything it can say said at once, no button is
// narrower than it is drawn, none lies over another, and none is past the
// edge. A narrow header gives up words, never a target.
import type { Page, WebSocketRoute } from "playwright/test";
import { expect, test } from "./harness-test.ts";

const WIDTHS = [320, 360, 390, 420, 640, 1280];
const WAITING = "Settings, 2 migrations ready to review";

interface Box {
  readonly name: string;
  readonly left: number;
  readonly right: number;
  readonly width: number;
  readonly height: number;
}

/** Every button and link of the header on screen, left to right, in the next frame drawn. */
async function targets(page: Page): Promise<Box[]> {
  await page.evaluate(
    () => new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn))),
  );
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("header.kb-chrome :is(button, a)")]
      .map((el) => ({
        name: el.getAttribute("aria-label") ?? el.innerText,
        box: el.getBoundingClientRect(),
      }))
      .filter(({ box }) => box.width > 1)
      .map(({ name, box: { left, right, width, height } }) => ({
        name,
        left,
        right,
        width,
        height,
      }))
      .toSorted((a, b) => a.left - b.left),
  );
}

/** Give a page its server's messages, as one that follows edits under the root's own extensions. */
function connectWatching(socket: WebSocketRoute): WebSocketRoute {
  const server = socket.connectToServer();
  server.onMessage((message) => {
    const said = JSON.parse(String(message)) as { op: string };
    const watching = { ...said, folder: ".kb/extensions" };
    socket.send(said.op === "extension-watch" ? JSON.stringify(watching) : message);
  });
  return server;
}

/** Pending migrations, as the server would tell them. */
async function sayMigrations(page: Page): Promise<void> {
  await page.route("**/api/action", async (route) => {
    const call = route.request().postDataJSON() as { id: string };
    if (call.id !== "migration.list") return route.continue();
    const response = await route.fetch();
    const receipt = (await response.json()) as { output: { migrations: unknown[] } };
    const waiting = ["core.one", "core.two"].map((id) => ({
      id,
      title: id,
      state: null,
      pending: true,
      changes: 1,
    }));
    receipt.output.migrations = waiting;
    return route.fulfill({ response, json: receipt });
  });
}

for (const touch of [false, true]) {
  test.describe(touch ? "under a finger" : "under a pointer", () => {
    test.use({ hasTouch: touch, isMobile: touch });
    test("the header fits every width, live and offline", async ({ page }) => {
      await sayMigrations(page);
      const live: WebSocketRoute[] = [];
      let away = false;
      await page.routeWebSocket("**/ws", (socket) => {
        if (away) void socket.close();
        else live.push(connectWatching(socket), socket);
      });
      await page.goto("/");
      const status = page.locator("header [role=status]");
      await expect(status).toHaveText("live");
      await expect(page.getByRole("button", { name: WAITING })).toBeVisible();
      await expect(page.locator("[data-extension-watch]")).toBeAttached();
      const least = touch ? 44 : 24;
      const fits = async (width: number, state: string) => {
        await page.setViewportSize({ width, height: 844 });
        const boxes = await targets(page);
        const at = `${width}px, ${state}: ${boxes.map(({ name }) => name).join(" | ")}`;
        for (const [i, box] of boxes.entries()) {
          if (width < 640) expect(box.width, `${at}: ${box.name}`).toBeGreaterThanOrEqual(least);
          expect(box.left, `${at}: ${box.name} over the one before`).toBeGreaterThanOrEqual(
            boxes[i - 1]?.right ?? 0,
          );
          expect(box.right, `${at}: ${box.name} past the edge`).toBeLessThanOrEqual(width);
        }
        const names = boxes.map(({ name }) => name);
        expect(names, at).toContain("Open search palette");
        expect(names, at).toContain(WAITING);
        const words = await status.boundingBox();
        if (state === "offline") expect(words?.width, at).toBeGreaterThan(30);
      };
      for (const width of WIDTHS) await fits(width, "live");
      // Search gives up its room before a line's words are cut.
      await page.setViewportSize({ width: 1100, height: 844 });
      const lines = page.locator("[data-migrations-note] a, [data-extension-watch]");
      await expect(lines.filter({ visible: true })).toHaveCount(2);
      await expect
        .poll(() => lines.evaluateAll((all) => all.map((el) => el.scrollWidth - el.clientWidth)))
        .toEqual([0, 0]);
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(page.locator("[data-settings-dot]")).toBeVisible();
      await expect(page.locator("[data-migrations-note]")).toBeHidden();

      away = true;
      for (const socket of live) await socket.close();
      await expect(status).toHaveText("offline");
      for (const width of WIDTHS) await fits(width, "offline");
    });
  });
}
