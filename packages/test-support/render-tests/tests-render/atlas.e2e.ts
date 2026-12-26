// Deliberately .e2e.ts: Bun's recursive unit-test discovery must not load it.
//
// The atlas, on the running app (DESIGN-UI.md → The atlas): the page opens
// from the sidebar with its live copy of kb, numbers the places the copy
// draws, and answers a press on a number with that place's card in the list.
// It is opened at several window sizes, because the copy is scaled to the
// room it has and the numbers are placed in fractions of its pixels.
import type { Page } from "playwright/test";
import { expect, test } from "./harness-test.ts";

const badges = (page: Page) => page.locator("[data-atlas-badge]");
const card = (page: Page, point: string) => page.locator(`[data-atlas-point="${point}"]`);
const opened = (page: Page, point: string) =>
  expect(card(page, point).locator("[aria-expanded]").first()).toHaveAttribute(
    "aria-expanded",
    "true",
  );

test("the atlas numbers the live copy's places, and a number opens its place", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.getByRole("button", { name: "Atlas", exact: true }).click();
  await expect(page).toHaveURL(/\/atlas$/u);

  // The copy is the whole app again, loaded after the page.
  await expect(badges(page).first()).toBeVisible({ timeout: 30_000 });
  for (const width of [1093, 1187, 1311, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    // Two frames on, the page has fitted the copy again and is still alive.
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    await expect(badges(page).first()).toBeVisible();
  }

  const badge = page.locator('[data-atlas-badge="ui.sidebar"]');
  const said = /^\d+: (?<title>.+)$/u.exec((await badge.getAttribute("aria-label")) ?? "");
  await badge.click();
  await opened(page, "ui.sidebar");
  await expect(card(page, "ui.sidebar")).toContainText(said?.groups?.title ?? "no title");
  await expect(page).toHaveURL(/\/atlas\/at\/ui\.sidebar$/u);
});

test("one plugin's additions are lit on the copy and listed alone, at an address", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/atlas");
  await expect(badges(page).first()).toBeVisible({ timeout: 30_000 });
  const places = page.locator("[data-atlas-point]");
  const all = await places.count();
  await page.getByRole("combobox", { name: "Added by" }).click();
  await page.getByRole("option", { name: /^Atlas\b/u }).click();
  await expect(page).toHaveURL(/\/atlas\/by\/atlas$/u);
  await expect(page.locator('[data-atlas-mine="ui.sidebar"]').first()).toBeVisible();
  await expect(card(page, "ui.sidebar")).toBeVisible();
  expect(await places.count()).toBeLessThan(all);
});

test("a search finds a place on either map, and a link opens it on its own", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/atlas");
  await page.getByRole("searchbox", { name: "Find a place, or something added" }).fill("guard");
  await card(page, "action/guard").locator("[aria-expanded]").first().click();
  await expect(page).toHaveURL(/\/atlas\/at\/action%2Fguard$/u);
  await page.reload();
  await expect(page.getByRole("button", { name: "Behind the page" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await opened(page, "action/guard");
  await expect(page.locator('[data-atlas-socket="action/guard"]')).toBeVisible();
});

test("the copy leaves the keyboard with the page round it, and has it once a person is in it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // The copy comes late, as on a slow machine: once the person is typing.
  const typing = Promise.withResolvers<void>();
  await page.route("/", async (route) => {
    await typing.promise;
    await route.continue();
  });
  await page.goto("/atlas");
  const search = page.getByRole("searchbox", { name: "Find a place, or something added" });
  await search.click();
  await page.keyboard.type("side");
  typing.resolve();
  await expect(badges(page).first()).toBeVisible({ timeout: 30_000 });
  const copy = page.frameLocator('iframe[name="kb-atlas-twin"]');
  const row = copy.locator("[data-node-row='true']").first();
  await expect(row).toBeVisible();
  await expect(search).toBeFocused();
  await page.keyboard.type("bar");
  await expect(search).toHaveValue("sidebar");

  await page.getByRole("button", { name: "Use kb here (changes are saved)" }).click();
  await row.locator("button").first().click();
  await page.keyboard.press("ArrowDown");
  await expect(copy.locator("[data-node-row='true']:focus")).toBeVisible();
});

test("in a narrow window the map behind the page scrolls, its list of places in sight under it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 800 });
  await page.goto("/atlas");
  await page.getByRole("button", { name: "Behind the page" }).click();
  const last = page.getByRole("heading", { name: "Parts a plugin may stand in for" });
  await expect(last).not.toBeInViewport();
  await page.mouse.move(450, 300);
  await page.mouse.wheel(0, 5000);
  await expect(last).toBeInViewport();
  await expect(page.getByRole("heading", { name: "Atlas", exact: true })).toBeInViewport();
  await expect(
    page.getByRole("searchbox", { name: "Find a place, or something added" }),
  ).toBeInViewport();
});

test("the box a wish is typed in wears the one focus ring", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/atlas/at/ui.sidebar");
  await expect(badges(page).first()).toBeVisible({ timeout: 30_000 });
  const wish = card(page, "ui.sidebar").getByLabel("What would you add here?");
  const ring = () =>
    wish.locator("..").evaluate((box) => {
      const { outlineStyle, outlineWidth } = getComputedStyle(box);
      return `${outlineStyle} ${outlineWidth}`;
    });
  await expect.poll(ring).toMatch(/^none/);
  await page.keyboard.press("Shift");
  await wish.focus();
  await expect.poll(ring).toBe("solid 2px");
});
