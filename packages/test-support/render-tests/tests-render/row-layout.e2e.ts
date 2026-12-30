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
  await expect(dialog.getByRole("status")).toContainText("Tags moved to Under");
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
  await expect(page.locator("[data-zoomed-root-header] [data-bullet-count]")).toHaveText("2");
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

async function perform(
  request: APIRequestContext,
  id: string,
  input: Record<string, unknown>,
  origin?: string,
) {
  const receipt = await (
    await request.post("/api/action", {
      data: { id, input },
      ...(origin !== undefined ? { headers: { Origin: origin } } : {}),
    })
  ).json();
  expect(receipt.status, receipt.message).toBe("succeeded");
}

const optionOf = (field: string, v: string) => ({ field, value: { t: "ref", v } });

test.describe("a phone gutter", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  test("fits the lock, count and checkbox or their menu", async ({ page, request, harness }) => {
    const add = (id: string, props: unknown[]) =>
      perform(request, "node.add", { id, text: id, position: 0, props });
    await add("g.done", [
      optionOf("sys.f.type", "sys.field"),
      optionOf("sys.f.fieldType", "sys.ft.checkbox"),
    ]);
    await add("g.task", [
      optionOf("sys.f.type", "sys.tag"),
      optionOf("sys.f.fields", "g.done"),
      optionOf("sys.f.tag.check", "g.done"),
    ]);
    await add("g.parent", [optionOf("sys.f.type", "g.task")]);
    await perform(request, "node.add", { text: "Child", parent: "g.parent" });
    await perform(request, "node.lock", { id: "g.parent", parts: ["node"] }, harness.url);
    const dialog = await arrange(page);
    const pick = (name: string) => dialog.getByRole("button", { name, exact: true });
    for (const name of ["Number of rows inside", "Checkbox", "Padlock"]) {
      await pick(name).click();
      await pick("Left gutter").click();
      await expect(dialog.locator('[data-row-destination="gutter"]')).toContainText(name);
    }
    for (const limit of ["Two, then …", "Show all"]) {
      await pick("Left gutter options").click();
      await pick(limit).click();
      await expect(pick(limit)).toHaveAttribute("aria-pressed", "true");
      await pick("Done").click();
      await page.goto("/");
      const row = page.locator('[data-node-row][data-node-id="g.parent"]').first();
      await expect(row).toBeVisible();
      const fold = row.getByRole("button", { name: "Collapse", exact: true });
      if (await fold.count()) await fold.click();
      await row.locator(".kb-text-row").tap();
      const last = limit === "Show all" ? "[data-row-check]" : 'button[aria-label="1 more"]';
      for (const sel of ["[data-read-only]", "[data-bullet-count]", last]) {
        const item = row.locator(sel);
        await expect(item).toBeInViewport({ ratio: 1 });
        expect((await item.boundingBox())?.x).toBeGreaterThanOrEqual(0);
      }
      if (limit !== "Show all") await arrange(page);
    }
  });
});

for (const touch of [false, true])
  test.describe("pointing with " + (touch ? "touch" : "a mouse"), () => {
    test.use({ hasTouch: touch });
    test("Below belongs to the row that shows it", async ({ page, request }) => {
      await perform(request, "node.add", {
        id: "pointer.f",
        text: "Fare",
        props: [optionOf("sys.f.type", "sys.field"), optionOf("sys.f.fieldType", "sys.ft.text")],
      });
      await perform(request, "node.add", {
        id: "pointer.row",
        text: "Train",
        position: 0,
        props: [{ field: "pointer.f", value: { t: "str", v: "18 euros" } }],
      });
      const dialog = await arrange(page);
      const pick = (name: string) => dialog.getByRole("button", { name, exact: true });
      await pick("Fields").click();
      await pick("On pointing").click();
      await expect(pick("On pointing")).toHaveAttribute("aria-pressed", "true");
      await pick("Done").click();
      await page.goto("/");
      const block = page.locator('[data-node-block][data-node-id="pointer.row"]').first();
      const row = block.locator("[data-node-row]").first();
      const expand = row.getByRole("button", { name: /^Expand/ });
      await expect(row).toBeVisible();
      if (await expand.count()) await expand.click();
      const fare = block.locator('[data-field="pointer.f"]');
      if (touch) await row.locator(".kb-text-row").tap();
      else await row.hover();
      await expect(fare).toContainText("18 euros");
      const reveal = block.locator('[data-row-place="below"][data-reveal]').first();
      await expect(reveal).toHaveCSS("opacity", "1");
      if (!touch) {
        await page.mouse.move(0, 0);
        await expect(reveal).toHaveCSS("opacity", "0");
        await page.reload();
        await row.focus();
        await expect(reveal).toHaveCSS("opacity", "1");
      }
    });
  });

test("Add description opens its editor even when left out", async ({ page, request }) => {
  await perform(request, "tag.define", { id: "tag.trip", name: "Day" });
  await perform(request, "node.add", {
    id: "describe.me",
    text: "Day trip",
    tags: ["tag.trip"],
    position: 0,
  });
  const dialog = await arrange(page);
  const pick = (name: string) => dialog.getByRole("button", { name, exact: true });
  for (const name of ["Tags", "Last edited"]) {
    await pick(name).click();
    await pick("Under").click();
    await expect(dialog.locator('[data-row-destination="under"]')).toContainText(name);
  }
  await pick("Under options").click();
  await pick("Two, then …").click();
  await expect(pick("Two, then …")).toHaveAttribute("aria-pressed", "true");
  await pick("Done").click();
  await page.goto("/");
  const row = page.locator('[data-node-row][data-node-id="describe.me"]').first();
  await row.hover();
  await expect(row.locator("time")).toBeVisible();
  await expect(row.getByRole("button", { name: /more$/ })).toHaveCount(0);
  await arrange(page);
  await pick("Description").click();
  await pick("Left out").click();
  await expect(dialog.locator('[data-row-destination="out"]')).toContainText("Description");
  await pick("Done").click();
  await page.goto("/");
  await row.locator(".bullet-container").click({ button: "right" });
  await page.getByText("Add description", { exact: true }).first().click();
  const editor = row.locator("[data-description] [data-editable-text]");
  await expect(editor).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(editor).toHaveCount(0);
});

test("the Atlas lists the places held by a part", async ({ page }) => {
  await page.goto("/atlas/at/outline.row-part");
  const card = page.locator('[data-atlas-point="outline.row-part"]');
  await expect(card).toContainText("Left gutter");
  await expect(card).toContainText("Padlock · End, Left gutter, Before, After, Right gutter");
});
