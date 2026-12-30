import { expect, test, uncaughtOn } from "./harness-test.ts";
import type { APIRequestContext, Page } from "playwright/test";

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

test("a tag changes its own rows and can take back one difference", async ({
  page,
  request,
}, info) => {
  const action = async (id: string, input: Record<string, unknown>) => {
    const receipt = await (await request.post("/api/action", { data: { id, input } })).json();
    expect(receipt.status, receipt.message).toBe("succeeded");
  };
  await action("tag.define", { id: "trip.walk", name: "Walk" });
  await action("tag.define", { id: "trip.stop", name: "Stop" });
  await action("node.add", {
    id: "trip.cliff",
    text: "Coastal path",
    tags: ["trip.walk"],
    position: 0,
  });
  await action("node.add", { id: "trip.bus", text: "Bus", tags: ["trip.stop"], position: 1 });
  const open = async () => {
    await page.goto("/node/trip.walk");
    await page.getByRole("button", { name: "Arrange rows", exact: true }).click();
    return page.getByRole("dialog", { name: "Rows tagged Walk" });
  };
  const dialog = await open();
  const pick = (name: string) => dialog.getByRole("button", { name, exact: true });
  const target = (place: string) => dialog.locator('[data-row-destination="' + place + '"]');
  await expect(dialog.getByText("Coastal path", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Bus", { exact: true })).toHaveCount(0);
  const swatch = dialog.getByRole("button", { name: /^Set color/ }).first();
  await swatch.click();
  await expect(swatch).toHaveAttribute("aria-pressed", "true");
  await pick("Tags").click();
  await pick("Under").click();
  await expect(target("under")).toContainText("Tags");
  await pick("End options").click();
  await pick("Show all").click();
  await expect(pick("Show all")).toHaveAttribute("aria-pressed", "true");
  await page.screenshot({ path: info.outputPath("tag.png") });
  await pick("Done").click();
  await page.goto("/");
  const pills = (id: string) =>
    page.locator('[data-node-row][data-node-id="' + id + '"] [data-tag-chip]').first();
  await expect(pills("trip.cliff")).toBeVisible();
  await expect(pills("trip.bus")).toBeVisible();
  const place = (id: string) =>
    pills(id).evaluate((el) => el.closest("[data-row-place]")?.getAttribute("data-row-place"));
  expect(await place("trip.cliff")).toBe("under");
  expect(await place("trip.bus")).toBe("right");
  await open();
  await pick("Tags").click();
  await pick("Same as every row").click();
  await expect(target("right")).toContainText("Tags");
  await expect(pick("Same as every row")).toHaveCount(0);
  await pick("Undo").click();
  await expect(target("under")).toContainText("Tags");
  await pick("End options").click();
  await expect(pick("Show all")).toHaveAttribute("aria-pressed", "true");
  await pick("Same as every row").click();
  await expect(pick("Two, then …")).toHaveAttribute("aria-pressed", "true");
  await expect(swatch).toHaveAttribute("aria-pressed", "true");
});

const named = (field: string, v: string) => ({ field, value: { t: "ref", v } });

async function fieldRows(request: APIRequestContext) {
  const add = async (id: string, text: string, props: unknown[]) => {
    const data = { id: "node.add", input: { id, text, position: 0, props } };
    const receipt = await (await request.post("/api/action", { data })).json();
    expect(receipt.status, receipt.message).toBe("succeeded");
  };
  for (const id of ["Fare", "Time"])
    await add("travel." + id, id, [
      named("sys.f.type", "sys.field"),
      named("sys.f.fieldType", "sys.ft.text"),
    ]);
  await add("travel.t", "Trip", [
    named("sys.f.type", "sys.tag"),
    named("sys.f.fields", "travel.Fare"),
    named("sys.f.fields", "travel.Time"),
  ]);
  return add;
}

test("a field keeps independent line and row drawings and a tag can move only that field", async ({
  page,
  request,
}, info) => {
  const errors = uncaughtOn(page);
  const add = await fieldRows(request);
  await add("cab", "Taxi", [{ field: "travel.Fare", value: { t: "str", v: "13 euros" } }]);
  await add("train", "Northbound train", [
    named("sys.f.type", "travel.t"),
    { field: "travel.Fare", value: { t: "str", v: "18 euros" } },
    { field: "travel.Time", value: { t: "str", v: "10 am" } },
  ]);
  await page.goto("/node/travel.Fare");
  await page.getByRole("button", { name: "Arrange field", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const pick = (name: string) => dialog.getByRole("button", { name, exact: true });
  const preview = dialog
    .locator('[data-layout-preview] [data-field="travel.Fare"]')
    .filter({ hasText: "18 euros" })
    .first();
  const showChoices = dialog.getByRole("group", { name: "Show field" });
  await showChoices.getByRole("button", { name: "when filled" }).click();
  await expect(showChoices.getByRole("button", { name: "when filled" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(preview).toContainText("18 euros");
  await expect(preview.locator("[data-field-name]")).toHaveText("Fare");
  await pick("Name").click();
  await pick("Left out").click();
  await expect(preview.locator("[data-field-name]")).toHaveCount(0);
  await expect(preview.locator("[data-field-configure]")).toHaveCount(1);
  await pick("On the row").click();
  await expect(preview.locator("[data-field-configure]")).toHaveCount(0);
  await pick("Name").click();
  await pick("End").click();
  await expect(preview.locator("[data-field-name]")).toHaveText("Fare");
  await expect(preview.locator("[data-field-value-column] + [data-field-name]")).toHaveCount(1);
  await pick("Clear").click();
  await pick("End").click();
  await expect(preview.locator("button[aria-label='Remove this value']")).toHaveCount(1);
  await page.screenshot({ path: info.outputPath("field.png") });
  await pick("On its own line").click();
  await expect(preview.locator("[data-field-name]")).toHaveCount(0);
  await pick("On the row").click();
  await expect(pick("On the row")).toHaveAttribute("aria-pressed", "true");
  await pick("Same as every row").click();
  await expect(pick("On its own line")).toHaveAttribute("aria-pressed", "true");
  await expect(pick("Same as every row")).toHaveCount(0);
  await pick("Undo").click();
  await expect(pick("On the row")).toHaveAttribute("aria-pressed", "true");
  await pick("Done").click();
  await page.goto("/");
  const inRow = (id: string) =>
    page.locator('[data-node-row][data-node-id="' + id + '"] [data-field="travel.Fare"]');
  await expect(inRow("train")).toContainText("18 euros");
  await expect(inRow("cab")).toContainText("13 euros");
  await page.goto("/node/travel.t");
  await page.getByRole("button", { name: "Arrange rows", exact: true }).click();
  await pick("Fare").click();
  await expect(dialog.getByRole("button", { name: "when filled", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(pick("After")).toHaveAttribute("aria-pressed", "true");
  await expect(pick("Fare").locator("[data-row-difference]")).toHaveCount(0);
  await pick("Below").click();
  await expect(pick("Fare").locator("[data-row-difference]")).toBeVisible();
  await pick("Done").click();
  await page.goto("/");
  await expect(page.locator('[data-node-row][data-node-id="train"]')).toBeVisible();
  await expect(inRow("train")).toHaveCount(0);
  await expect(inRow("cab")).toContainText("13 euros");
  await page.goto("/node/travel.t");
  await page.getByRole("button", { name: "Arrange rows", exact: true }).click();
  await pick("Fare").click();
  await pick("Same as every row").click();
  await expect(pick("After")).toHaveAttribute("aria-pressed", "true");
  await expect(pick("Fare").locator("[data-row-difference]")).toHaveCount(0);
  await pick("On pointing").click();
  await expect(pick("Fare").locator("[data-row-difference]")).toBeVisible();
  await expect(pick("Time").locator("[data-row-difference]")).toHaveCount(0);
  await pick("Always").click();
  await expect(dialog.locator('[data-layout-preview] [data-field-form="row"]')).toContainText(
    "18 euros",
  );
  await dialog
    .getByRole("group", { name: "Show field" })
    .getByRole("button", { name: "never", exact: true })
    .click();
  await expect(dialog.locator("[data-layout-preview]")).not.toContainText("18 euros");
  await pick("Undo").click();
  await expect(dialog.locator("[data-layout-preview]")).toContainText("18 euros");
  await pick("Done").click();
  await page.goto("/node/train");
  const header = page.locator("[data-zoomed-root-header]").first();
  await expect(header.locator('[data-field-form="row"]')).toContainText("18 euros");
  await expect(header.locator('[data-field-form="line"]')).toContainText("10 am");
  await expect(header.locator('[data-field="travel.Fare"]')).toHaveCount(1);
  const fare = header.locator('[data-field="travel.Fare"]');
  await fare.hover();
  await fare.getByRole("button", { name: "Remove this value" }).click();
  await expect(header).not.toContainText("18 euros");
  await expect(header).toContainText("10 am");
  expect(errors).toEqual([]);
});

test.describe("a field beside the words on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  test("one tap opens the empty value after a tap on the words", async ({ page, request }) => {
    const add = await fieldRows(request);
    await add("tickets", "Collect the ferry tickets", [named("sys.f.type", "travel.t")]);
    await page.goto("/node/travel.Fare");
    await page.getByRole("button", { name: "Arrange field", exact: true }).tap();
    const mode = page.getByRole("button", { name: "On the row", exact: true });
    await mode.tap();
    await expect(mode).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: "Done", exact: true }).tap();
    await page.goto("/");
    const row = page.locator('[data-node-row][data-node-id="tickets"]');
    const field = row.locator('[data-field="travel.Fare"]');
    await row.getByText("Collect the ferry tickets", { exact: true }).tap();
    await field.locator("[data-empty-placeholder]").tap();
    await expect(field.locator("[contenteditable=true]")).toBeVisible();
  });
});
test("empty fields appear on pointing and a wrapped value starts under the first word", async ({
  page,
  request,
}) => {
  const add = await fieldRows(request);
  await add("tickets", "Collect the ferry tickets", [named("sys.f.type", "travel.t")]);
  await add("hike", "Follow the headland trail", [
    { field: "travel.Fare", value: { t: "str", v: "Binoculars for the headland" } },
  ]);

  await page.goto("/node/travel.Fare");
  await page.getByRole("button", { name: "Arrange field", exact: true }).click();
  const pick = (name: string) =>
    page.getByRole("dialog").getByRole("button", { name, exact: true });
  await pick("On the row").click();
  await expect(pick("On the row")).toHaveAttribute("aria-pressed", "true");
  await pick("Done").click();
  await page.goto("/");
  const tickets = page.locator('[data-node-row][data-node-id="tickets"]');
  const blank = tickets.locator('[data-field="travel.Fare"]');
  await expect(tickets).toBeVisible();
  await page.mouse.move(0, 0);
  await expect(blank).toBeAttached();
  await expect(blank).toBeHidden();
  await tickets.hover();
  await expect(blank).toBeVisible();
  await blank.locator("[data-empty-placeholder]").click();
  await expect(blank.locator("[contenteditable=true]")).toBeVisible();

  await page.keyboard.press("Escape");
  await page.mouse.move(0, 0);
  await page.setViewportSize({ width: 390, height: 840 });
  const hike = page.locator('[data-node-row][data-node-id="hike"]');
  const firstLetter = (label: string) =>
    hike.getByText(label, { exact: true }).evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return range.getBoundingClientRect();
    });
  const words = await firstLetter("Follow the headland trail");
  const value = await firstLetter("Binoculars for the headland");
  expect(value.top).toBeGreaterThan(words.top + 10);
  expect(Math.abs(value.left - words.left)).toBeLessThan(1);
});
