import type { APIRequestContext, Locator, Page } from "playwright/test";
import { carry, glided, namesIn, openArrange, partOf, placeAt, toPlace } from "./arrange-page.ts";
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
      const mode = page.getByRole("region", { name: "Arrange rows" });
      await expect(mode).toBeVisible();
      await expect(page).toHaveURL(path);
      await expect(row).toBeVisible();
      await expect(mode.getByRole("button", { name: "Every row" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await mode.getByRole("button", { name: "Done" }).click();
      await expect(mode).toHaveCount(0);
      await page.getByRole("button", { name: "Show view toolbar" }).first().click();
      const toolbar = page.getByRole("toolbar", { name: "View options" });
      await expect(toolbar).toBeVisible();
      await expect(toolbar.getByRole("button", { name: "Arrange rows" })).toHaveCount(0);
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
  const mode = page.getByRole("region", { name: "Arrange rows" });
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

test("a drag on the example row previews every row, Escape restores them and a drop writes once @webkit", async ({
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
  const locked = page.locator('[data-node-id="locked"] [data-row-part="outline.tags"]').first();
  // The rows show the result and are nothing to pick up.
  const box = await pill("trip").boundingBox();
  if (!box) throw Error("Missing tag");
  await page.mouse.move(box.x + 4, box.y + 4);
  await page.mouse.down();
  await page.mouse.move(box.x - 200, box.y + 4, { steps: 3 });
  await expect(page.locator("[data-drag-label]")).toHaveCount(0);
  await page.mouse.up();
  const move = async () => {
    await carry(page, "outline.tags", "after");
    await expect(page.locator("[data-drag-label]")).toHaveText("TagsAfter");
    await expect.poll(where).toBe("after");
    await expect(locked).toHaveAttribute("data-row-place", "after");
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
  await expect(page.locator("[data-node-row]").first()).toBeVisible();
  await openArrange(page);
  const labels = placeAt(page, "end").locator("[data-row-part]");
  const old = ["Padlock", "Edit query", "View options"];
  const changed = ["Padlock", "View options", "Edit query"];
  await expect.poll(() => namesIn(labels)).toEqual(old);
  await labels.last().dragTo(labels.nth(1), { targetPosition: { x: 2, y: 6 } });
  await expect.poll(() => namesIn(labels)).toEqual(changed);
  await page.getByRole("button", { name: "Done" }).click();
  await page.reload();
  await expect(page.locator("[data-node-row]").first()).toBeVisible();
  await openArrange(page);
  await expect.poll(() => namesIn(labels)).toEqual(changed);
});

test("a place that shows two keeps the padlock first, for a drag and for the keyboard", async ({
  page,
}) => {
  await page.goto("/node/render.fixture.root");
  await expect(page.locator("[data-node-row]").first()).toBeVisible();
  await openArrange(page);
  const editor = page.locator("[data-arrange]");
  const labels = editor.locator('[data-row-destination="end"] [data-row-part]');
  await expect.poll(() => namesIn(labels)).toEqual(["Padlock", "Edit query", "View options"]);
  // Pressing what is chosen already is not a change.
  await editor.getByRole("button", { name: "End options" }).click();
  await editor.getByRole("button", { name: "Two, then +n" }).click();
  await expect(editor.getByRole("button", { name: "Undo" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await labels.last().dragTo(labels.first(), { targetPosition: { x: 2, y: 1 } });
  await expect.poll(() => namesIn(labels)).toEqual(["Padlock", "View options", "Edit query"]);
  await glided(page);
  await labels.nth(1).focus();
  await page.keyboard.press("Enter");
  const order = editor.getByRole("combobox", { name: "Order" });
  await expect(order.locator("option")).toHaveText(["After Padlock", "After Edit query"]);
  await order.selectOption("After Edit query");
  await expect.poll(() => namesIn(labels)).toEqual(["Padlock", "Edit query", "View options"]);
});

async function longPage(page: Page, request: APIRequestContext) {
  await act(request, "tag.define", { id: "speed.tag", name: "Trip" });
  await act(request, "node.add", { id: "speed", text: "Trips" });
  await act(request, "node.addTree", {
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

test("a drag over a page of 400 rows redraws only those near the screen", async ({
  page,
  request,
}) => {
  const tags = await longPage(page, request);
  const first = tags.first();
  const boxes = await Promise.all(
    (["after", "before"] as const).map((place) => placeAt(page, place).boundingBox()),
  );
  await partOf(page, "outline.tags").hover();
  await page.mouse.down();
  const result = await page.evaluate(async (wells) => {
    // However long the page, a change looks only at the rows near the screen.
    let lines = 0;
    for (const line of document.querySelectorAll("[data-row-line]")) {
      const look = line.getBoundingClientRect.bind(line);
      line.getBoundingClientRect = () => {
        lines++;
        return look();
      };
    }
    const outline = document.querySelector("[data-outline-page]");
    if (!outline) throw new Error("No page");
    let repeated = 0;
    let writes = 0;
    const visited = new Set<string | null | undefined>();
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
    observer.observe(outline, { childList: true, subtree: true });
    let last = await new Promise<number>((done) => requestAnimationFrame(done));
    for (let i = 0; i < 32; i++) {
      const well = wells[i % 4 < 2 ? 0 : 1];
      if (!well) throw new Error("No place");
      writes = 0;
      // The first move measures the places once.
      if (i === 1) lines = 0;
      window.dispatchEvent(
        new PointerEvent("pointermove", {
          pointerType: "mouse",
          isPrimary: true,
          pointerId: 1,
          clientX: well.x + well.width - 3 + (i % 2),
          clientY: well.y + 12,
        }),
      );
      const end = await new Promise<number>((done) => requestAnimationFrame(done));
      if (i % 2 === 1) {
        repeated += writes;
        visited.add(
          outline.querySelector('[data-row-part="outline.tags"]')?.getAttribute("data-row-place"),
        );
      }
      frames.push(end - last);
      last = end;
    }
    observer.disconnect();
    return {
      lines: lines / 15,
      changed: touched.size,
      repeated,
      visited: [...visited],
      median: frames.toSorted((a, b) => a - b)[16],
      worst: Math.max(...frames),
    };
  }, boxes);
  console.info("400 row drag", result);
  expect(result.visited).toEqual(["after", "before"]);
  expect(result.repeated).toBe(0);
  expect(result.lines).toBeLessThan(300);
  // One browser alone on an idle machine. Shared runners check work counts.
  if (process.env.KB_ARRANGE_PERF === "1") expect(result.worst).toBeLessThan(50);
  expect(result.changed).toBeGreaterThan(1);
  expect(result.changed).toBeLessThan(65);
  await expect(first).toHaveAttribute("data-row-place", "before");
  // Rows that come into view follow too.
  await page.mouse.wheel(0, 6000);
  await expect(tags.nth(250)).toHaveAttribute("data-row-place", "before");
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(tags.nth(250)).toHaveAttribute("data-row-place", "right");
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
  const top = () => rows.last().evaluate((el) => el.getBoundingClientRect().top);
  const before = await top();
  await carry(page, "outline.tags", "after");
  await expect(tags.first()).toHaveAttribute("data-row-place", "after");
  // Every row's tags, and not the words, which stay where they are.
  expect(await gliding(page)).toEqual(Array.from({ length: 9 }, () => "outline.tags"));
  await toPlace(page, "under");
  await expect(page.locator("[data-drag-label]")).toHaveText("TagsUnder");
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
  await carry(page, "outline.tags", "after");
  await expect(tags.first()).toHaveAttribute("data-row-place", "after");
  expect(await gliding(page)).toContain("outline.tags");
  const parts = await glides();
  await done.evaluate((el: HTMLElement) => el.click());
  await expect(done).toBeHidden();
  await page.mouse.up();
  expect(await parts.evaluate((all) => all.filter((a) => a.playState !== "idle").length)).toBe(0);
  await arrange();
  await carry(page, "outline.tags", "under");
  await page.mouse.up();
  await expect(tags.first()).toHaveAttribute("data-row-place", "under");
  expect(await gliding(page)).toContain("row");
  await done.click();
  await expect(done).toBeHidden();
  expect(await gliding(page)).toEqual([]);
});

test("the part shows where it lands and the label says so, clear of the pointer", async ({
  page,
  request,
}) => {
  await makeTrips(page, request);
  const editor = page.locator("[data-arrange]");
  const label = page.locator("[data-drag-label]");
  const well = await placeAt(page, "under").boundingBox();
  if (!well) throw Error("Missing place");
  await carry(page, "outline.tags", "under");
  await expect(label).toHaveText("TagsUnder");
  await expect(placeAt(page, "under").locator('[data-row-part="outline.tags"]')).toBeVisible();
  const said = await label.boundingBox();
  expect(said?.x).toBeGreaterThan(well.x + well.width / 2);
  // The editor holds the pointer, so its cursor shows wherever the pointer goes.
  expect(
    await editor.evaluate((el) =>
      [...el.querySelectorAll<HTMLElement>("*")].some((e) => e.style.cursor === "grabbing"),
    ),
  ).toBe(true);
  await toPlace(page, "below");
  // Tags fit nowhere near there, so the closest place that takes them stays.
  await expect(label).toHaveText("TagsUnder");
  await toPlace(page, "out");
  await expect(label).toHaveText("Tagsoff the row");
  await expect(
    page.locator("[data-example]").locator('[data-row-part="outline.tags"]'),
  ).toHaveCount(0);
  // Away from the example row and the list nothing is meant.
  await page.mouse.move(640, 800);
  await expect(label).toHaveText("Tagsstays where it was");
  await expect(placeAt(page, "right").locator('[data-row-part="outline.tags"]')).toBeVisible();
  await page.mouse.up();
  await expect(label).toHaveCount(0);
  await expect(editor.getByRole("button", { name: "Undo" })).toBeDisabled();
});

test("arrow keys carry a part along the row, and back from the list off it", async ({
  page,
  request,
}) => {
  await makeTrips(page, request);
  const tags = partOf(page, "outline.tags");
  await tags.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(tags).toHaveAttribute("data-row-place", "after");
  await expect(tags).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(tags).toHaveAttribute("data-row-place", "right");
  const edited = placeAt(page, "out").getByRole("button", { name: "Last edited" });
  await edited.focus();
  await page.keyboard.press("ArrowRight");
  await expect(partOf(page, "outline.edited")).toHaveAttribute("data-row-place", "after");
  await expect(partOf(page, "outline.edited")).toBeFocused();
});

test("a part let go beside the editor stays where it was", async ({ page, request }) => {
  await makeTrips(page, request);
  const editor = page.locator("[data-arrange]");
  await editor.getByRole("button", { name: "Phone", exact: true }).click();
  const tags = page.locator('[data-outline-page] [data-row-part="outline.tags"]').first();
  for (const beside of [placeAt(page, "out"), page.locator("[data-example]")]) {
    await carry(page, "outline.tags", "after");
    await expect(tags).toHaveAttribute("data-row-place", "after");
    const box = await beside.boundingBox();
    if (!box) throw new Error("Missing box");
    await page.mouse.move(box.x - 60, box.y + box.height / 2, { steps: 3 });
    await expect(page.locator("[data-drag-label]")).toContainText("stays where it was");
    await page.mouse.up();
    await expect(tags).toHaveAttribute("data-row-place", "right");
    await expect(editor.getByRole("button", { name: "Undo" })).toBeDisabled();
  }
});

test("a part drawn elsewhere leaves its old place as wide as it is seen", async ({
  page,
  request,
}) => {
  await makeTrips(page, request);
  await carry(page, "outline.view", "after");
  await expect(partOf(page, "outline.view")).toHaveAttribute("data-row-place", "after");
  // Right has moved up into the room the part left in End.
  await toPlace(page, "right");
  await expect(page.locator("[data-drag-label]")).toHaveText("View optionsRight");
  await page.mouse.up();
  await expect
    .poll(() => namesIn(placeAt(page, "right").locator("[data-row-part]")))
    .toContain("View options");
});

test("a Reset that is refused is not announced and leaves Undo alone", async ({
  page,
  request,
  harness,
}) => {
  await makeTrips(page, request);
  const editor = page.locator("[data-arrange]");
  await editor.getByRole("button", { name: "Tags to arrange" }).click();
  await page.getByRole("option", { name: "Walk" }).click();
  await page.keyboard.press("Escape");
  await carry(page, "outline.tags", "after");
  await page.mouse.up();
  const reset = editor.getByRole("button", { name: "Reset" });
  await expect(reset).toBeVisible();
  const input = { id: "trip.tag", parts: ["values"], fields: ["sys.f.outline.layout"] };
  const locked = await request.post("/api/action", {
    data: { id: "node.lock", input },
    headers: { Origin: harness.url },
  });
  const receipt = await locked.json();
  expect(receipt.status, receipt.message).toBe("succeeded");
  const answer = page.waitForResponse((r) => r.url().endsWith("/api/action"));
  await reset.click();
  await answer;
  await expect(partOf(page, "outline.tags")).toHaveAttribute("data-row-place", "after");
  await expect(editor.getByText("Layout reset.")).toHaveCount(0);
  await expect(editor.getByRole("button", { name: "Undo" })).not.toBeFocused();
});

test("Reset goes back to the default in one Undo step, and is there only for a change @webkit", async ({
  page,
  request,
}) => {
  await makeTrips(page, request);
  const editor = page.locator("[data-arrange]");
  const reset = editor.getByRole("button", { name: "Reset" });
  const undo = editor.getByRole("button", { name: "Undo" });
  const tags = page.locator('[data-outline-page] [data-row-part="outline.tags"]').first();
  const gutter = placeAt(page, "rightGutter").locator("[data-row-part]");
  await expect(reset).toHaveCount(0);
  await carry(page, "outline.tags", "after");
  await page.mouse.up();
  await expect(undo).toBeEnabled();
  await carry(page, "outline.view", "rightGutter");
  await page.mouse.up();
  await expect.poll(() => namesIn(gutter)).toEqual(["View options"]);
  await expect(editor.locator("time", { hasText: "Last changed" })).toBeVisible();
  await reset.click();
  await expect(tags).toHaveAttribute("data-row-place", "right");
  await expect(gutter).toHaveCount(0);
  await expect(reset).toHaveCount(0);
  await expect(undo).toBeFocused();
  await undo.click();
  await expect(tags).toHaveAttribute("data-row-place", "after");
  await expect.poll(() => namesIn(gutter)).toEqual(["View options"]);
  await expect(reset).toBeVisible();
});

test("two tags take one move and one Undo, and each keeps a rule of its own", async ({
  page,
  request,
}) => {
  await makeTrips(page, request);
  await act(request, "tag.define", { id: "stop.tag", name: "Halt" });
  await act(request, "node.add", {
    id: "halt",
    text: "A halt",
    parent: "trips",
    tags: ["stop.tag"],
  });
  await act(request, "node.add", { id: "plain", text: "Plain", parent: "trips" });
  const editor = page.locator("[data-arrange]");
  const placeOn = (id: string) =>
    page.locator('[data-outline-page] [data-node-id="' + id + '"] [data-row-part="outline.tags"]');
  await expect(placeOn("halt")).toBeVisible();
  await editor.getByRole("button", { name: "Tags to arrange" }).click();
  const picker = page.getByRole("dialog", { name: "Tags to arrange" });
  await picker.getByRole("option", { name: "Walk" }).click();
  await picker.getByRole("option", { name: "Halt" }).click();
  await page.keyboard.press("Escape");
  await expect(editor.getByRole("button", { name: "#Walk, #Halt" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(editor.getByRole("status")).toContainText("Only rows tagged #Walk or #Halt change.");
  const plain = page.locator('[data-outline-page] [data-node-id="plain"] [data-row-line]').first();
  await expect(plain).toHaveCSS("opacity", "0.4");
  await carry(page, "outline.tags", "under");
  await page.mouse.up();
  const undo = editor.getByRole("button", { name: "Undo" });
  await expect(undo).toBeEnabled();
  await expect(placeOn("halt")).toHaveAttribute("data-row-place", "under");
  await expect(placeOn("trip0")).toHaveAttribute("data-row-place", "under");
  await expect(partOf(page, "outline.tags").locator("[data-row-difference]")).toBeVisible();
  const rules = async (id: string) => {
    const receipt = await (
      await request.post("/api/action", { data: { id: "node.get", input: { id } } })
    ).json();
    return JSON.stringify(receipt.output.node.props["sys.f.outline.layout"]);
  };
  // The page shows the move before it is saved.
  await expect.poll(() => rules("trip.tag")).toBeTruthy();
  await expect.poll(() => rules("stop.tag")).toBeTruthy();
  expect(await rules("trip.tag")).not.toBe(await rules("stop.tag"));
  // Only one of them is taken elsewhere: now they differ, and the editor says so.
  await editor.getByRole("button", { name: "#Walk, #Halt" }).click();
  await picker.getByRole("option", { name: "Walk" }).click();
  await page.keyboard.press("Escape");
  await carry(page, "outline.tags", "after");
  await page.mouse.up();
  await expect(placeOn("halt")).toHaveAttribute("data-row-place", "after");
  await expect(placeOn("trip0")).toHaveAttribute("data-row-place", "under");
  await editor.getByRole("button", { name: "#Halt" }).click();
  await picker.getByRole("option", { name: "Walk" }).click();
  await page.keyboard.press("Escape");
  await expect(editor.getByRole("status")).toContainText("These tags differ now.");
  await undo.click();
  await expect(placeOn("halt")).toHaveAttribute("data-row-place", "under");
  await undo.click();
  await expect(placeOn("halt")).toHaveAttribute("data-row-place", "right");
  await expect(placeOn("trip0")).toHaveAttribute("data-row-place", "right");
  await expect(undo).toBeDisabled();
});

test("a row's menu arranges every row or the rows with its tags", async ({ page, request }) => {
  await makeTrips(page, request);
  const editor = page.locator("[data-arrange]");
  await editor.getByRole("button", { name: "Done" }).click();
  const bullet = page.locator('[data-node-id="trip0"] .bullet-container').first();
  await bullet.click({ button: "right" });
  await page.getByRole("option", { name: "Arrange #Walk rows" }).click();
  await expect(editor.getByRole("button", { name: "#Walk" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await editor.getByRole("button", { name: "Done" }).click();
  await bullet.click({ button: "right" });
  await page.getByRole("option", { name: "Arrange rows", exact: true }).click();
  await expect(editor.getByRole("button", { name: "Every row" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

test("fields come with a picked tag or a search, not with the page", async ({ page, request }) => {
  await act(request, "field.define", { id: "fare", name: "Fare" });
  await makeTrips(page, request, ["fare"]);
  const off = placeAt(page, "out");
  await expect(off.getByRole("button", { name: "Last edited" })).toBeVisible();
  await expect(off.getByRole("button", { name: "Fare" })).toHaveCount(0);
  await off.getByRole("searchbox", { name: "Find a part or field" }).fill("fare");
  await expect(off.getByRole("button", { name: "Fare" })).toBeVisible();
  await expect(off.getByRole("button", { name: "Last edited" })).toHaveCount(0);
  await off.getByRole("searchbox").fill("");
  const editor = page.locator("[data-arrange]");
  await editor.getByRole("button", { name: "Tags to arrange" }).click();
  await page.getByRole("option", { name: "Walk" }).click();
  await page.keyboard.press("Escape");
  await expect(off.getByRole("button", { name: "Fare" })).toBeVisible();
});

test.describe("a finger", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  test("holds a part to carry it and saves as it lifts, whatever another finger does", async ({
    page,
    request,
  }) => {
    await makeTrips(page, request);
    const mode = page.locator("[data-arrange]");
    const tags = page.locator('[data-outline-page] [data-row-part="outline.tags"]').first();
    const undo = mode.getByRole("button", { name: "Undo", exact: true });
    const label = page.locator("[data-drag-label]");
    const finger = await Fingers.on(page);
    const start = await partOf(page, "outline.tags").boundingBox();
    if (!start) throw new Error("Missing tags");
    await finger.touch({ x: start.x + 8, y: start.y + 8 });
    await expect(label).toContainText("Tags");
    const under = await placeAt(page, "under").boundingBox();
    if (!under) throw new Error("Missing place");
    const held = { x: under.x + 30, y: under.y + 10 };
    await finger.touch(held);
    await expect(tags).toHaveAttribute("data-row-place", "under");
    await expect(undo).toBeDisabled();
    await finger.touch(held, { x: 12, y: 700 });
    await page.evaluate(() =>
      window.dispatchEvent(
        new PointerEvent("pointerup", { pointerType: "touch", pointerId: 700, isPrimary: false }),
      ),
    );
    await finger.touch(held);
    await page.evaluate(() => new Promise(requestAnimationFrame));
    await expect(undo).toBeDisabled();
    await expect(label).toBeVisible();
    await finger.lift();
    await expect(label).toHaveCount(0);
    await expect(undo).toBeEnabled();
    await expect(tags).toHaveAttribute("data-row-place", "under");
    await undo.tap();
    await expect(tags).toHaveAttribute("data-row-place", "right");
    await expect(undo).toBeDisabled();
  });
});

test("options open from the keyboard and give the focus back, and the page has no stop @webkit", async ({
  page,
  request,
}) => {
  await makeTrips(page, request);
  const tags = partOf(page, "outline.tags");
  await tags.focus();
  await page.keyboard.press("Enter");
  const options = page.locator("[data-layout-options]");
  await expect(options).toBeVisible();
  await expect(options.locator(":focus")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(options).toHaveCount(0);
  await expect(tags).toBeFocused();
  await expect(page.locator("[data-outline-page]")).toHaveAttribute("inert", "");
});

const height = async (of: Locator) => (await of.boundingBox())?.height;

async function act(request: APIRequestContext, id: string, input: Record<string, unknown>) {
  const receipt = await (await request.post("/api/action", { data: { id, input } })).json();
  expect(receipt.status, receipt.message).toBe("succeeded");
}

async function makeTrips(page: Page, request: APIRequestContext, fields: string[] = []) {
  for (const [id, input] of [
    ["tag.define", { id: "trip.tag", name: "Walk", fields }],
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
  await expect(page.locator("[data-example]")).toBeVisible();
}

test("Last edited goes from off the row to the right gutter, outside the row @webkit", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1360, height: 900 });
  await makeTrips(page, request);
  const rows = page.locator("[data-outline-page] [data-row-line]");
  const tops = () => rows.evaluateAll((items) => items.map((el) => el.getBoundingClientRect().top));
  const original = await tops();
  await carry(page, "outline.edited", "rightGutter");
  const placed = rows.locator('[data-row-part="outline.edited"][data-row-place="rightGutter"]');
  await expect(placed).toHaveCount(original.length);
  await page.mouse.up();
  await expect(
    placeAt(page, "out").getByRole("button", { name: "Last edited", exact: true }),
  ).toHaveCount(0);
  await glided(page);
  expect(await tops()).toEqual(original);
  const row = await rows.first().boundingBox();
  const date = await placed.first().boundingBox();
  if (!row || !date) throw Error("Missing row");
  expect(date.x).toBeGreaterThanOrEqual(row.x + row.width);
  // It waits for the pointer, so while arranging it shows faint.
  const opacity = await placed.last().evaluate((el) => Number(getComputedStyle(el).opacity));
  expect(opacity).toBeGreaterThan(0);
  expect(opacity).toBeLessThan(1);
  await page.getByRole("button", { name: "Done" }).click();
  await page.mouse.move(5, 5);
  const time = rows.last().locator('[data-reveal="node"]:has(time)');
  await expect(time).toHaveCSS("opacity", "0");
  await rows.last().hover();
  await expect(time).toHaveCSS("opacity", "1");
  // With no room beside the row, it is the last thing on it.
  await page.setViewportSize({ width: 390, height: 844 });
  const [narrow, inside] = [await rows.first().boundingBox(), await placedOn(page).boundingBox()];
  if (!narrow || !inside) throw Error("Missing row");
  expect(inside.x + inside.width).toBeLessThanOrEqual(narrow.x + narrow.width + 1);
});

const placedOn = (page: Page) => page.locator("[data-right-gutter]").first();

test("a description after the words is one line, cut where the row ends @webkit", async ({
  page,
  request,
}) => {
  await makeTrips(page, request);
  const text = "Take the high path past the lighthouse. ".repeat(6).trim();
  const tag = { id: "tag.define", input: { id: "coast.tag", name: "Coast" } };
  const defined = await (await request.post("/api/action", { data: tag })).json();
  expect(defined.status, defined.message).toBe("succeeded");
  const input = {
    id: "described",
    text: "Described",
    parent: "trips",
    tags: ["trip.tag", "coast.tag"],
    props: [{ field: "sys.f.description", value: { t: "str", v: text } }],
  };
  const receipt = await (
    await request.post("/api/action", { data: { id: "node.add", input } })
  ).json();
  expect(receipt.status, receipt.message).toBe("succeeded");
  const row = page
    .locator('[data-outline-page] [data-node-id="described"] [data-row-line]')
    .first();
  const plain = page.locator('[data-outline-page] [data-node-id="trip0"] [data-row-line]').first();
  await expect(row).toBeVisible();
  await carry(page, "outline.description", "after");
  await page.mouse.up();
  await page.getByRole("button", { name: "Done" }).click();
  const description = row.locator(".kb-description");
  await expect(description).toHaveAttribute("title", text);
  await expect.poll(() => height(row)).toBe(await height(plain));
  const cut = description.locator(".kb-text");
  expect(await cut.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  const [end, chip] = [
    await description.boundingBox(),
    await row.locator("[data-tag-chip]").first().boundingBox(),
  ];
  if (!end || !chip) throw Error("Missing part");
  expect(end.x + end.width).toBeLessThanOrEqual(chip.x);
  // A tag before it takes its own width, and the description still keeps to the line.
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("combobox", { name: "Search and open" }).fill("row layout");
  await page.getByRole("option", { name: /Arrange rows/ }).click();
  await carry(page, "outline.tags", "after");
  await page.mouse.up();
  await page.getByRole("button", { name: "Done" }).click();
  await expect(row.locator(".kb-text-after [data-tag-chip]")).toHaveCount(2);
  await expect.poll(() => height(row)).toBe(await height(plain));
  expect(await cut.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  // To write in it, all of it opens.
  await description.locator("[data-value-slot]").click();
  await expect.poll(async () => (await description.boundingBox())?.height).toBeGreaterThan(40);
});

test.describe("on a wide screen", () => {
  test.use({ viewport: { width: 1360, height: 900 } });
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
    await expect(page.locator("[data-example]")).toBeVisible();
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
    await carry(page, "outline.count", "after");
    await expect(
      rows.locator('[data-row-part="outline.count"][data-row-place="after"]'),
    ).toBeVisible();
    expect(await tops()).toEqual(start);
    await page.keyboard.press("Escape");
    await page.mouse.up();
    expect(await tops()).toEqual(start);
  });
});

test("a field is arranged from the switch, from its part and from a row's menu", async ({
  page,
  request,
  harness,
}) => {
  await act(request, "field.define", { id: "fare", name: "Fare" });
  await act(request, "field.define", { id: "seat", name: "Seat" });
  await act(request, "field.define", { id: "gate", name: "Gate" });
  await makeTrips(page, request, ["fare"]);
  await act(request, "node.update", {
    id: "trip1",
    setProps: ["seat", "gate"].map((field) => ({ field, value: { t: "str", v: "12A" } })),
  });
  // One no one may write is offered nowhere.
  const lock = { id: "gate", parts: ["node", "fields", "values"] };
  await request.post("/api/action", {
    data: { id: "node.lock", input: lock },
    headers: { Origin: harness.url },
  });
  const editor = page.locator("[data-arrange]");
  const scope = editor.getByRole("group", { name: "What to arrange" });
  const on = (name: string) => scope.getByRole("button", { name, pressed: true });

  await scope.getByRole("button", { name: "Field to arrange" }).click();
  await expect(page.getByRole("option")).toHaveText(["Fare", "Seat"]);
  await page.getByRole("searchbox", { name: "Find a field" }).fill("sea");
  await page.keyboard.press("Enter");
  await expect(on("Seat")).toBeFocused();
  await expect(editor.getByText("On its own line")).toBeVisible();
  await expect(placeAt(page, "out")).toContainText("Drag a part here to leave it out.");
  await scope.getByRole("button", { name: "Tags to arrange" }).click();
  await page.getByRole("option", { name: "Walk" }).click();
  await page.keyboard.press("Escape");
  await expect(on("#Walk")).toBeVisible();
  await expect(scope.getByRole("button", { pressed: true })).toHaveCount(1);

  await placeAt(page, "out").getByRole("button", { name: "Fare" }).click();
  await page.getByRole("button", { name: "Arrange Fare itself" }).click();
  await expect(on("Fare")).toBeVisible();
  await scope.getByRole("button", { name: "Every row" }).click();
  await expect(on("Every row")).toBeVisible();
  await editor.getByRole("button", { name: "Done" }).click();

  const bullet = page.locator('[data-node-id="trip0"] .bullet-container').first();
  await bullet.click({ button: "right" });
  await page.getByRole("option", { name: "Arrange Fare" }).click();
  await expect(on("Fare")).toBeVisible();
  await editor.getByRole("button", { name: "Done" }).click();
  // A row with more than one asks which.
  await page.locator('[data-node-id="trip1"] .bullet-container').first().click({ button: "right" });
  await page.getByRole("option", { name: "Arrange a field…" }).click();
  await expect(page.getByRole("option")).toHaveText(["Fare", "Seat"]);
  await page.getByRole("option", { name: "Seat" }).click();
  await expect(on("Seat")).toBeVisible();
});

test("the switch says what Undo and Redo change, and one of its lists is open at a time", async ({
  page,
  request,
}) => {
  await act(request, "field.define", { id: "fare", name: "Fare" });
  await makeTrips(page, request, ["fare"]);
  const editor = page.locator("[data-arrange]");
  const scope = editor.getByRole("group", { name: "What to arrange" });
  const on = (name: string) => scope.getByRole("button", { name, pressed: true });

  await scope.getByRole("button", { name: "Tags to arrange" }).press("Enter");
  await page.getByRole("option", { name: "Walk" }).click();
  await scope.getByRole("button", { name: "Field to arrange" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await expect(page.getByRole("dialog", { name: "Field to arrange" })).toBeVisible();
  await page.keyboard.press("Escape");

  // Not drawn for this tag, so not in the menu of a row with it either.
  await placeAt(page, "out").getByRole("button", { name: "Fare" }).click();
  await page.getByRole("combobox", { name: "Show field" }).selectOption({ label: "never" });
  await page.getByRole("button", { name: "Arrange Fare itself" }).click();
  await expect(on("Fare")).toBeVisible();
  await editor.getByRole("button", { name: "On the row" }).click();
  const undo = editor.getByRole("button", { name: "Undo", exact: true });
  await undo.click();
  await expect(on("Fare")).toBeVisible();
  await undo.click();
  await expect(on("#Walk")).toBeVisible();
  await expect(undo).toBeDisabled();
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(on("Fare")).toBeVisible();
  await editor.getByRole("button", { name: "Done" }).click();
  await page.locator('[data-node-id="trip0"] .bullet-container').first().click({ button: "right" });
  await expect(page.getByRole("option", { name: "Arrange #Walk rows" })).toBeVisible();
  await expect(page.getByRole("option", { name: "Arrange Fare" })).toHaveCount(0);
});

test("the switch follows a step that was taken, to what was arranged as it was made", async ({
  page,
  request,
  harness,
}) => {
  await act(request, "field.define", { id: "fare", name: "Fare" });
  await makeTrips(page, request, ["fare"]);
  const editor = page.locator("[data-arrange]");
  const scope = editor.getByRole("group", { name: "What to arrange" });
  const on = (name: string) => scope.getByRole("button", { name, pressed: true });
  const undo = editor.getByRole("button", { name: "Undo", exact: true });
  await scope.getByRole("button", { name: "Tags to arrange" }).click();
  await page.getByRole("option", { name: "Walk" }).click();
  await page.keyboard.press("Escape");

  // Switched in the same moment as the choice, before it is written.
  await placeAt(page, "out").getByRole("button", { name: "Fare" }).click();
  await page.getByRole("combobox", { name: "Show field" }).evaluate((select: HTMLSelectElement) => {
    select.value = "sys.show.never";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    const switched = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Arrange Fare itself",
    );
    switched?.click();
  });
  await expect(on("Fare")).toBeVisible();
  await undo.click();
  await expect(on("#Walk")).toBeVisible();

  // An answer that comes once the person has gone on leaves them where they are.
  await carry(page, "outline.tags", "after");
  await page.mouse.up();
  await scope.getByRole("button", { name: "Field to arrange" }).click();
  await page.getByRole("option", { name: "Fare" }).click();
  await expect(on("Fare")).toBeVisible();
  const answer = Promise.withResolvers<void>();
  await page.route("**/api/action", async (route) => {
    const response = await route.fetch();
    await answer.promise;
    await route.fulfill({ response });
  });
  await undo.click();
  await editor.getByRole("button", { name: "Name", exact: true }).hover({ timeout: 5000 });
  await page.mouse.down();
  await toPlace(page, "end");
  answer.resolve();
  await page.unrouteAll({ behavior: "wait" });
  await page.mouse.up();
  await expect(on("Fare")).toBeVisible();
  await undo.click();
  await scope.getByRole("button", { name: "Tags to arrange" }).click();
  await page.getByRole("option", { name: "Walk" }).click();
  await page.keyboard.press("Escape");
  await expect(partOf(page, "outline.tags")).not.toHaveAttribute("data-row-place", "after");

  // Nor does it reach into the editor opened next.
  await carry(page, "outline.tags", "after");
  await page.mouse.up();
  const late = Promise.withResolvers<void>();
  await expect(partOf(page, "outline.tags")).toHaveAttribute("data-row-place", "after");
  await page.waitForLoadState("networkidle");
  await page.route("**/api/action", async (route) => {
    const response = await route.fetch();
    await late.promise;
    await route.fulfill({ response });
  });
  await undo.click();
  await editor.getByRole("button", { name: "Done" }).click();
  await openArrange(page);
  await expect(on("Every row")).toBeVisible();
  late.resolve();
  await page.unrouteAll({ behavior: "wait" });
  await expect(on("Every row")).toBeVisible();
  await scope.getByRole("button", { name: "Tags to arrange" }).click();
  await page.getByRole("option", { name: "Walk" }).click();
  await page.keyboard.press("Escape");

  // A press in the same moment as Undo is a newer one too, before anything is written.
  await carry(page, "outline.tags", "after");
  await page.mouse.up();
  await scope.getByRole("button", { name: "Field to arrange" }).click();
  await page.getByRole("option", { name: "Fare" }).click();
  await expect(on("Fare")).toBeVisible();
  await editor.evaluate((el) => {
    for (const name of ["Undo", "Every row"]) {
      const button = [...el.querySelectorAll("button")].find((b) => b.textContent === name);
      button?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, isPrimary: true }));
      button?.click();
    }
  });
  await expect(on("Every row")).toBeVisible();
  await page.waitForLoadState("networkidle");
  await expect(on("Every row")).toBeVisible();
  await scope.getByRole("button", { name: "Tags to arrange" }).click();
  await page.getByRole("option", { name: "Walk" }).click();
  await page.keyboard.press("Escape");

  // A step that is refused changes nothing, so the switch stays.
  await carry(page, "outline.tags", "after");
  await page.mouse.up();
  await expect(partOf(page, "outline.tags")).toHaveAttribute("data-row-place", "after");
  await scope.getByRole("button", { name: "Field to arrange" }).click();
  await page.getByRole("option", { name: "Fare" }).click();
  await expect(on("Fare")).toBeVisible();
  const input = { id: "trip.tag", parts: ["values"], fields: ["sys.f.outline.layout"] };
  const locked = await request.post("/api/action", {
    data: { id: "node.lock", input },
    headers: { Origin: harness.url },
  });
  expect((await locked.json()).status).toBe("succeeded");
  await undo.click();
  await expect(page.getByText(/Could not undo/)).toBeVisible();
  await expect(on("Fare")).toBeVisible();

  // Nor does a page of a tag that is locked open the editor on it.
  await editor.getByRole("button", { name: "Done" }).click();
  await page.goto("/node/trip.tag");
  await expect(page.locator("[data-node-row]").first()).toBeVisible();
  await openArrange(page);
  await expect(on("Every row")).toBeVisible();
});
