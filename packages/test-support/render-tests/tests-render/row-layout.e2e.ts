import { placeOf, putIn } from "./arrange-page.ts";
import { expect, test, uncaughtOn } from "./harness-test.ts";
import type { APIRequestContext, Locator, Page } from "playwright/test";

async function arrange(page: Page) {
  await page.goto("/settings/extensions");
  return openFromCard(page);
}

async function openFromCard(page: Page) {
  const card = page.getByTestId("extension-outline");
  const expand = card
    .locator("h3 button[aria-expanded=false], h4 button[aria-expanded=false]")
    .first();
  await expect(card).toBeVisible();
  if (await expand.count()) await expand.click();
  await expect(card.getByText("show child counts", { exact: true })).toHaveCount(0);
  await card.getByRole("button", { name: "Arrange rows" }).click({ timeout: 5000 });
  const mode = page.getByRole("region", { name: "Row layout" });
  await expect(mode).toBeVisible();
  await mode.getByRole("button", { name: "With slots" }).click();
  return mode;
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
  const mode = await arrange(page);
  await page.screenshot({ path: info.outputPath("editor.png") });
  const tags = mode.getByRole("button", { name: "Tags", exact: true });
  const target = (place: string) => mode.locator('[data-row-destination="' + place + '"]');
  await expect(target("right")).toContainText("Tags");
  const lock = mode.getByRole("button", { name: "Padlock" });
  await lock.dragTo(target("out"));
  await expect(mode.getByRole("status")).toContainText("Padlock fits in");
  await expect(target("end")).toContainText("Padlock");
  await tags.focus();
  await page.keyboard.press("Enter");
  await expect(tags).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(mode.locator("[data-layout-options] :focus")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(tags).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowRight");
  await expect(target("under")).toContainText("Tags");
  await expect(tags).toBeFocused();
  await expect(mode.getByRole("status")).toContainText("Tags moved to Under");
  await mode.getByRole("button", { name: "Undo" }).click();
  await expect(target("right")).toContainText("Tags");
  await tags.dragTo(target("under"));
  await expect(target("under")).toContainText("Tags");
  await mode.getByRole("button", { name: "Phone", exact: true }).click();
  await expect(mode).toHaveAttribute("data-width", "phone");
  expect((await page.locator("[data-outline-page]").boundingBox())?.width).toBeLessThanOrEqual(390);
  await mode.getByRole("button", { name: "Done", exact: true }).click();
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
    const mode = await arrange(page);
    const choose = (name: string) => mode.getByRole("button", { name, exact: true });
    await choose("Padlock").tap();
    await expect(choose("Take off the row")).toHaveCount(0);
    await putIn(mode, "Before");
    await expect(mode.locator('[data-row-destination="before"]')).toContainText("Padlock");
    await choose("Before options").tap();
    await choose("Two, then …").tap();
    await expect(choose("Two, then …")).toHaveAttribute("aria-pressed", "true");
    await expect(choose("Before options")).toContainText("2 …");
    await page.screenshot({ path: info.outputPath("phone.png") });
    expect(await mode.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    await choose("Undo").tap();
    await choose("Before options").tap();
    await expect(choose("Show all")).toHaveAttribute("aria-pressed", "true");
  });
});

async function checkTitleCount(page: Page, expected: string) {
  const head = page.locator("[data-zoomed-root-header]").first();
  await expect(head.locator("[data-bullet-count]")).toHaveText(expected);
  const offset = await head.evaluate((el) => {
    const title = el.querySelector("[data-zoom-title], [data-zoom-title-readonly]");
    const count = el.querySelector("[data-bullet-count]")?.getBoundingClientRect();
    if (!title || !count) throw new Error("Missing title or count");
    const text = document.createRange();
    text.selectNodeContents(title);
    const line = text.getClientRects()[0];
    if (!line) throw new Error("Missing first line");
    return Math.abs(count.top + count.height / 2 - line.top - line.height / 2);
  });
  expect(offset).toBeLessThanOrEqual(3);
}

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

  const mode = await arrange(page);
  const pick = (name: string) => mode.getByRole("button", { name, exact: true });
  await expect(pick("Restore")).toHaveCount(0);
  await expect(pick("Delete for good")).toHaveCount(0);
  const top = () =>
    mode.getByText("The words", { exact: true }).evaluate((el) => el.getBoundingClientRect().top);
  const before = await top();
  await pick("Padlock").dragTo(mode.locator('[data-row-destination="out"]'));
  await expect(mode.getByRole("status")).toContainText("Padlock fits in");
  expect(await top()).toBeCloseTo(before);
  await pick("Tags").click();
  expect(await top()).toBeCloseTo(before);
  await putIn(mode, "After");
  await expect(mode.locator('[data-row-destination="after"]')).toContainText("Tags");
  await pick("Number of rows inside").click();
  await putIn(mode, "Right");
  await expect(mode.locator('[data-row-destination="right"]')).toContainText(
    "Number of rows inside",
  );
  await page.screenshot({ path: info.outputPath("after-settings.png") });
  await pick("Done").click();
  await page.goto("/node/trip");
  await checkTitleCount(page, "2");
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
  await putIn(mode, "Before");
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

async function addCheckbox(request: APIRequestContext) {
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
}

test("the palette and the page can only change the open layout @webkit", async ({
  page,
  request,
}) => {
  await addCheckbox(request);
  await page.goto("/");
  const check = page
    .locator('[data-node-row][data-node-id="g.parent"]')
    .getByRole("checkbox")
    .first();
  await check.click();
  await expect(check).toBeChecked();
  const mode = await openBySearch("Arrange rows");
  async function search(words: string) {
    await page.getByRole("button", { name: "Open search palette" }).click();
    await page.getByRole("combobox", { name: "Search and open" }).fill(words);
    return page.getByRole("option", { name: new RegExp("^" + words + "\\b") });
  }
  async function openBySearch(words: string) {
    await (await search(words)).click({ timeout: 4000 });
    return page.locator("[data-arrange]");
  }
  const pick = (name: string) => mode.getByRole("button", { name, exact: true });
  await expect(pick("Undo")).toBeDisabled();
  await search("Undo");
  await expect(page.locator('[data-picker-id="sys.cmd.undo"]')).toHaveCount(0);
  await page.keyboard.press("Escape");
  await search("Add node");
  await expect(page.locator('[data-picker-id="sys.cmd.add-node"]')).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-create-child-zone]")).toHaveCount(0);
  await pick("With slots").click();
  await pick("Tags").click();
  await putIn(mode, "Under");
  await expect(pick("Undo")).toBeEnabled();
  await openBySearch("Undo");
  await expect(pick("Undo")).toBeDisabled();
  await openBySearch("Redo");
  await expect(pick("Undo")).toBeEnabled();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(pick("Undo")).toBeDisabled();
  await page.keyboard.press("ControlOrMeta+z");
  await pick("Done").click();
  await expect(check).toBeChecked();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(check).not.toBeChecked();
});

for (const way of ["palette", "toolbar"]) {
  test("the tag is the target from the " + way + " @webkit", async ({ page, request }) => {
    await perform(request, "tag.define", { id: "layout.tag", name: "Walk" });
    await page.goto("/node/layout.tag");
    await expect(page.getByRole("button", { name: "Arrange rows", exact: true })).toBeVisible();
    if (way === "palette") {
      await page.keyboard.press("ControlOrMeta+k");
      await page.getByRole("combobox", { name: "Search and open" }).fill("arrange rows");
      await page.getByRole("option", { name: /Arrange rows/ }).click();
    } else {
      await page.getByRole("button", { name: "Show view toolbar" }).first().press("Enter");
      await page
        .getByRole("toolbar", { name: "View options" })
        .getByRole("button", { name: "Arrange rows" })
        .click();
    }
    const mode = page.locator("[data-arrange]");
    await expect(mode).toHaveAccessibleName("Rows tagged Walk");
    await mode.getByRole("button", { name: "With slots" }).click();
    await mode.getByRole("button", { name: "Tags", exact: true }).click();
    await putIn(mode, "Under");
    await expect(mode.locator('[data-row-destination="under"]')).toContainText("Tags");
    await page.reload();
    await page.getByRole("button", { name: "Arrange rows", exact: true }).first().click();
    await mode.getByRole("button", { name: "With slots" }).click();
    await expect(mode.locator('[data-row-destination="under"]')).toContainText("Tags");
  });
}

test("the slots on a line stay in order beside the words", async ({ page }) => {
  await page.setViewportSize({ width: 1360, height: 900 });
  const mode = await arrange(page);
  const slots = mode.locator(
    '[data-row-destination="gutter"],[data-row-destination="before"],[data-row-destination="after"],[data-row-destination="right"],[data-row-destination="end"],[data-row-destination="rightGutter"]',
  );
  await expect(slots).toHaveCount(6);
  for (const width of [1360, 390]) {
    await page.setViewportSize({ width, height: 900 });
    if (width === 1360)
      expect(
        await slots.first().evaluate((el) => {
          const line = el.parentElement;
          return line && line.scrollWidth - line.clientWidth;
        }),
      ).toBe(0);
    const boxes = await slots.evaluateAll((items) => items.map((el) => el.getBoundingClientRect()));
    // A phone has room for the line in two.
    expect(new Set(boxes.map((b) => b.y)).size).toBe(width === 1360 ? 1 : 2);
    expect(
      boxes.every((b, i) => {
        const before = boxes[i - 1];
        return !before || b.left >= before.right || b.top >= before.bottom;
      }),
    ).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
  }
});

test("layout Undo leaves earlier changes alone, including after reopening @webkit", async ({
  page,
  request,
}) => {
  await addCheckbox(request);
  await page.goto("/");
  const check = page
    .locator('[data-node-row][data-node-id="g.parent"]')
    .getByRole("checkbox")
    .first();
  await check.click();
  await expect(check).toBeChecked();
  // Keep the page history alive on the way to Settings.
  await page.getByRole("button", { name: /^Settings/ }).click();
  await page.locator('[data-settings-part-link="extensions"]').click();
  const mode = await openFromCard(page);
  const undo = mode.getByRole("button", { name: "Undo" });
  const done = mode.getByRole("button", { name: "Done", exact: true });
  const tags = mode.getByRole("button", { name: "Tags", exact: true });
  const under = mode.locator('[data-row-destination="under"]');
  await expect(undo).toBeDisabled();
  await tags.click();
  await expect(undo).toBeDisabled();
  await tags.dragTo(under);
  await expect(under).toContainText("Tags");
  await expect(undo).toBeEnabled();
  await undo.click();
  await expect(under).not.toContainText("Tags");
  await expect(undo).toBeDisabled();
  await page.keyboard.press("ControlOrMeta+z");
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(under).toContainText("Tags");
  await expect(undo).toBeEnabled();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(under).not.toContainText("Tags");
  await expect(undo).toBeDisabled();
  await tags.dragTo(under);
  await expect(under).toContainText("Tags");
  await done.click();
  await page.getByRole("button", { name: /^Settings/ }).click();
  await page.locator('[data-settings-part-link="extensions"]').click();
  await openFromCard(page);
  await expect(undo).toBeDisabled();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(under).toContainText("Tags");
  await done.click();
  await page.goto("/");
  await expect(check).toBeChecked();
});

test.describe("a phone gutter", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  test.beforeEach(async ({ request }) => addCheckbox(request));
  for (const place of ["gutter", "rightGutter"]) {
    test(`a tap toggles a quiet checkbox in ${place} @webkit`, async ({ page, request }) => {
      await perform(request, "node.add", {
        id: "g.rule",
        text: "Checkbox",
        props: [
          { field: "sys.f.outline.part", value: { t: "str", v: "outline.check" } },
          optionOf("sys.f.outline.place", "sys.f.outline.place." + place),
          optionOf("sys.f.outline.when", "sys.f.outline.when.point"),
        ],
      });
      await perform(request, "node.update", {
        id: "g.task",
        setProps: [optionOf("sys.f.outline.layout", "g.rule")],
      });
      await page.goto("/");
      const row = page.locator('[data-node-block][data-node-id="g.parent"] > [data-row-line]');
      await row.getByText("g.parent", { exact: true }).tap();
      const quiet = row.locator(`[data-reveal="node"][data-row-place="${place}"]`);
      await quiet.getByRole("checkbox").tap();
      await expect(quiet.getByRole("checkbox")).toBeChecked();
      await expect(quiet).toHaveCSS("opacity", "1");
    });
  }
  test("fits the lock, count and checkbox or their menu", async ({ page, request, harness }) => {
    await perform(request, "node.add", { text: "Child", parent: "g.parent" });
    await perform(request, "node.update", {
      id: "g.parent",
      text: "The ferry to the bay and the footpath along the shore",
    });
    await perform(request, "node.lock", { id: "g.parent", parts: ["node"] }, harness.url);
    const mode = await arrange(page);
    const pick = (name: string) => mode.getByRole("button", { name, exact: true });
    await pick("Not on the row").click();
    for (const name of ["Number of rows inside", "Checkbox", "Padlock"]) {
      await pick(name).click();
      await putIn(mode, "Left gutter");
      await expect(mode.locator('[data-row-destination="gutter"]')).toContainText(name);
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
      if (limit !== "Show all") {
        const first = row.locator("[data-read-only], [data-bullet-count]").first();
        await expect(first).toHaveAttribute("data-read-only");
      }
      for (const sel of ["[data-read-only]", "[data-bullet-count]", last]) {
        const item = row.locator(sel);
        await expect(item).toBeInViewport({ ratio: 1 });
        expect((await item.boundingBox())?.x).toBeGreaterThanOrEqual(0);
      }
      if (limit !== "Show all") await arrange(page);
    }
    await page.goto("/node/g.parent");
    await checkTitleCount(page, "1");
  });
});

for (const touch of [false, true])
  test.describe("pointing with " + (touch ? "touch" : "a mouse"), () => {
    test.use({ hasTouch: touch });
    test("Below keeps the field visible with its pointing preference saved", async ({
      page,
      request,
    }) => {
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
      const mode = await arrange(page);
      const pick = (name: string) => mode.getByRole("button", { name, exact: true });
      await pick("Fields").click();
      await expect(pick("On pointing")).toHaveCount(0);
      await putIn(mode, "After");
      await pick("Fields").click();
      await pick("On pointing").click();
      await expect(pick("On pointing")).toHaveAttribute("aria-pressed", "true");
      await putIn(mode, "Below");
      await pick("Fields").click();
      await expect(pick("On pointing")).toHaveCount(0);
      await pick("Done").click();
      await page.goto("/");
      const block = page.locator('[data-node-block][data-node-id="pointer.row"]').first();
      const row = block.locator("[data-node-row]").first();
      const expand = row.getByRole("button", { name: /^Expand/ });
      await expect(row).toBeVisible();
      if (await expand.count()) await expand.click();
      const fare = block.locator('[data-field="pointer.f"]');
      await expect(fare).toContainText("18 euros");
      await expect(fare).toBeVisible();
      if (touch) await row.locator(".kb-text-row").tap();
      else await row.hover();
      await expect(fare).toBeVisible();
      await page.mouse.move(0, 0);
      await expect(fare).toBeVisible();
      await arrange(page);
      await pick("Fields").click();
      await putIn(mode, "After");
      await pick("Fields").click();
      await expect(pick("On pointing")).toHaveAttribute("aria-pressed", "true");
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
  const original = await layoutChildren(request);
  const mode = await arrange(page);
  const pick = (name: string) => mode.getByRole("button", { name, exact: true });
  for (const name of ["Tags", "Last edited"]) {
    await pick(name).click();
    await putIn(mode, "Under");
    await expect(mode.locator('[data-row-destination="under"]')).toContainText(name);
    await pick(name).click();
    await expect(pick("On pointing")).toHaveCount(0);
    if (name === "Tags") await page.keyboard.press("Escape");
  }
  await putIn(mode, "Right");
  await pick("Last edited").click();
  await expect(pick("On pointing")).toHaveAttribute("aria-pressed", "true");
  await putIn(mode, "Under");
  await pick("Under options").click();
  await pick("Two, then …").click();
  await expect(pick("Two, then …")).toHaveAttribute("aria-pressed", "true");
  await pick("Done").click();
  // The preview is optimistic. Wait for both placements and the limit before leaving the page.
  await expect.poll(() => layoutChildren(request)).toHaveLength(original.length + 3);
  await page.goto("/");
  const row = page.locator('[data-node-row][data-node-id="describe.me"]').first();
  await expect(row.locator("time")).toBeVisible();
  await row.hover();
  await expect(row.locator("time")).toBeVisible();
  await expect(row.getByRole("button", { name: /more$/ })).toHaveCount(0);
  await arrange(page);
  await pick("Description").click();
  await pick("Take off the row").click();
  await expect(mode.locator('[data-row-destination="out"]')).toContainText("Description");
  await pick("Done").click();
  await expect.poll(() => layoutChildren(request)).toHaveLength(original.length + 4);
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

async function layoutChildren(request: APIRequestContext) {
  const data = { id: "node.get", input: { id: "sys.extension.outline", depth: 1 } };
  const receipt = await (await request.post("/api/action", { data })).json();
  expect(receipt.status, receipt.message).toBe("succeeded");
  const children: { id: string; text: string }[] = receipt.output.node.children ?? [];
  return children.map((child) => child.id);
}

test("a commit refuses malformed slot ranks", async ({ request }) => {
  const props = [{ field: "sys.f.outline.rank", value: { t: "str", v: "i0" } }];
  const data = { id: "node.add", input: { text: "Position", props } };
  const receipt = await (await request.post("/api/action", { data })).json();
  expect(receipt.status).toBe("failed");
  expect(receipt.message).toContain("rank");
});

test("dropping between tied parts and repairing their ranks is one undo step", async ({
  page,
  request,
}) => {
  for (const id of ["outline.query", "outline.view"]) {
    await perform(request, "node.add", {
      id,
      text: id,
      props: [
        { field: "sys.f.outline.part", value: { t: "str", v: id } },
        optionOf("sys.f.outline.place", "sys.f.outline.place.end"),
        { field: "sys.f.outline.rank", value: { t: "str", v: "i" } },
      ],
    });
    await perform(request, "node.update", {
      id: "sys.extension.outline",
      setProps: [optionOf("sys.f.outline.layout", id)],
    });
  }
  const mode = await arrange(page);
  const slot = mode.locator('[data-row-destination="end"] [data-row-part]');
  const original = ["Padlock", "Edit query", "View options"];
  await expect(slot).toHaveText(original);
  await mode
    .getByRole("button", { name: "Checkbox", exact: true })
    .dragTo(slot.last(), { targetPosition: { x: 2, y: 1 } });
  await expect(slot).toHaveText(["Padlock", "Edit query", "Checkbox", "View options"]);
  const undo = mode.getByRole("button", { name: "Undo" });
  await undo.click();
  await expect(slot).toHaveText(original);
  await expect(undo).toBeDisabled();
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
    await page.getByRole("button", { name: "With slots" }).click();
    return page.getByRole("region", { name: "Rows tagged Walk" });
  };
  const original = await layoutChildren(request);
  const mode = await open();
  const pick = (name: string) => mode.getByRole("button", { name, exact: true });
  const target = (place: string) => mode.locator('[data-row-destination="' + place + '"]');
  await expect(
    page.locator("[data-instances-of]").getByText("Coastal path", { exact: true }),
  ).toBeVisible();
  await expect(page.locator("[data-instances-of]").getByText("Bus", { exact: true })).toHaveCount(
    0,
  );
  const swatch = mode.getByRole("button", { name: /^Set color/ }).first();
  await swatch.click();
  await expect(swatch).toHaveAttribute("aria-pressed", "true");
  await pick("Tags").click();
  await putIn(mode, "Under");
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
  await pick("Same as everywhere").click();
  await expect(target("right")).toContainText("Tags");
  await expect(pick("Same as everywhere")).toHaveCount(0);
  await expect.poll(() => layoutChildren(request)).toHaveLength(original.length + 2);
  await pick("Undo").click();
  await expect(target("under")).toContainText("Tags");
  await pick("End options").click();
  await expect(pick("Show all")).toHaveAttribute("aria-pressed", "true");
  await pick("Same as everywhere").click();
  await expect(pick("Two, then …")).toHaveAttribute("aria-pressed", "true");
  await expect(swatch).toHaveAttribute("aria-pressed", "true");
  await pick("Tags").click();
  await pick("Same as everywhere").click();
  await expect(target("right")).toContainText("Tags");
  await expect.poll(() => layoutChildren(request)).toHaveLength(original.length + 2);
});

test("a child tag names its inherited reset, wraps a long heading and preserves shared or extended rules", async ({
  page,
  request,
}) => {
  const longName = "Walk".repeat(45);
  await perform(request, "tag.define", { id: "base", name: "Trip" });
  await perform(request, "node.add", {
    id: "child.tag",
    text: longName,
    props: [optionOf("sys.f.type", "sys.tag"), optionOf("sys.f.extends", "base")],
  });
  await page.setViewportSize({ width: 390, height: 844 });
  const open = async (id: string) => {
    await page.goto("/node/" + id);
    await page.getByRole("button", { name: "Arrange rows", exact: true }).click();
    await page.getByRole("button", { name: "With slots" }).click();
    const mode = page.locator("[data-arrange]");
    await expect(mode).toBeVisible();
    await mode.getByRole("button", { name: "Tags", exact: true }).click();
    return mode;
  };
  const before = await layoutChildren(request);
  const mode = await open("child.tag");
  await expect(mode).toHaveAccessibleName("Rows tagged " + longName);
  await expect(mode).toContainText("No row on this page");
  expect(await mode.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  const pick = (name: string) => mode.getByRole("button", { name, exact: true });
  await putIn(mode, "After");
  await pick("Tags").click();
  await expect(pick("Use inherited settings")).toBeVisible();
  await expect.poll(() => layoutChildren(request)).toHaveLength(before.length + 1);
  const id = (await layoutChildren(request)).find((key) => !before.includes(key));
  if (id === undefined) throw new Error("missing layout rule");
  await perform(request, "node.update", {
    id: "base",
    setProps: [optionOf("sys.f.outline.layout", id)],
  });
  await open("child.tag");
  await pick("On pointing").click();
  await expect(pick("On pointing")).toHaveAttribute("aria-pressed", "true");
  await expect(placeOf(mode)).toHaveValue("after");
  await expect.poll(() => layoutChildren(request)).toHaveLength(before.length + 2);
  const data = { id: "node.get", input: { id } };
  const original = await (await request.post("/api/action", { data })).json();
  expect(original.output.node.props["sys.f.outline.when"]).toBeUndefined();
  await pick("Undo").click();
  await expect.poll(() => layoutChildren(request)).toHaveLength(before.length + 1);
  await pick("Tags").click();
  await expect(pick("Always")).toHaveAttribute("aria-pressed", "true");
  await pick("Use inherited settings").click();
  await expect(pick("Use inherited settings")).toHaveCount(0);
  await expect(placeOf(mode)).toHaveValue("after");
  expect(await layoutChildren(request)).toContain(id);
  await perform(request, "node.add", { text: "Keep this note", parent: id });
  await open("base");
  await expect(pick("Always")).toHaveAttribute("aria-pressed", "true");
  await expect(placeOf(mode)).toHaveValue("after");
  await pick("Same as everywhere").click();
  await expect(pick("Same as everywhere")).toHaveCount(0);
  expect(await layoutChildren(request)).toContain(id);
});

async function fieldRows(request: APIRequestContext) {
  const add = async (id: string, text: string, props: unknown[]) => {
    const data = { id: "node.add", input: { id, text, position: 0, props } };
    const receipt = await (await request.post("/api/action", { data })).json();
    expect(receipt.status, receipt.message).toBe("succeeded");
  };
  for (const id of ["Fare", "Time"])
    await add("travel." + id, id, [
      optionOf("sys.f.type", "sys.field"),
      optionOf("sys.f.fieldType", "sys.ft.text"),
    ]);
  await add("travel.t", "Trip", [
    optionOf("sys.f.type", "sys.tag"),
    optionOf("sys.f.fields", "travel.Fare"),
    optionOf("sys.f.fields", "travel.Time"),
  ]);
  return add;
}

test("Name and Clear keep the slot order on the field after reload @webkit", async ({
  page,
  request,
}) => {
  const add = await fieldRows(request);
  await add("train", "Train", [
    optionOf("sys.f.type", "travel.t"),
    { field: "travel.Fare", value: { t: "str", v: "18 euros" } },
  ]);
  const open = async () => {
    await page.goto("/node/travel.Fare");
    await page.getByRole("button", { name: "Arrange field", exact: true }).click();
  };
  await open();
  const mode = page.locator("[data-arrange]");
  const slot = mode.locator('[data-row-destination="end"]');
  const instance = page
    .locator(
      '[data-instances-of] [data-node-block][data-node-id="train"] [data-field="travel.Fare"]',
    )
    .first();
  const order = async () => {
    await expect(slot.locator("[data-row-part]")).toHaveText(["Name", "Clear"]);
    await expect(
      instance.locator('[data-row-part="line.name"],[data-row-part="line.clear"]'),
    ).toHaveCount(2);
    expect(
      await instance
        .locator('[data-row-place="end"][data-row-part]')
        .evaluateAll((items) => items.map((i) => i.getAttribute("data-row-part"))),
    ).toEqual(["line.name", "line.clear"]);
  };
  await mode
    .getByRole("button", { name: "Name", exact: true })
    .dragTo(slot.locator("[data-row-part]"), { targetPosition: { x: 1, y: 7 } });
  await order();
  await mode.getByRole("button", { name: "Done" }).click();
  await open();
  await order();
});

test("a field keeps independent line and row drawings and a tag can move only that field", async ({
  page,
  request,
}, info) => {
  const errors = uncaughtOn(page);
  const add = await fieldRows(request);
  await add("cab", "Taxi", [{ field: "travel.Fare", value: { t: "str", v: "13 euros" } }]);
  await add("train", "Northbound train", [
    optionOf("sys.f.type", "travel.t"),
    { field: "travel.Fare", value: { t: "str", v: "18 euros" } },
    { field: "travel.Time", value: { t: "str", v: "10 am" } },
  ]);
  await page.goto("/node/travel.Fare");
  await page.getByRole("button", { name: "Arrange field", exact: true }).click();
  const mode = page.locator("[data-arrange]");
  const pick = (name: string) => mode.getByRole("button", { name, exact: true });
  const instance = page
    .locator('[data-instances-of] [data-node-block][data-node-id="train"]')
    .first();
  const preview = instance
    .locator(' [data-field="travel.Fare"]')
    .filter({ hasText: "18 euros" })
    .first();
  const show = mode.getByRole("combobox", { name: "Show field" });
  const shown = () => show.evaluate((el: HTMLSelectElement) => el.selectedOptions[0]?.text);
  await show.selectOption({ label: "when filled" });
  await expect.poll(shown).toBe("when filled");
  await expect(preview).toContainText("18 euros");
  await expect(preview.locator("[data-field-name]")).toHaveText("Fare");
  // The real example must be usable above the dock when the editor opens.
  await expect
    .poll(async () => {
      const box = await preview.boundingBox();
      const dock = await mode.locator('[data-row-destination="out"]').boundingBox();
      return !!box && !!dock && box.y > 0 && box.y + box.height <= dock.y;
    })
    .toBe(true);
  const realName = preview.locator('[data-row-part="line.name"]');
  await expect(realName).toBeVisible();
  await realName.dragTo(mode.locator('[data-row-destination="end"]'));
  await expect(realName).toHaveAttribute("data-row-place", "end");
  await pick("Undo").click();
  await expect(realName).toHaveAttribute("data-row-place", "before");
  await realName.focus();
  await page.keyboard.press("Enter");
  await pick("Take off the row").click();
  await expect(preview.locator("[data-field-name]")).toHaveCount(0);
  await expect(preview.locator("[data-field-configure]")).toHaveCount(1);
  await pick("On the row").click();
  await expect(preview.locator("[data-field-configure]")).toHaveCount(0);
  await pick("Name").click();
  await putIn(mode, "End");
  await expect(preview.locator("[data-field-name]")).toHaveText("Fare");
  await expect(
    preview.locator('[data-field-value-column] + [data-row-part="row.name"] [data-field-name]'),
  ).toHaveCount(1);
  await pick("Clear").click();
  await putIn(mode, "End");
  await expect(preview.locator("button[aria-label='Remove this value']")).toHaveCount(1);
  await expect(preview.locator('[data-row-part="row.clear"]')).toBeVisible();
  await page.screenshot({ path: info.outputPath("field.png") });
  await pick("On its own line").click();
  await expect(preview.locator("[data-field-name]")).toHaveCount(0);
  await pick("On the row").click();
  await expect(pick("On the row")).toHaveAttribute("aria-pressed", "true");
  await pick("Same as everywhere").click();
  await expect(pick("On its own line")).toHaveAttribute("aria-pressed", "true");
  await expect(pick("Same as everywhere")).toHaveCount(0);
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
  await page.getByRole("button", { name: "With slots" }).click();
  await pick("Fare").click();
  await expect.poll(shown).toBe("when filled");
  await expect(placeOf(mode)).toHaveValue("after");
  await expect(pick("Fare").locator("[data-row-difference]")).toHaveCount(0);
  await putIn(mode, "Below");
  await expect(pick("Fare").locator("[data-row-difference]")).toBeVisible();
  await pick("Done").click();
  await page.goto("/");
  await expect(page.locator('[data-node-row][data-node-id="train"]')).toBeVisible();
  await expect(inRow("train")).toHaveCount(0);
  await expect(inRow("cab")).toContainText("13 euros");
  await page.goto("/node/travel.t");
  await page.getByRole("button", { name: "Arrange rows", exact: true }).click();
  await page.getByRole("button", { name: "With slots" }).click();
  await pick("Fare").click();
  await pick("Same as everywhere").click();
  await expect(placeOf(mode)).toHaveValue("after");
  await expect(pick("Fare").locator("[data-row-difference]")).toHaveCount(0);
  await pick("On pointing").click();
  await expect(pick("Fare").locator("[data-row-difference]")).toBeVisible();
  await expect(pick("Time").locator("[data-row-difference]")).toHaveCount(0);
  await pick("Always").click();
  await expect(instance.locator('[data-field-form="row"]')).toContainText("18 euros");
  await show.selectOption({ label: "never" });
  await expect(instance).not.toContainText("18 euros");
  await pick("Undo").click();
  await expect(instance).toContainText("18 euros");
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

const shows = ["filled", "hidden", "tucked", "always", "never"] as const;

async function statusRows(request: APIRequestContext, place: string) {
  const add = (id: string, props: unknown[], extra = {}) =>
    perform(request, "node.add", { id, text: id, props, ...extra });
  await add("status", [
    optionOf("sys.f.type", "sys.field"),
    optionOf("sys.f.fieldType", "sys.ft.ref"),
    optionOf("sys.f.cardinality", "sys.cardinality.one"),
  ]);
  await add("doing", [], { parent: "status" });
  for (const show of shows) {
    await add("layout." + show, [
      { field: "sys.f.outline.part", value: { t: "str", v: "outline.fields.status" } },
      optionOf("sys.f.outline.place", "sys.f.outline.place." + place),
      optionOf("sys.f.show", "sys.show." + show),
    ]);
    await add("tag." + show, [
      optionOf("sys.f.type", "sys.tag"),
      optionOf("sys.f.fields", "status"),
      optionOf("sys.f.outline.layout", "layout." + show),
    ]);
    const task = { tags: ["tag." + show], position: 0 };
    await add(show + ".filled", [optionOf("status", "doing")], task);
    await add(show + ".empty", [], task);
  }
}

for (const touch of [true, false]) {
  test.describe(touch ? "touch" : "mouse", () => {
    test.use({ hasTouch: touch, viewport: { width: touch ? 390 : 1280, height: 844 } });
    for (const place of ["after", "below", "right", "before", "under"]) {
      test(`field focus at ${place} for every show rule @webkit`, async ({ page, request }) => {
        await statusRows(request, place);
        // Only the debug view offers a field shown never.
        await page.addInitScript(() =>
          localStorage.setItem("kb-debug-fields", JSON.stringify(["never.empty", "never.filled"])),
        );
        await page.goto("/");
        const press = (el: Locator) => (touch ? el.tap() : el.click());
        for (const show of shows) {
          for (const filled of [false, true]) {
            const id = show + (filled ? ".filled" : ".empty");
            await test.step(id, async () => {
              const block = page.locator(`[data-node-block][data-node-id="${id}"]`);
              const row = block.locator("[data-node-row]").first();
              await expect(row).toBeVisible();
              const expand = row.getByRole("button", { name: /^Expand/ });
              if (place === "below" && (await expand.count())) await press(expand);
              const group = block.locator(`[data-fields-for="${id}"][data-row-place="${place}"]`);
              const more = group.locator("[data-tucked-fields]");
              const chip = group.locator('[data-field-chip="status"]');
              const value = group.locator('[data-field-values="status"] [data-value-slot]');
              const fromChip =
                show === "hidden" || show === "tucked" || (show === "filled" && !filled);
              if (show === "tucked") await press(more);
              if (fromChip) {
                await press(chip);
              } else {
                await press(row.getByText(id, { exact: true }));
                await page.keyboard.press("Escape");
                await page.keyboard.press("ArrowDown");
              }
              await expect(value).toBeFocused();
              // A filled option's label is a link. Enter edits it instead of following it.
              if (filled) await page.keyboard.press("Enter");
              else await press(value.locator("[data-empty-placeholder]"));
              const picker = group.getByRole("textbox", { name: "Pick status" });
              await expect(picker).toBeFocused();
              await page.keyboard.press("Escape");
              await expect(value).toBeFocused();
              await page.keyboard.press("Escape");
              if (fromChip && !filled) {
                await expect(show === "tucked" ? more : chip).toBeFocused();
              } else {
                await expect(block.getByRole("treeitem").first()).toBeFocused();
              }
            });
          }
        }
      });
    }
  });
}

test.describe("a field beside the words on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  for (const store of ["jsonl", "sqlite"] as const) {
    test.describe(store, () => {
      test.use({ harnessOptions: { store } });
      test("two taps open an empty status in the outline and an ontology @webkit", async ({
        page,
        request,
      }) => {
        const add = (id: string, text: string, extra: Record<string, unknown>) =>
          perform(request, "node.add", { id, text, ...extra });
        await add("trip.status", "Status", {
          tags: ["sys.field"],
          props: [
            optionOf("sys.f.fieldType", "sys.ft.ref"),
            optionOf("sys.f.outline.place", "sys.f.outline.place.after"),
          ],
        });
        await add("trip.doing", "Doing", { parent: "trip.status" });
        await add("trip.task", "Task", {
          tags: ["sys.tag"],
          props: [optionOf("sys.f.fields", "trip.status")],
        });
        await add("trip.work", "Work", {
          tags: ["sys.tag.ontology"],
          props: [optionOf("sys.f.onto.include", "trip.task")],
        });
        for (const [path, id] of [
          ["/", "tickets"],
          ["/o/trip.work/outline", "bags"],
        ] as const) {
          // A single value owns its editor. For many the stack replaces the empty slot.
          if (path !== "/") {
            await perform(request, "node.update", {
              id: "trip.status",
              setProps: [optionOf("sys.f.cardinality", "sys.cardinality.one")],
            });
          }
          await add(id, id, { tags: ["trip.task"], position: 0 });
          await page.goto(path);
          const row = page.locator(`[data-node-row][data-node-id="${id}"]`);
          const field = row.locator('[data-field="trip.status"]');
          await expect(field).toBeAttached();
          await expect(field).toBeHidden();
          await row.getByText(id, { exact: true }).tap();
          await field.locator("[data-empty-placeholder]").tap();
          await expect(field.getByRole("textbox", { name: "Pick Status" })).toBeFocused();
          await page.locator('[data-picker-id="trip.doing"]').tap();
          await expect(field).toContainText("Doing");
          await page.reload();
          await expect(field).toContainText("Doing");
        }
      });
    });
  }
  test("one tap opens the empty value after a tap on the words", async ({ page, request }) => {
    const add = await fieldRows(request);
    await add("tickets", "Collect the ferry tickets", [optionOf("sys.f.type", "travel.t")]);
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
  await add("tickets", "Collect the ferry tickets", [optionOf("sys.f.type", "travel.t")]);
  await add("hike", "Follow the headland trail", [
    { field: "travel.Fare", value: { t: "str", v: "Binoculars for the headland" } },
  ]);

  await page.goto("/node/travel.Fare");
  await page.getByRole("button", { name: "Arrange field", exact: true }).click();
  const pick = (name: string) =>
    page.locator("[data-arrange]").getByRole("button", { name, exact: true });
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

async function textFields(request: APIRequestContext, labels: string[], places: string[]) {
  const ids = labels.map((_, i) => "price." + i);
  const props = [];
  for (const [i, field] of ids.entries()) {
    await perform(request, "node.add", {
      id: field,
      text: labels[i],
      props: [
        optionOf("sys.f.type", "sys.field"),
        optionOf("sys.f.fieldType", "sys.ft.text"),
        ...(places[i] === "after"
          ? [optionOf("sys.f.outline.place", "sys.f.outline.place.after")]
          : []),
      ],
    });
    props.push(optionOf("sys.f.fields", field));
    if (places[i] === "after") continue;
    const rule = "rule." + field;
    await perform(request, "node.add", {
      id: rule,
      text: field,
      props: [
        { field: "sys.f.outline.part", value: { t: "str", v: "outline.fields." + field } },
        optionOf("sys.f.outline.place", "sys.f.outline.place." + places[i]),
      ],
    });
    props.push(optionOf("sys.f.outline.layout", rule));
  }
  await perform(request, "node.add", {
    id: "price.tag",
    text: "Travel",
    props: [optionOf("sys.f.type", "sys.tag"), ...props],
  });
  return (id: string, text: string, values: string[], position: number) =>
    perform(request, "node.add", {
      id,
      text,
      position,
      tags: ["price.tag"],
      props: values.map((v, i) => ({ field: ids[i], value: { t: "str", v } })),
    });
}

test("Before takes its own height and each click reaches the intended row", async ({
  page,
  request,
}) => {
  const add = await textFields(request, ["Fare"], ["before"]);
  await add("bus", "Manual", ["15 euros"], 0);
  await add("boat", "Tickets", ["18 euros"], 1);
  await page.goto("/");
  const row = (id: string) => page.locator('[data-node-row][data-node-id="' + id + '"]').first();
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    for (const id of ["bus", "boat"]) {
      const line = row(id);
      const value = line.locator('[data-row-place="before"] [data-value-slot]');
      await expect(value).toBeVisible();
      const group = line.getByRole("group", { name: "Fare", exact: true });
      await expect(group).toHaveAttribute("title", "Fare");
      const box = await line.boundingBox();
      const field = await value.boundingBox();
      if (!box || !field) throw new Error("missing row or value");
      expect(field.y).toBeGreaterThanOrEqual(box.y - 1);
      expect(field.y + field.height).toBeLessThanOrEqual(box.y + box.height + 1);
      await page.mouse.click(field.x + field.width / 2, field.y + field.height / 2);
      await expect(value).toHaveAttribute("data-editing", "true");
      await page.keyboard.press("Escape");
      const words = await line.locator(".node-content .kb-text-row").boundingBox();
      if (!words) throw new Error("missing words");
      await page.mouse.click(words.x + words.width / 2, words.y + words.height / 2);
      await expect(line.locator(".kb-text-row[contenteditable=true]")).toBeFocused();
      await page.keyboard.press("Escape");
    }
  }
});

test("arrows visit separate sections of one row in both directions and a field still accepts a value", async ({
  page,
  request,
}) => {
  const add = await textFields(request, ["First", "Second"], ["after", "under"]);
  await add("prices", "Fares", ["one", "two"], 0);
  await perform(request, "node.add", { id: "finish", text: "Finish", position: 1 });
  await page.goto("/");
  const row = page.locator('[data-node-row][data-node-id="prices"]').first();
  const first = row.locator('[data-row-place="after"] [data-value-slot]').first();
  const second = row.locator('[data-row-place="under"] [data-value-slot]').first();
  await first.focus();
  await page.keyboard.press("ArrowDown");
  await expect(second).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(first).toBeFocused();
  await second.hover();
  await row.locator('[data-field="price.1"] [data-add-value]').click();
  const editing = row.locator('[data-field="price.1"] [data-value-slot][data-editing=true]');
  await expect(editing).toBeVisible();
  await page.keyboard.type("three");
  await page.keyboard.press("Tab");
  await expect(row.locator('[data-field="price.1"]')).toContainText("three");
});

test("thirty values wrap as whole fields and an unbroken field name fits its editor", async ({
  page,
  request,
}) => {
  const longName = "Due".repeat(60);
  const labels = Array.from({ length: 30 }, (_, i) => (i === 0 ? longName : "Price " + i));
  const add = await textFields(
    request,
    labels,
    labels.map(() => "after"),
  );
  await add(
    "many",
    "Costs",
    labels.map((_, i) => "Cash " + i),
    0,
  );
  await page.goto("/");
  const fields = page.locator('[data-node-row][data-node-id="many"] [data-value-slot]');
  await expect(fields).toHaveCount(30);
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const bounds = await fields.evaluateAll((els) => els.map((el) => el.getBoundingClientRect()));
    expect(Math.min(...bounds.map((box) => box.width))).toBeGreaterThan(36);
    expect(Math.max(...bounds.map((box) => box.height))).toBeLessThan(34);
    expect(Math.max(...bounds.map((box) => box.right))).toBeLessThanOrEqual(width);
  }
  await page.goto("/node/price.tag");
  await page.getByRole("button", { name: "Arrange rows", exact: true }).click();
  await page.getByRole("button", { name: "With slots" }).click();
  const mode = page.locator("[data-arrange]");
  const part = mode.getByRole("button", { name: longName, exact: true });
  await part.click();
  expect(await part.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  expect(await mode.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
});

const touch = async (element: Locator, name: string) => {
  const b = await element.boundingBox();
  if (!b) throw new Error("Missing drag target");
  await element.dispatchEvent(name, {
    isPrimary: true,
    pointerType: "touch",
    button: 0,
    clientX: b.x + 8,
    clientY: b.y + 8,
  });
};

test.describe("a short hold on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  test("a swipe can scroll, a hold picks up, and a refused slot has no insertion line @webkit", async ({
    page,
  }) => {
    const mode = await arrange(page);
    const tags = mode.locator('[data-row-part="outline.tags"]');
    const destination = mode.locator('[data-row-destination="before"]');
    const label = mode.locator("[data-drag-label]");
    await touch(tags, "pointerdown");
    await touch(destination, "pointermove");
    await touch(destination, "pointerup");
    await expect(label).toHaveCount(0);
    await expect(tags).toHaveAttribute("data-row-place", "right");
    await touch(tags, "pointerdown");
    await expect(label).toContainText("Tags");
    await touch(mode.locator('[data-row-destination="end"]'), "pointermove");
    await expect(mode.locator("[data-drop]")).toHaveCount(0);
    await touch(destination, "pointermove");
    await expect(mode.locator('[data-drop="before"]').first()).toBeVisible();
    await touch(destination, "pointerup");
    await expect(tags).toHaveAttribute("data-row-place", "before");
    await expect(label).toHaveCount(0);
  });
});

test("previewing a field from the dock leaves each line at its original height @webkit", async ({
  page,
  request,
}) => {
  const add = await fieldRows(request);
  for (const id of ["bus", "train", "boat"])
    await add(id, id, [
      optionOf("sys.f.type", "travel.t"),
      { field: "travel.Fare", value: { t: "str", v: "18 euros" } },
    ]);
  const mode = await arrange(page);
  await mode.getByRole("button", { name: "On the page", exact: true }).click();
  const fare = mode.getByRole("button", { name: "Fare", exact: true });
  await fare.hover();
  const rows = page.locator("[data-outline-page] [data-row-line]");
  const bounds = () =>
    rows.evaluateAll((items) =>
      items.map((item) => {
        const { top, height } = item.getBoundingClientRect();
        return [top, height];
      }),
    );
  const target = await page
    .locator('[data-node-row][data-node-id="boat"] .kb-text-row')
    .first()
    .boundingBox();
  if (!target) throw Error("Missing boat");
  const original = await bounds();
  await page.mouse.down();
  await page.mouse.move(target.x + target.width / 4, target.y + 11);
  await expect(
    rows.locator('[data-row-part="outline.fields.travel.Fare"][data-row-place="after"]'),
  ).toHaveCount(3);
  expect(await bounds()).toEqual(original);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(fare).toBeVisible();
  expect(await bounds()).toEqual(original);
});

test("the dock finds fields by tag, puts this page first and keeps a field taken off @webkit", async ({
  page,
  request,
}) => {
  const add = await fieldRows(request);
  await add("walk.time", "Time", [
    optionOf("sys.f.type", "sys.field"),
    optionOf("sys.f.fieldType", "sys.ft.text"),
  ]);
  await add("walk.duration", "Duration", [
    optionOf("sys.f.type", "sys.field"),
    optionOf("sys.f.fieldType", "sys.ft.text"),
  ]);
  await add("walk", "Walking", [
    optionOf("sys.f.type", "sys.tag"),
    optionOf("sys.f.fields", "walk.duration"),
    optionOf("sys.f.fields", "walk.time"),
  ]);
  await add("train", "Train", [
    optionOf("sys.f.type", "travel.t"),
    { field: "travel.Fare", value: { t: "str", v: "18 euros" } },
  ]);
  const mode = await arrange(page);
  const dock = mode.getByRole("region", { name: "Not on the row" });
  const fare = dock.getByRole("button", { name: "Fare", exact: true });
  await dock.getByRole("button", { name: "Filter by Fields", exact: true }).click();
  await expect(dock.locator("[data-row-part]").first()).toContainText("Fare");
  await expect(fare).toContainText("Trip");
  const find = dock.getByRole("searchbox");
  await find.fill("Time");
  const times = dock.getByRole("button", { name: "Time", exact: true });
  await expect(times).toHaveCount(2);
  await expect(times.first()).toHaveAccessibleDescription(/Trip/);
  await expect(times.last()).toHaveAccessibleDescription(/Walking/);
  await find.fill("Walking");
  await expect(dock.getByRole("button", { name: "Duration" })).toBeVisible();
  await expect(fare).toHaveCount(0);
  await find.fill("Trip");
  await fare.click();
  await putIn(mode, "After");
  const row = page.locator('[data-node-row][data-node-id="train"]');
  await expect(row).toContainText("18 euros");
  await expect(fare).toHaveCount(0);
  await row.locator('[data-row-part="outline.fields.travel.Fare"]').click();
  await mode.getByRole("button", { name: "Take off the row" }).click();
  await expect(fare).toBeVisible();
  await expect(row).not.toContainText("18 euros");
  await mode.getByRole("button", { name: "Undo" }).click();
  await expect(row).toContainText("18 euros");
});

test.describe("the dock on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  test("the sheet opens over the page and offers the same actions @webkit", async ({ page }) => {
    const mode = await arrange(page);
    await mode.getByRole("button", { name: "On the page" }).tap();
    const dock = mode.getByRole("region", { name: "Not on the row" });
    const toggle = dock.getByRole("button", { name: "Not on the row" });
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await toggle.tap();
    await dock.getByRole("button", { name: "Filter by Info", exact: true }).tap();
    await dock.getByRole("searchbox").fill("outline");
    await dock.getByRole("button", { name: "Last edited" }).tap();
    await putIn(mode, "Under");
    await expect(dock).not.toContainText("Last edited");
    await toggle.tap();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(mode.getByRole("button", { name: "Done", exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      390,
    );
  });
});

test("a tag with no examples still exposes every slot and the dock @webkit", async ({
  page,
  request,
}) => {
  await perform(request, "tag.define", { id: "empty.t", name: "Empty" });
  await page.goto("/node/empty.t");
  await page.getByRole("button", { name: "Arrange rows", exact: true }).click();
  const mode = page.locator("[data-arrange]");
  await expect(mode.getByRole("button", { name: "With slots" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(mode.getByRole("status")).toContainText("No row on this page");
  await mode.getByRole("button", { name: "Last edited" }).click();
  await putIn(mode, "Under");
  await expect(mode.locator('[data-row-destination="under"]')).toContainText("Last edited");
});
