import { expect, test } from "./harness-test.ts";

for (const phone of [false, true]) {
  test.describe(phone ? "phone" : "desktop", () => {
    if (phone) test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
    test("Arrange rows from the palette and view options stays on the current page @webkit", async ({
      page,
    }) => {
      const path = "/node/render.fixture.root";
      await page.goto(path);
      const row = page.locator("[data-node-row]").first();
      await expect(row).toBeVisible();
      await page.keyboard.press("ControlOrMeta+k");
      const search = page.getByRole("combobox", { name: "Search and open" });
      const command = page.getByRole("option", { name: /Arrange rows/ });
      for (const words of ["arrange", "layout", "row layout", "rows"]) {
        await search.fill(words);
        await expect(command).toBeVisible({ timeout: 3000 });
      }
      await command.click();
      const mode = page.getByRole("region", { name: "Row layout" });
      await expect(mode).toBeVisible();
      await expect(page).toHaveURL(path);
      await expect(row).toBeVisible();
      await expect(mode.getByRole("button", { name: "On the page" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await mode.getByRole("button", { name: "Done" }).click();
      await expect(mode).toHaveCount(0);
      await page.getByRole("button", { name: "Show view toolbar" }).first().click();
      await page
        .getByRole("toolbar", { name: "View options" })
        .getByRole("button", { name: "Arrange rows" })
        .click();
      await expect(mode).toBeVisible();
      await expect(page).toHaveURL(path);
    });
  });
}

test("Settings returns to the last page and the words stay still until Done @webkit", async ({
  page,
}) => {
  const path = "/node/render.fixture.root";
  await page.goto(path);
  const content = page.locator("[data-node-row] .node-content").first();
  await expect(content).toBeVisible();
  const before = await content.innerText();
  await page.getByRole("button", { name: /^Settings/ }).click();
  await page.locator('[data-settings-part-link="extensions"]').click();
  const card = page.getByTestId("extension-outline");
  await expect(card).toBeVisible();
  const expand = card
    .locator("h3 button[aria-expanded=false], h4 button[aria-expanded=false]")
    .first();
  if (await expand.count()) await expand.click();
  await card.getByRole("button", { name: "Arrange rows" }).click();
  const mode = page.getByRole("region", { name: "Row layout" });
  await expect(mode).toBeVisible();
  await expect(page).toHaveURL(path);
  const box = await content.boundingBox();
  if (!box) throw new Error("Missing words");
  await page.mouse.click(box.x + 4, box.y + 4);
  await page.keyboard.type("untouched");
  await expect(content).toHaveText(before);
  await mode.getByRole("button", { name: "Done" }).click();
  await content.click();
  await expect(content.locator("[contenteditable=true]")).toBeFocused();
});
