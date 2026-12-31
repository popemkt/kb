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

test("dragging a part on a locked row previews the other rows, Escape restores them and a drop writes once @webkit", async ({
  page,
  request,
  harness,
}) => {
  const change = async (id: string, input: Record<string, unknown>) => {
    const response = await request.post("/api/action", {
      data: { id, input },
      headers: { Origin: harness.url },
    });
    const result = await response.json();
    expect(result.status, result.message).toBe("succeeded");
  };
  await change("tag.define", { id: "drag.tag", name: "Trip" });
  for (const id of ["trip", "locked"])
    await change("node.add", { id, text: id, tags: ["drag.tag"], position: 0 });
  await change("node.lock", { id: "locked", parts: ["node"] });
  await page.goto("/");
  const pill = (id: string) =>
    page.locator('[data-node-row][data-node-id="' + id + '"] [data-tag-chip]').first();
  await expect(pill("locked")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("combobox", { name: "Search and open" }).fill("arrange rows");
  await page.keyboard.press("Enter");
  const mode = page.locator("[data-arrange]");
  const undo = mode.getByRole("button", { name: "Undo" });
  await expect(undo).toBeDisabled();
  const where = () =>
    pill("trip").evaluate((el) => el.closest("[data-row-place]")?.getAttribute("data-row-place"));
  const move = async () => {
    await pill("locked").hover();
    await page.mouse.down();
    await page.mouse.move(400, 330, { steps: 3 });
    await expect(page.locator("[data-drag-label]")).toContainText("Tags");
    const target = page.locator('[data-drop="after"]').first();
    await target.hover({ force: true });
    await expect.poll(where).toBe("after");
    await expect(undo).toBeDisabled();
  };
  await move();
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect.poll(where).toBe("right");
  await expect(undo).toBeDisabled();
  await move();
  await page.mouse.up();
  await expect(undo).toBeEnabled();
  await expect.poll(where).toBe("after");
  await undo.click();
  await expect.poll(where).toBe("right");
  await expect(undo).toBeDisabled();
});

test("one saved rank moves just that part between two neighbours", async ({ page }) => {
  await page.goto("/node/render.fixture.root");
  await page.locator("[data-zoomed-root-header]").first().hover();
  await page.getByRole("button", { name: "Show view toolbar" }).first().click();
  await page.getByRole("button", { name: "Arrange rows" }).click();
  const slots = page.getByRole("button", { name: "With slots" });
  await slots.click();
  const zone = page.locator('[data-row-destination="end"]');
  const labels = zone.locator("[data-row-part]");
  const old = ["Padlock", "Edit query", "View options"];
  const changed = ["Padlock", "View options", "Edit query"];
  await expect(labels).toHaveText(old);
  await labels.last().dragTo(labels.nth(1), { targetPosition: { x: 2, y: 6 } });
  await expect(labels).toHaveText(changed);
  await page.getByRole("button", { name: "Done" }).click();
  await page.reload();
  await page.locator("[data-zoomed-root-header]").first().hover();
  await page.getByRole("button", { name: "Show view toolbar" }).first().click();
  await page.getByRole("button", { name: "Arrange rows" }).click();
  await slots.click();
  await expect(labels).toHaveText(changed);
});

test("a pointer over 400 rows redraws only the visible placements it changes", async ({
  page,
  request,
}) => {
  const act = async (id: string, input: Record<string, unknown>) => {
    const receipt = await (await request.post("/api/action", { data: { id, input } })).json();
    expect(receipt.status, receipt.message).toBe("succeeded");
  };
  await act("tag.define", { id: "speed.tag", name: "Trip" });
  await act("node.add", { id: "speed", text: "Trips" });
  await act("node.addTree", {
    parent: "speed",
    outline: Array.from({ length: 400 }, (_, n) => "- Trip " + String(n) + " #Trip").join("\n"),
  });
  await page.goto("/node/speed");
  const rows = page.locator("[data-node-block]");
  await expect(rows).toHaveCount(400);
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("combobox", { name: "Search and open" }).fill("arrange rows");
  await page.keyboard.press("Enter");
  const tags = rows.locator('[data-row-part="outline.tags"]');
  await expect(tags).toHaveCount(400);
  const first = tags.first();
  await first.hover();
  await page.mouse.down();
  const result = await first.evaluate(async (el) => {
    const row = el.closest("[data-row-line]");
    const box = row?.querySelector(".kb-text-row")?.getBoundingClientRect();
    if (!box) throw new Error("No row");
    const frames: number[] = [];
    const touched = new Set<Element>();
    const observer = new MutationObserver((changes) => {
      for (const change of changes) {
        const block =
          change.target instanceof Element ? change.target.closest("[data-node-block]") : null;
        if (block) touched.add(block);
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    let last = await new Promise<number>((done) => requestAnimationFrame(done));
    for (let i = 0; i < 24; i++) {
      window.dispatchEvent(
        new PointerEvent("pointermove", {
          pointerType: "mouse",
          isPrimary: true,
          clientX: box.left + box.width / 2 + (i % 4),
          clientY: box.top + 10,
        }),
      );
      const end = await new Promise<number>((done) => requestAnimationFrame(done));
      frames.push(end - last);
      last = end;
    }
    observer.disconnect();
    return {
      changed: touched.size,
      median: frames.toSorted((a, b) => a - b)[12],
      worst: Math.max(...frames),
    };
  });
  console.info("400 row drag", result);
  expect(result.changed).toBeGreaterThan(1);
  expect(result.changed).toBeLessThan(65);
  await expect(first).toHaveAttribute("data-row-place", "after");
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(first).toHaveAttribute("data-row-place", "right");
});
