// Deliberately .e2e.ts: Bun's recursive unit-test discovery must not load it.
//
// The atlas, on the running app (DESIGN-UI.md → The atlas): the page opens
// from the sidebar with its live copy of kb, numbers the places the copy
// draws, and answers a press on a number with that place's card in the list.
// It is opened at several window sizes, because the copy is scaled to the
// room it has and the numbers are placed in fractions of its pixels.
import { expect, test } from "./harness-test.ts";

test("the atlas numbers the live copy's places, and a number opens its place", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.getByRole("button", { name: "Atlas", exact: true }).click();
  await expect(page).toHaveURL(/\/atlas$/u);

  const badges = page.locator("[data-atlas-badge]");
  // The copy is the whole app again, loaded after the page.
  await expect(badges.first()).toBeVisible({ timeout: 30_000 });
  for (const width of [1440, 1311, 1187, 1093]) {
    await page.setViewportSize({ width, height: 900 });
    // Two frames on, the page has fitted the copy again and is still alive.
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    await expect(badges.first()).toBeVisible();
  }

  const badge = page.locator('[data-atlas-badge="ui.sidebar"]');
  const name = await badge.getAttribute("title");
  await badge.click();
  const row = page.locator('[data-atlas-point="ui.sidebar"]');
  await expect(row.locator("[aria-expanded]").first()).toHaveAttribute("aria-expanded", "true");
  await expect(row).toContainText(name ?? "no name");
});
