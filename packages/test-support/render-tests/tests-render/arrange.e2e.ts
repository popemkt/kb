import type { Page, APIRequestContext } from "playwright/test";
import { glided } from "./arrange-page.ts";
import { Fingers } from "./fingers.ts";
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

test("a place that shows two keeps the padlock first, for a drag and for the keyboard", async ({
  page,
}) => {
  await page.goto("/node/render.fixture.root");
  await page.locator("[data-zoomed-root-header]").first().hover();
  await page.getByRole("button", { name: "Show view toolbar" }).first().click();
  await page.getByRole("button", { name: "Arrange rows" }).click();
  await page.getByRole("button", { name: "With slots" }).click();
  const editor = page.locator("[data-arrange]");
  const labels = editor.locator('[data-row-destination="end"] [data-row-part]');
  await expect(labels).toHaveText(["Padlock", "Edit query", "View options"]);
  // Pressing what is chosen already is not a change.
  await editor.getByRole("button", { name: "End options" }).click();
  await editor.getByRole("button", { name: "Two, then …" }).click();
  await expect(editor.getByRole("button", { name: "Undo" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await labels.last().dragTo(labels.first(), { targetPosition: { x: 2, y: 1 } });
  await expect(labels).toHaveText(["Padlock", "View options", "Edit query"]);
  await glided(page);
  await labels.nth(1).focus();
  await page.keyboard.press("Enter");
  const order = editor.getByRole("combobox", { name: "Order" });
  await expect(order.locator("option")).toHaveText(["After Padlock", "After Edit query"]);
  await order.selectOption("After Edit query");
  await expect(labels).toHaveText(["Padlock", "Edit query", "View options"]);
});

async function longPage(page: Page, request: APIRequestContext) {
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
  return tags;
}

test("a pointer over 400 rows redraws only the visible placements it changes", async ({
  page,
  request,
}) => {
  const tags = await longPage(page, request);
  const first = tags.first();
  await first.hover();
  await page.mouse.down();
  const result = await first.evaluate(async (el) => {
    const row = el.closest("[data-row-line]");
    const box = row?.querySelector(".kb-text-row")?.getBoundingClientRect();
    const words = row?.querySelector(".kb-text-row");
    if (!box || !words) throw new Error("No row");
    let measured = 0;
    const read = words.getBoundingClientRect.bind(words);
    words.getBoundingClientRect = () => {
      measured++;
      return read();
    };
    // However long the page, a change looks only at the rows near the screen.
    let lines = 0;
    for (const line of document.querySelectorAll("[data-row-line]")) {
      const look = line.getBoundingClientRect.bind(line);
      line.getBoundingClientRect = () => {
        lines++;
        return look();
      };
    }
    let repeated = 0;
    let writes = 0;
    const visited = new Set<string>();
    const frames: number[] = [];
    const touched = new Set<Element>();
    const observer = new MutationObserver((changes) => {
      for (const change of changes) {
        const block =
          change.target instanceof Element ? change.target.closest("[data-node-block]") : null;
        if (block) {
          touched.add(block);
          writes++;
        }
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    let last = await new Promise<number>((done) => requestAnimationFrame(done));
    for (let i = 0; i < 32; i++) {
      const before = measured;
      writes = 0;
      // The first move measures the page once.
      if (i === 1) lines = 0;
      window.dispatchEvent(
        new PointerEvent("pointermove", {
          pointerType: "mouse",
          isPrimary: true,
          pointerId: 1,
          clientX: box.left + (i % 4 < 2 ? 0 : box.width / 2) + (i % 2),
          clientY: box.top + 10,
        }),
      );
      const end = await new Promise<number>((done) => requestAnimationFrame(done));
      if (i % 2 === 1) {
        repeated += measured - before + writes;
        visited.add(
          row?.querySelector('[data-row-part="outline.tags"]')?.getAttribute("data-row-place") ??
            "",
        );
      }
      frames.push(end - last);
      last = end;
    }
    observer.disconnect();
    const faint = [...document.querySelectorAll('[data-row-part="outline.tags"]')].filter(
      (part) => getComputedStyle(part).opacity !== "1",
    );
    return {
      faint: faint.length,
      lines: lines / 15,
      changed: touched.size,
      repeated,
      visited: [...visited],
      median: frames.toSorted((a, b) => a - b)[16],
      worst: Math.max(...frames),
    };
  });
  console.info("400 row drag", result);
  expect(result.visited).toEqual(["before", "after"]);
  expect(result.repeated).toBe(0);
  expect(result.lines).toBeLessThan(250);
  expect(result.faint).toBeGreaterThan(10);
  expect(result.faint).toBeLessThan(65);
  // One browser alone on an idle machine. Shared runners check work counts.
  if (process.env.KB_ARRANGE_PERF === "1") expect(result.worst).toBeLessThan(50);
  expect(result.changed).toBeGreaterThan(1);
  expect(result.changed).toBeLessThan(65);
  await expect(first).toHaveAttribute("data-row-place", "after");
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(first).toHaveAttribute("data-row-place", "right");
});

/** What is gliding on the rows now: parts by their id, and rows. */
const gliding = (page: Page) =>
  page.evaluate(() =>
    document.getAnimations().flatMap(({ effect }) => {
      const el = effect instanceof KeyframeEffect ? effect.target : null;
      return el?.closest("[data-row-line]") ? [el.getAttribute("data-row-part") ?? "row"] : [];
    }),
  );

test("parts glide to where a drag, a drop and Undo put them, and hold still when asked", async ({
  page,
  request,
}) => {
  await makeTrips(page, request);
  // Slow enough to look at on the way.
  const root = page.locator("html");
  await root.evaluate((el) => el.style.setProperty("--motion-duration-quick", "600s"));
  const rows = page.locator("[data-outline-page] [data-row-line]");
  const tags = rows.locator('[data-row-part="outline.tags"]');
  const words = await rows.nth(3).locator(".kb-text-row").boundingBox();
  if (!words) throw Error("Missing row");
  const top = () => rows.last().evaluate((el) => el.getBoundingClientRect().top);
  const before = await top();
  await tags.nth(3).hover();
  await page.mouse.down();
  await page.mouse.move(words.x + 100, words.y + 11);
  await expect(tags.first()).toHaveAttribute("data-row-place", "after");
  // Every row's tags, and not the words, which stay where they are.
  expect(await gliding(page)).toEqual(Array.from({ length: 9 }, () => "outline.tags"));
  await page.mouse.move(words.x + 60, words.y + words.height - 1);
  await expect(page.locator("[data-drag-label]")).toContainText("under the words");
  expect(await top()).toBe(before);
  await page.mouse.up();
  await expect(tags.first()).toHaveAttribute("data-row-place", "under");
  // The rows below make room on the way there, not in one step.
  expect(await gliding(page)).toContain("row");
  expect(await top()).toBeLessThan(before + 8);
  await page.evaluate(() => document.getAnimations().forEach((animation) => animation.finish()));
  expect(await top()).toBeGreaterThan(before + 8 * 15);
  await root.evaluate((el) => el.setAttribute("data-motion", "reduced"));
  await page.locator("[data-arrange]").getByRole("button", { name: "Undo" }).click();
  await expect(tags.first()).toHaveAttribute("data-row-place", "right");
  expect(await gliding(page)).toEqual([]);
  expect(await top()).toBe(before);
});

test("Done puts everything in its place at once, also in the middle of a drag", async ({
  page,
  request,
}) => {
  await makeTrips(page, request);
  await page
    .locator("html")
    .evaluate((el) => el.style.setProperty("--motion-duration-quick", "600s"));
  const rows = page.locator("[data-outline-page] [data-row-line]");
  const tags = rows.locator('[data-row-part="outline.tags"]');
  const words = await rows.nth(3).locator(".kb-text-row").boundingBox();
  if (!words) throw Error("Missing row");
  const done = page.locator("[data-arrange]").getByRole("button", { name: "Done" });
  // Held on to, since the document forgets those of what is no longer on it.
  const glides = () =>
    page.evaluateHandle(() =>
      document
        .getAnimations()
        .filter(
          ({ effect }) =>
            effect instanceof KeyframeEffect &&
            effect.target !== null &&
            effect.target.closest("[data-row-line]") !== null,
        ),
    );
  const arrange = async () => {
    await page.keyboard.press("ControlOrMeta+k");
    await page.getByRole("combobox", { name: "Search and open" }).fill("arrange rows");
    await page.keyboard.press("Enter");
    await expect(done).toBeVisible();
  };
  await tags.nth(3).hover();
  await page.mouse.down();
  await page.mouse.move(words.x + 100, words.y + 11);
  expect(await gliding(page)).toContain("outline.tags");
  const parts = await glides();
  await done.evaluate((el: HTMLElement) => el.click());
  await expect(done).toBeHidden();
  await page.mouse.up();
  expect(await parts.evaluate((all) => all.filter((a) => a.playState !== "idle").length)).toBe(0);
  await arrange();
  await tags.nth(3).hover();
  await page.mouse.down();
  await page.mouse.move(words.x + 60, words.y + words.height - 1);
  await page.mouse.up();
  expect(await gliding(page)).toContain("row");
  await done.click();
  await expect(done).toBeHidden();
  expect(await gliding(page)).toEqual([]);
});

test("a row's own words stay with it when the pointer goes on to another row", async ({
  page,
  request,
}) => {
  await makeTrips(page, request);
  for (const [id, text] of [
    ["one", "The first"],
    ["two", "The second"],
  ] as const) {
    const input = {
      id: "described-" + id,
      text: "Described " + id,
      parent: new URL(page.url()).pathname.split("/").at(-1),
      props: [{ field: "sys.f.description", value: { t: "str", v: text } }],
    };
    const receipt = await (
      await request.post("/api/action", { data: { id: "node.add", input } })
    ).json();
    expect(receipt.status, receipt.message).toBe("succeeded");
  }
  const row = (text: string) =>
    page.locator("[data-outline-page] [data-row-line]").filter({ hasText: "Described " + text });
  const part = (text: string) => row(text).locator('[data-row-part="outline.description"]');
  await expect(part("two")).toHaveText("The second");
  await part("one").scrollIntoViewIfNeeded();
  const home = await part("one").boundingBox();
  const one = await row("one").locator(".kb-text-row").first().boundingBox();
  const two = await row("two").locator(".kb-text-row").first().boundingBox();
  if (!home || !one || !two) throw Error("Missing row");
  await part("one").hover();
  await page.mouse.down();
  await page.mouse.move(one.x + 20, one.y + one.height + 6);
  await expect(page.locator("[data-drag-label]")).toContainText("under the words");
  await page.mouse.move(two.x + 20, two.y + two.height + 6);
  await expect(page.locator("[data-drag-label]")).toContainText("under the words");
  await glided(page);
  const after = await part("one").boundingBox();
  expect(Math.abs((after?.y ?? 0) - home.y)).toBeLessThan(6);
  await page.keyboard.press("Escape");
  await page.mouse.up();
});

test("the edges of parts on two rows keep clear of each other", async ({ page, request }) => {
  await makeTrips(page, request);
  const edges = await page
    .locator('[data-outline-page] [data-row-part="outline.tags"]')
    .evaluateAll((all) =>
      all.map((el) => {
        const { top, bottom } = el.getBoundingClientRect();
        const edge = getComputedStyle(el, "::after");
        return [top + parseFloat(edge.top), bottom - parseFloat(edge.bottom)] as const;
      }),
    );
  expect(edges.length).toBeGreaterThan(2);
  for (const [n, [top]] of edges.entries()) {
    const above = edges[n - 1];
    if (above) expect(top).toBeGreaterThanOrEqual(above[1]);
  }
});

test("under the words and on its own line are two places to aim at", async ({ page, request }) => {
  await makeTrips(page, request);
  const editor = page.locator("[data-arrange]");
  await editor.getByRole("button", { name: "With slots" }).click();
  const words = await page
    .locator("[data-outline-page] [data-row-line]")
    .nth(2)
    .locator(".kb-text-row")
    .boundingBox();
  if (!words) throw Error("Missing row");
  await editor.locator('[data-slots] [data-row-part="outline.fields"]').hover();
  await page.mouse.down();
  const label = page.locator("[data-drag-label]");
  const y = words.y + words.height - 1;
  await page.mouse.move(words.x + 30, y);
  await expect(label).toContainText("Under");
  await page.mouse.move(words.x + 110, y);
  await expect(label).toContainText("Below");
  const under = await page.locator('[data-drop="under"]').boundingBox();
  const below = await page.locator('[data-drop="below"]').boundingBox();
  if (!under || !below) throw Error("Missing mark");
  expect(below.x).toBeGreaterThan(under.x + under.width);
  await page.mouse.up();
  await expect(
    editor.locator('[data-row-destination="below"] [data-row-part="outline.fields"]'),
  ).toBeVisible();
});

test("a mark stands where the part lands and the label says so, clear of it", async ({
  page,
  request,
}) => {
  await makeTrips(page, request);
  const row = page.locator("[data-outline-page] [data-row-line]").nth(2);
  const tags = row.locator('[data-row-part="outline.tags"]');
  const words = await row.locator(".kb-text-row").boundingBox();
  if (!words) throw Error("Missing row");
  await tags.hover();
  await page.mouse.down();
  await page.mouse.move(words.x + 100, words.y + 11);
  const label = page.locator("[data-drag-label]");
  await expect(label).toHaveText("Tagsright after the words");
  // The bar holds the pointer, so its cursor shows over the rows too.
  const bar = page.locator("[data-arrange] > div").first();
  await expect(bar).toHaveCSS("cursor", "grabbing");
  expect(await bar.evaluate((el) => el.matches(":hover"))).toBe(true);
  await glided(page);
  const mark = await page.locator('[data-drop="after"]').boundingBox();
  const landed = await tags.boundingBox();
  const said = await label.boundingBox();
  if (!mark || !landed || !said) throw Error("Missing mark");
  expect(Math.abs(landed.x - mark.x)).toBeLessThan(8);
  expect(said.y).toBeGreaterThan(words.y + 11);
  expect(said.x).toBeGreaterThan(words.x + 100);
  await page.mouse.move(words.x + words.width - 4, words.y + 11);
  await expect(label).toHaveText("Tagson the right");
  await glided(page);
  const right = await page.locator('[data-drop="right"]').boundingBox();
  const there = await tags.boundingBox();
  if (!right || !there) throw Error("Missing mark");
  expect(Math.abs(there.x + there.width - right.x)).toBeLessThan(4);
  await page.keyboard.press("Escape");
  await expect(label).toBeHidden();
  await expect(bar).not.toHaveCSS("cursor", "grabbing");
  await page.mouse.up();
});

test.describe("picking up a real row part", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  test("lifting a finger saves even when the preview has replaced the original element", async ({
    page,
    request,
  }) => {
    for (const [id, input] of [
      ["tag.define", { id: "walk.t", name: "Walk" }],
      ["node.add", { id: "coast", text: "Along the coast", tags: ["walk.t"], position: 0 }],
    ] as const) {
      const receipt = await (await request.post("/api/action", { data: { id, input } })).json();
      expect(receipt.status).toBe("succeeded");
    }
    await page.goto("/");
    await expect(page.locator('[data-node-id="coast"] [data-tag-chip]').first()).toBeVisible();
    await page.keyboard.press("ControlOrMeta+k");
    await page.getByRole("combobox", { name: "Search and open" }).fill("row layout");
    await page.getByRole("option", { name: /Arrange rows/ }).click();
    const tags = page.locator(
      '[data-node-row][data-node-id="coast"] [data-row-part="outline.tags"]',
    );
    await expect(tags).toHaveAttribute("data-row-place", "right");
    const mode = page.locator("[data-arrange]");
    const undo = mode.getByRole("button", { name: "Undo", exact: true });
    const finger = await Fingers.on(page);
    const start = await tags.boundingBox();
    if (!start) throw new Error("Missing tags");
    await finger.touch({ x: start.x + 8, y: start.y + 8 });
    await expect(mode.locator("[data-drag-label]")).toContainText("Tags");
    const after = await mode.locator('[data-drop="after"]').first().boundingBox();
    if (!after) throw new Error("Missing marker");
    await finger.touch({ x: after.x + 1, y: after.y + 10 });
    await expect(tags).toHaveAttribute("data-row-place", "after");
    await expect(undo).toBeDisabled();
    const held = { x: after.x + 1, y: after.y + 10 };
    await finger.touch(held, { x: 12, y: 500 });
    await page.evaluate(() =>
      window.dispatchEvent(
        new PointerEvent("pointerup", { pointerType: "touch", pointerId: 700, isPrimary: false }),
      ),
    );
    await finger.touch(held);
    await page.evaluate(() => new Promise(requestAnimationFrame));
    await expect(undo).toBeDisabled();
    await expect(mode.locator("[data-drag-label]")).toBeVisible();
    await finger.lift();
    await expect(mode.locator("[data-drag-label]")).toHaveCount(0);
    await expect(undo).toBeEnabled();
    await expect(tags).toHaveAttribute("data-row-place", "after");
    await undo.tap();
    await expect(tags).toHaveAttribute("data-row-place", "right");
    await expect(undo).toBeDisabled();
  });
});

test("one Tab stop among the rows and back from options @webkit", async ({ page, request }) => {
  await makeTrips(page, request);
  const row = page.locator('[data-node-id="trip0"] [data-row-part="outline.tags"]').first();
  await row.focus();
  await page.keyboard.press("Enter");
  const options = page.locator("[data-layout-options]");
  await expect(options).toBeVisible();
  await expect(options.locator(":focus")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(row).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(page.locator("[data-arrange] :focus")).toHaveCount(1);
  await page.keyboard.press("Tab");
  await expect(row).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.locator("[data-outline-page] :focus")).toHaveCount(0);
});

async function makeTrips(page: Page, request: APIRequestContext) {
  for (const [id, input] of [
    ["tag.define", { id: "trip.tag", name: "Walk" }],
    ["node.add", { id: "trips", text: "Weekend" }],
    ...Array.from({ length: 9 }, (_, i) => [
      "node.add",
      { id: "trip" + i, text: "Walk " + i, parent: "trips", tags: ["trip.tag"] },
    ]),
  ]) {
    const result = await (await request.post("/api/action", { data: { id, input } })).json();
    expect(result.status, result.message).toBe("succeeded");
  }
  await page.goto("/node/trips");
  await expect(page.locator("[data-tag-chip]").first()).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("combobox", { name: "Search and open" }).fill("row layout");
  await page.getByRole("option", { name: /Arrange rows/ }).click();
  await expect(page.locator("[data-outline-page] [data-row-part='outline.tags']")).toHaveCount(9);
}

for (const touch of [false, true]) {
  test.describe(touch ? "on glass" : "with a mouse", () => {
    test.use({
      viewport: touch ? { width: 390, height: 844 } : { width: 1360, height: 900 },
      hasTouch: touch,
    });
    test(
      "the page holds still over Under and previews it only at the pointer" +
        (touch ? "" : " @webkit"),
      async ({ page, request }) => {
        await makeTrips(page, request);
        const rows = page.locator("[data-outline-page] [data-row-line]");
        const positions = () =>
          rows.evaluateAll((items) => items.map((r) => r.getBoundingClientRect().top));
        const tags = rows.locator('[data-row-part="outline.tags"]');
        const original = await positions();
        const source = await tags.last().boundingBox();
        const target = await rows.first().locator(".kb-text-row").boundingBox();
        if (!source || !target) throw Error("Missing row");
        const finger = touch ? await Fingers.on(page) : undefined;
        if (finger) await finger.touch({ x: source.x + 4, y: source.y + 5 });
        else {
          await tags.last().hover();
          await page.mouse.down();
        }
        const go = async (x: number, y: number) => {
          if (finger) await finger.touch({ x, y });
          else await page.mouse.move(x, y);
          await page.evaluate(() => new Promise(requestAnimationFrame));
          expect(await positions()).toEqual(original);
        };
        if (finger) await expect(page.locator("[data-drag-label]")).toBeVisible();
        for (const top of original.toReversed().slice(1)) {
          await go(target.x + 7, top + target.height - 1);
          await expect(
            rows.locator('[data-row-place="under"][data-row-part="outline.tags"]'),
          ).toHaveCount(1);
        }
        await go(target.x + target.width / 2, target.y + 11);
        await expect(
          rows.locator('[data-row-place="after"][data-row-part="outline.tags"]'),
        ).toHaveCount(9);
        if (finger) await finger.lift();
        else await page.mouse.up();
        await expect(
          page.locator("[data-arrange]").getByRole("button", { name: "Undo" }),
        ).toBeEnabled();
        await expect(tags.first()).toHaveAttribute("data-row-place", "after");
      },
    );
  });
}

test("Last edited travels from off the row to Right without moving the rows @webkit", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1360, height: 900 });
  await makeTrips(page, request);
  await page.getByRole("button", { name: "With slots" }).click();
  const rows = page.locator("[data-outline-page] [data-row-line]");
  const tops = () => rows.evaluateAll((items) => items.map((el) => el.getBoundingClientRect().top));
  const dock = page.locator('[data-row-destination="out"]');
  const edited = dock.getByRole("button", { name: "Last edited", exact: true });
  await edited.hover();
  const a = await edited.boundingBox();
  const b = await rows.first().locator("[data-tag-chip]").first().boundingBox();
  if (!a || !b) throw Error("Missing drag target");
  const original = await tops();
  await page.mouse.down();
  for (let i = 1; i <= 44; i++) {
    const x = a.x + a.width / 2;
    const y = a.y + a.height / 2;
    await page.mouse.move(
      x + ((b.x + b.width / 2 - x) * i) / 44,
      y + ((b.y + b.height / 2 - y) * i) / 44,
    );
    await page.evaluate(() => new Promise(requestAnimationFrame));
    expect(await tops()).toEqual(original);
  }
  const placed = rows.locator('[data-row-part="outline.edited"][data-row-place="right"]');
  await expect(placed).toHaveCount(original.length);
  await page.mouse.up();
  await expect(dock.getByRole("button", { name: "Last edited", exact: true })).toHaveCount(0);
  await page.mouse.move(5, 5);
  await expect(placed).toHaveCount(original.length);
  await expect(placed.last()).toBeVisible();
  const opacity = await placed.last().evaluate((el) => Number(getComputedStyle(el).opacity));
  expect(opacity).toBeGreaterThan(0);
  expect(opacity).toBeLessThan(1);
  await placed.last().click();
  await expect(page.locator("[data-layout-options]")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator('[data-row-destination="right"]')).toContainText("Last edited");
  await page.getByRole("button", { name: "Done" }).click();
  await page.mouse.move(5, 5);
  const time = rows.last().locator('[data-reveal="node"]:has(time)');
  await expect(time).toHaveCSS("opacity", "0");
  await rows.last().hover();
  await expect(time).toHaveCSS("opacity", "1");
});

test.describe("the outline during a drag", () => {
  test.use({ viewport: { width: 1360, height: 900 } });
  for (const distance of [13, 637]) {
    test(
      "the same gap after scrolling " + distance + " pixels before or during pickup @webkit",
      async ({ page, request }) => {
        const tags = await longPage(page, request);
        const row = page.locator("[data-row-line]").nth(distance === 13 ? 6 : 30);
        const box = await row.locator(".kb-text-row").boundingBox();
        if (!box) throw Error("Missing row");
        const x = box.x + box.width / 2;
        const y = box.y + 12 - distance;
        const trip = tags.nth(distance === 13 ? 6 : 30);
        for (const when of ["during", "before"]) {
          const source = tags.nth(when === "before" && distance > 13 ? 28 : 0);
          await source.hover();
          await page.mouse.down();
          await page.mouse.move(x, y);
          if (when === "during") {
            await page.mouse.wheel(0, distance);
            await expect.poll(async () => (await row.boundingBox())?.y).toBe(y - 12);
          }
          const mark = page.locator('[data-drop="after"]').first();
          const away = () =>
            mark.evaluate((el, at) => {
              const { top, height } = el.getBoundingClientRect();
              return Math.abs(top + height / 2 - at);
            }, y);
          await expect.poll(away).toBeLessThan(1);
          await expect(trip).toHaveAttribute("data-row-place", "after");
          await page.mouse.up();
          const undo = page.locator("[data-arrange]").getByRole("button", { name: "Undo" });
          await expect(undo).toBeEnabled();
          await expect(trip).toHaveAttribute("data-row-place", "after");
          await undo.click();
          await expect(trip).toHaveAttribute("data-row-place", "right");
          await glided(page);
        }
      },
    );
  }

  test("holding a part by either edge scrolls the outline until Escape @webkit", async ({
    page,
    request,
  }) => {
    const tags = await longPage(page, request);
    // The dock previews removing Tags from every visible row.
    const firstRow = page.locator("[data-row-line]").first();
    const y = () => firstRow.evaluate((row) => row.getBoundingClientRect().y);
    const start = await y();
    await tags.first().hover();
    await page.mouse.down();
    await page.mouse.move(810, 898);
    await expect.poll(y).toBeLessThan(start - 160);
    await page.mouse.move(810, 47);
    await expect.poll(y).toBe(start);
    await page.mouse.move(810, 898);
    await expect.poll(y).toBeLessThan(start - 100);
    await page.keyboard.press("Escape");
    await page.mouse.up();
    const end = await y();
    await page.evaluate(
      () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        ),
    );
    expect(await y()).toBe(end);
  });

  test("After keeps both the text and the rows still for a child count @webkit", async ({
    page,
    request,
  }) => {
    const add = async (id: string, text: string, parent?: string) => {
      const data = { id: "node.add", input: { id, text, parent } };
      const result = await (await request.post("/api/action", { data })).json();
      expect(result.status, result.message).toBe("succeeded");
    };
    await add("bay", "Weekend on the bay");
    await add(
      "intro",
      "The first boat leaves at eight. Bring a second layer for the return trip.",
      "bay",
    );
    await add("bag", "Pack the day bag", "bay");
    await add("child", "Bottle", "bag");
    await add("tickets", "Collect the ferry tickets", "bay");
    await page.goto("/node/bay");
    // Counts belong to closed rows. An open bag shows the bottle instead.
    const bag = page.locator('[data-node-row][data-node-id="bag"]').first();
    await expect(bag).toBeVisible();
    const fold = bag.getByRole("button", { name: "Collapse", exact: true });
    if (await fold.count()) await fold.click();
    await expect(bag.getByRole("button", { name: /^Expand\b/ })).toBeVisible();
    await page.keyboard.press("ControlOrMeta+k");
    await page.getByRole("combobox", { name: "Search and open" }).fill("row layout");
    await page.getByRole("option", { name: /Arrange rows/ }).click();
    await page.getByRole("button", { name: "With slots" }).click();
    const count = page
      .locator("[data-arrange]")
      .getByRole("button", { name: "Number of rows inside" });
    await count.hover();
    const rows = page.locator("[data-outline-page] [data-row-line]");
    const tops = () =>
      rows.evaluateAll((items) =>
        items.map((el) => [
          el.getBoundingClientRect().y,
          el.getBoundingClientRect().height,
          el.querySelector(".kb-text-row")?.getBoundingClientRect().y,
        ]),
      );
    const start = await tops();
    const b = await rows.first().locator(".kb-text-row").boundingBox();
    if (!b) throw Error("Missing words");
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y + 12);
    await expect(
      rows.locator('[data-row-part="outline.count"][data-row-place="after"]'),
    ).toBeVisible();
    expect(await tops()).toEqual(start);
    await page.keyboard.press("Escape");
    await page.mouse.up();
    expect(await tops()).toEqual(start);
  });
});

test.describe("two fingers", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  test("a second finger scrolls without dropping the part held by the first", async ({
    page,
    request,
  }) => {
    const tags = await longPage(page, request);
    const finger = await Fingers.on(page);
    const box = await tags.first().boundingBox();
    if (!box) throw Error("Missing tag");
    const held = { x: box.x + 8, y: box.y + 9 };
    await finger.touch(held);
    const label = page.locator("[data-drag-label]");
    await expect(label).toBeVisible();
    const second = { x: 55, y: 660 };
    await finger.touch(held, second);
    await finger.slide([held, second], [held, { x: 55, y: 564 }]);
    await expect.poll(async () => (await tags.first().boundingBox())?.y).toBeLessThan(box.y - 70);
    await expect(label).toBeVisible();
    const next = await tags.nth(4).boundingBox();
    if (!next) throw Error("Missing next tag");
    expect(Math.abs(next.y - box.y)).toBeLessThan(2);
    await page.keyboard.press("Escape");
    await finger.lift();
    await expect(
      page.locator("[data-arrange]").getByRole("button", { name: "Undo" }),
    ).toBeDisabled();
  });
});

test("the dock follows the page when the sidebar moves @webkit", async ({ page, request }) => {
  await page.setViewportSize({ width: 1360, height: 900 });
  await makeTrips(page, request);
  const bar = page.locator("[data-arrange] > div").first();
  const dock = page.locator('[data-row-destination="out"] > div');
  const aligned = async () => {
    const b = await bar.boundingBox();
    if (!b) throw Error("Missing bar");
    await expect
      .poll(async () => {
        const rect = await dock.boundingBox();
        return [rect?.x, rect?.width];
      })
      .toEqual([b.x, b.width]);
    return b.x;
  };
  const open = await aligned();
  await page.getByRole("button", { name: "Collapse sidebar", exact: true }).first().click();
  await expect.poll(async () => (await bar.boundingBox())?.x).toBeLessThan(open);
  await expect(
    page.getByRole("button", { name: "Expand sidebar", exact: true }).first(),
  ).toBeVisible();
  await expect
    .poll(async () => {
      const b = await bar.boundingBox();
      const d = await dock.boundingBox();
      return b && d && b.x === d.x && b.width === d.width && Math.abs(2 * b.x + b.width - 1360) < 2;
    })
    .toBe(true);
});
