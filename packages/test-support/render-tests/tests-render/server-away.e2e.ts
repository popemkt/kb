// Deliberately .e2e.ts: Bun's recursive unit-test discovery must not load it.
//
// A tab whose server goes away keeps working and loses nothing (DESIGN-UI.md
// → Replica sync → Push lane, "A server that is away"; → Delivery, "A tab
// outlives its build"). What is typed stays and is saved once, in order, when
// the server is back. What the page has not loaded yet waits where it goes,
// and never takes away what is on screen.
import type { APIRequestContext, Page, WebSocketRoute } from "playwright/test";
import { expect, test } from "./harness-test.ts";

const ROOT = "render.fixture.root";

async function invoke<T>(request: APIRequestContext, id: string, input: unknown): Promise<T> {
  const response = await request.post("/api/action", { data: { id, input } });
  const receipt = (await response.json()) as { status: string; message?: string; output?: T };
  expect(receipt.status, receipt.message).toBe("succeeded");
  return receipt.output as T;
}

const add = async (request: APIRequestContext, text: string, parent: string): Promise<string> =>
  (await invoke<{ id: string }>(request, "node.add", { text, parent })).id;

async function childTexts(request: APIRequestContext, id: string): Promise<string[]> {
  const { node } = await invoke<{ node: { children: Array<{ text: string }> } }>(
    request,
    "node.get",
    { id, depth: 1 },
  );
  return node.children.map(({ text }) => text);
}

/** Put the server of `page` out of its reach, and back, without stopping it for `request`. */
async function reachOf(page: Page): Promise<(reachable: boolean) => Promise<void>> {
  let away = false;
  const live = new Set<WebSocketRoute>();
  await page.routeWebSocket("**/ws", (socket) => {
    if (away) {
      void socket.close();
      return;
    }
    socket.connectToServer();
    live.add(socket);
  });
  await page.route("**/*", (route) => (away ? route.abort("connectionrefused") : route.fallback()));
  return async (reachable) => {
    away = !reachable;
    if (away) for (const socket of live) await socket.close();
    live.clear();
  };
}

const status = (page: Page) => page.locator("header [role=status]");
const row = (page: Page, text: string) =>
  page.locator("#kb-main .kb-text", { hasText: text }).first();

/** Edit the row that says `text` from its end. */
async function editEnd(page: Page, text: string): Promise<void> {
  await row(page, text).click();
  await page.keyboard.press("End");
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test("keeps what is typed, pasted and chosen while its server is away, and saves it once", async ({
  page,
  request,
  context,
}) => {
  // The tab asks again for up to 10 s apart, and types on until it hears.
  test.setTimeout(120_000);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const parent = await add(request, "outage page", ROOT);
  await add(request, "first", parent);
  await add(request, "last", parent);
  const reach = await reachOf(page);
  await page.goto(`/node/${parent}`);
  await expect(status(page)).toHaveText("live");

  await editEnd(page, "first");
  await page.keyboard.type(" be");
  await reach(false);
  await page.keyboard.type("fore and after");
  await page.keyboard.press("Enter");
  await expect(status(page)).toHaveText(/^offline · \d edits? waiting$/);
  await page.evaluate(() => navigator.clipboard.writeText("- pasted one\n- pasted two"));
  await page.keyboard.press("ControlOrMeta+v");
  await expect(row(page, "pasted two")).toBeVisible();
  // The paste is answered when the server is back; the caret is the person's by then.
  await editEnd(page, "last");
  await page.keyboard.type(" words");
  await reach(true);
  await expect(async () => {
    await page.keyboard.type(".");
    await expect(status(page)).toHaveText("live", { timeout: 200 });
  }).toPass({ timeout: 60_000, intervals: [100] });
  await page.keyboard.type(" END");

  const saved = [
    "first before and after",
    "pasted one",
    "pasted two",
    expect.stringMatching(/^last words\.+ END$/),
  ];
  await expect.poll(() => childTexts(request, parent), { timeout: 15_000 }).toEqual(saved);
  await expect(status(page)).toHaveText("live");
});

test("draws what it holds while its server is away, and opens the rest by itself after", async ({
  page,
  request,
}) => {
  const parent = await add(request, "outage panes", ROOT);
  await add(request, "a row", parent);
  const reach = await reachOf(page);
  await page.goto(`/node/${parent}`);
  await expect(status(page)).toHaveText("live");
  await reach(false);
  await expect(status(page)).toHaveText("offline");

  // The grid that draws two panes is a chunk of its own: until it arrives, the focused pane stays.
  await page
    .locator('#kb-main [data-node-row="true"]', { hasText: "a row" })
    .getByRole("button")
    .first()
    .click({ modifiers: ["Shift"] });
  const trail = page.getByRole("navigation", { name: "Breadcrumb" });
  await expect(trail).toHaveCount(1);
  await expect(trail.getByRole("button", { name: "a row" })).toBeVisible();
  await expect(status(page)).toHaveText("offline");

  // A view with nothing to draw yet says so in its own place.
  await page.getByRole("button", { name: /^Settings/ }).click();
  await expect(page.getByText("This page opens when kb is back.")).toBeVisible();

  await reach(true);
  await expect(page.getByRole("searchbox", { name: "Filter settings" })).toBeVisible({
    timeout: 20_000,
  });
  await expect(row(page, "a row")).toBeVisible();
  await expect(status(page)).toHaveText("live");
});
