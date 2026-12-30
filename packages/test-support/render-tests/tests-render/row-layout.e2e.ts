import { expect, test, uncaughtOn } from "./harness-test.ts";
import type { Page } from "playwright/test";

async function arrange(page: Page) {
  await page.goto("/settings/extensions");
  const card = page.getByTestId("extension-outline");
  const expand = card
    .locator("h3 button[aria-expanded=false], h4 button[aria-expanded=false]")
    .first();
  await expect(card).toBeVisible();
  if (await expand.count()) await expand.click();
  await card.getByRole("button", { name: "Arrange rows" }).click({ timeout: 5000 });
  const dialog = page.getByRole("dialog", { name: "Row layout" });
  await expect(dialog).toBeVisible();
  return dialog;
}

test("place and undo on the Outline card", async ({ page, request }, info) => {
  const errors = uncaughtOn(page);
  const action = async (id: string, input: Record<string, unknown>) => {
    const receipt = await (await request.post("/api/action", { data: { id, input } })).json();
    expect(receipt.status, receipt.message).toBe("succeeded");
  };
  await action("tag.define", { id: "layout.tag", name: "Travel" });
  await action("node.add", {
    id: "layout.trip",
    text: "A weekend by the lake",
    tags: ["layout.tag"],
    position: 0,
  });
  const dialog = await arrange(page);
  await page.screenshot({ path: info.outputPath("editor.png") });
  const tags = dialog.getByRole("button", { name: "Tags", exact: true });
  const target = (place: string) => dialog.locator('[data-row-destination="' + place + '"]');
  await expect(target("right")).toContainText("Tags");
  const lock = dialog.getByRole("button", { name: "Padlock" });
  await lock.dragTo(target("out"));
  await expect(dialog.getByRole("status")).toContainText("Padlock fits in");
  await expect(target("end")).toContainText("Padlock");
  await tags.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowRight");
  await expect(target("under")).toContainText("Tags");
  await expect(tags).toBeFocused();
  await dialog.getByRole("button", { name: "Undo" }).click();
  await expect(target("right")).toContainText("Tags");
  await tags.dragTo(target("under"));
  await expect(target("under")).toContainText("Tags");
  await dialog.getByRole("button", { name: "Phone", exact: true }).click();
  await expect(dialog.locator('[data-layout-preview="phone"]')).toBeVisible();
  await dialog.getByRole("button", { name: "Done" }).click();
  await page.goto("/");
  const row = page.locator('[data-node-row][data-node-id="layout.trip"]').first();
  await expect(row.locator("[data-tag-chip]")).toBeVisible();
  await expect(row.locator("[data-node-trailing] [data-tag-chip]")).toHaveCount(0);
  await expect(
    row.locator(
      '[data-row-place="under"][data-kb-contribution="outline.row-part=outline.tags"] [data-tag-chip]',
    ),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

test.describe("the Outline card on a phone", () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, colorScheme: "dark" });
  test("tap to place a part and set what a crowded place shows", async ({ page }, info) => {
    const dialog = await arrange(page);
    const choose = (name: string) => dialog.getByRole("button", { name, exact: true });
    await choose("Padlock").tap();
    await expect(choose("Left out")).toHaveCount(0);
    await choose("Before").tap();
    await expect(dialog.locator('[data-row-destination="before"]')).toContainText("Padlock");
    await choose("Before options").tap();
    await choose("Two, then …").tap();
    await expect(choose("Two, then …")).toHaveAttribute("aria-pressed", "true");
    await expect(choose("Before options")).toContainText("2…");
    await page.screenshot({ path: info.outputPath("phone.png") });
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    await choose("Undo").tap();
    await expect(choose("Show all")).toHaveAttribute("aria-pressed", "true");
  });
});

test("a lock keeps the tag edge and one-line parts share the same baseline and height", async ({
  page,
  request,
  harness,
}, info) => {
  const action = async (id: string, input: Record<string, unknown>) => {
    const response = await request.post("/api/action", {
      data: { id, input },
      headers: { Origin: harness.url },
    });
    const result = await response.json();
    expect(result.status, result.message).toBe("succeeded");
  };
  await action("tag.define", { id: "trip.tag", name: "Travel" });
  await action("node.add", { id: "trip", text: "A trip", position: 0 });
  await action("node.add", {
    id: "locked",
    text: "Cabin reservation",
    tags: ["trip.tag"],
    parent: "trip",
  });
  await action("node.add", {
    id: "bag",
    text: "Pack the day bag",
    tags: ["trip.tag"],
    parent: "trip",
  });
  await action("node.add", { id: "map", text: "Map", parent: "bag" });
  await action("node.lock", { id: "locked", parts: ["node"] });
  await page.goto("/node/trip");
  const row = (id: string) => page.locator('[data-node-row][data-node-id="' + id + '"]').first();
  const pill = (id: string) => row(id).locator("[data-tag-chip]").first();
  const edge = (id: string) => pill(id).evaluate((el) => el.getBoundingClientRect().right);
  const height = (id: string) => row(id).evaluate((el) => el.getBoundingClientRect().height);
  const initial = await height("locked");
  const right = await edge("bag");
  expect(await edge("locked")).toBeCloseTo(right);
  await row("locked").hover();
  await expect(row("locked").locator("[data-read-only]")).toBeVisible();
  expect(await edge("locked")).toBeCloseTo(right);

  const dialog = await arrange(page);
  await expect(
    page.getByTestId("extension-outline").getByText("show child counts", { exact: true }),
  ).toHaveCount(0);
  const pick = (name: string) => dialog.getByRole("button", { name, exact: true });
  await expect(pick("Restore")).toHaveCount(0);
  await expect(pick("Delete for good")).toHaveCount(0);
  const top = () =>
    dialog.getByText("Plan a trip").evaluate((el) => el.getBoundingClientRect().top);
  const before = await top();
  await pick("Padlock").dragTo(dialog.locator('[data-row-destination="out"]'));
  await expect(dialog.getByRole("status")).toContainText("Padlock fits in");
  expect(await top()).toBeCloseTo(before);
  await pick("Tags").click();
  expect(await top()).toBeCloseTo(before);
  await pick("After").click();
  await expect(dialog.locator('[data-row-destination="after"]')).toContainText("Tags");
  await pick("Number of rows inside").click();
  await pick("Right").click();
  await expect(dialog.locator('[data-row-destination="right"]')).toContainText(
    "Number of rows inside",
  );
  await page.screenshot({ path: info.outputPath("after-settings.png") });
  await pick("Done").click();
  await page.goto("/node/trip");
  const fold = row("bag").getByRole("button", { name: "Collapse", exact: true });
  await expect(row("bag")).toBeVisible();
  if (await fold.count()) await fold.click();
  await expect(row("bag").locator("[data-bullet-count]")).toBeVisible();
  await row("locked").hover();
  await page.screenshot({ path: info.outputPath("after.png") });
  for (const [id, selector] of [
    ["locked", "[data-read-only]"],
    ["bag", "[data-bullet-count]"],
  ] as const) {
    const offset = await row(id).evaluate((el, what) => {
      const part = el.querySelector(what)?.getBoundingClientRect();
      const words = el.querySelector(".kb-text-row")?.getBoundingClientRect();
      return !part || !words
        ? 100
        : Math.abs((part.top + part.bottom - words.top - words.bottom) / 2);
    }, selector);
    expect.soft(offset, id + " centre").toBeLessThanOrEqual(1);
    expect.soft(await height(id), id + " height").toBe(initial);
  }
  const editor = await arrange(page);
  await pick("Padlock").click();
  await pick("Before").click();
  await expect(editor.locator('[data-row-destination="before"]')).toContainText("Padlock");
  await pick("Done").click();
  await page.goto("/node/trip");
  await row("locked").hover();
  await expect(row("locked").locator("[data-read-only]")).toBeVisible();
  await expect(row("locked").locator("[data-node-trailing] [data-read-only]")).toHaveCount(0);
  await expect(row("locked").locator('[data-row-place="before"] [data-read-only]')).toBeVisible();
});

test("the Atlas lists the places held by a part", async ({ page }) => {
  await page.goto("/atlas/at/outline.row-part");
  const card = page.locator('[data-atlas-point="outline.row-part"]');
  await expect(card).toContainText("Left gutter");
  await expect(card).toContainText("Padlock · End, Left gutter, Before, After, Right gutter");
});
