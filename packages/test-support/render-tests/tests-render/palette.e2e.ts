// Deliberately .e2e.ts: Bun's recursive unit-test discovery must not load it.
//
// These drive the real palette against a real store. The lesson from i13's
// dead graph toolbar is that a command can render, read correctly, and pass
// every unit assertion while its effect never lands — so the only assertion
// worth making about a new gesture is that invoking it changed the document.
import type { APIRequestContext, Page } from "playwright/test";
import { expect, settledBox, test } from "./harness-test.ts";

// The fixture leaves sit collapsed under this root, so these two are the rows
// reliably on screen at "/". Every test writes to its own store (the
// `harness` fixture), so no promotion here can reach another test.
const ROOT = "render.fixture.root";
const PERSPECTIVE = "lens.all-mentions";

async function openPaletteOn(page: Page, nodeId: string) {
  await page.locator(`[data-node-id="${nodeId}"] .node-content`).first().click();
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog");
  await expect(palette).toBeVisible();
  return palette;
}

async function runCommand(page: Page, nodeId: string, label: string) {
  const palette = await openPaletteOn(page, nodeId);
  await page.keyboard.type(label);
  await expect(palette.getByRole("option", { name: label, exact: true })).toBeVisible();
  await page.keyboard.press("Enter");
  return palette;
}

test("⌘K's typed words start on the column of the names under them", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(`[data-node-id="${ROOT}"]`).first()).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  const input = page.getByRole("combobox", { name: "Search and open" });
  await input.fill("render");
  const named = page.getByRole("dialog").getByRole("option").first();
  await expect(named).toBeVisible();
  const words = await settledBox(input);
  const name = await named.evaluate((row) => {
    const text = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    const node = text.nextNode();
    if (node === null) throw new Error("the row names nothing");
    range.selectNodeContents(node);
    return range.getBoundingClientRect().left;
  });
  expect(Math.abs(words.x - name)).toBeLessThanOrEqual(1);
});

test("Make supertag promotes the node and takes the user to its schema", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(`[data-node-id="${ROOT}"]`).first()).toBeVisible();
  // Not schema yet: no template anywhere.
  await expect(page.locator('[data-node-section="tags.template"]')).toHaveCount(0);

  await runCommand(page, ROOT, "Make supertag");

  // The field template it now owns is reachable — hanging fields off a tag is
  // the entire reason to promote something.
  await expect(
    page
      .locator('[data-node-section="tags.template"]')
      .getByRole("button", { name: "Type a row, or > for a field" }),
  ).toBeVisible();

  // A tag is a node like any other: back home, its row is where it was.
  await page.goto("/");
  await expect(page.locator(`[data-node-id="${ROOT}"]`).first()).toBeVisible();
});

test("Add field names a new field and gives the node an editable row for it", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(`[data-node-id="${PERSPECTIVE}"]`).first()).toBeVisible();

  await runCommand(page, PERSPECTIVE, "Add field");
  // Same picker as add-tag: no match means offer to mint one from what was typed.
  await page.keyboard.type("priority");
  await expect(
    page.getByRole("dialog").getByRole("option", {
      name: 'Create field "priority"',
    }),
  ).toBeVisible();
  await page.keyboard.press("Enter");

  const row = page
    .locator('[data-fields-for] [data-field-row="true"]')
    .filter({ hasText: "priority" })
    .first();
  await expect(row).toBeVisible();

  // Two values, one label. The old shape rendered a whole labelled row per
  // value, so a field with two values said "priority" twice.
  // A text slot only becomes contenteditable once clicked, so click the slot.
  await row.locator("[data-editable-text]").first().click();
  await page.keyboard.type("high");
  await page.keyboard.press("Enter");
  await expect(row.locator('[data-field-value="true"]')).toHaveCount(1);
  await expect(row.locator('[data-field-value="true"]')).toHaveText("high");

  // Enter on a value leaves an empty input focused ("Enter to add another"),
  // so the second value is typed straight into it.
  await page.keyboard.type("later");
  await page.keyboard.press("Enter");

  await expect(row.locator('[data-field-value="true"]')).toHaveCount(2);
  await expect(row.locator("[data-field-values]")).toHaveCount(1);
});

test("global search finds nodes on a freshly loaded store", async ({ page }) => {
  // The harness server has just opened its store and nothing has mutated it, so
  // its rev is 0 — the exact condition under which the palette used to cache an
  // empty index (built before hydration) and never rebuild, leaving ⌘K matching
  // nothing at all until the first edit.
  await page.goto("/");
  await expect(page.locator(`[data-node-id="${PERSPECTIVE}"]`).first()).toBeVisible();

  await page.keyboard.press("ControlOrMeta+k");
  const search = page.getByRole("dialog", { name: "Search and open" });
  await expect(search).toBeVisible();
  await page.keyboard.type("Fixture");

  await expect(search.getByRole("option", { name: /Fixture/ }).first()).toBeVisible();
  await expect(search).not.toContainText("No node has");
});

/** Run kb action `id` over the API, and answer its output. */
async function invoke<T>(request: APIRequestContext, id: string, input: unknown): Promise<T> {
  const response = await request.post("/api/action", { data: { id, input } });
  const receipt = (await response.json()) as { status: string; message?: string; output?: T };
  expect(receipt.status, receipt.message).toBe("succeeded");
  if (receipt.output === undefined) throw new Error(`${id} answered nothing`);
  return receipt.output;
}

/** A new last child of `parent`, by its text. */
async function add(request: APIRequestContext, text: string, parent: string): Promise<string> {
  return (await invoke<{ id: string }>(request, "node.add", { text, parent })).id;
}

test("⌘K on an open node, a name typed and Enter twice opens the other node", async ({
  page,
  request,
}) => {
  const from = await add(request, "Where the person stands", ROOT);
  const to = await add(request, "Quarterly review of the shelves", ROOT);
  await page.goto(`/node/${from}`);
  // The page's title is the row ⌘K opens the node menu at.
  await page.locator("[data-zoom-title]").click();
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+k");
  const menu = page.getByRole("dialog", { name: "Node commands" });
  await expect(menu).toBeVisible();
  await page.keyboard.type("quarterly shelves");
  await expect(menu.getByRole("option")).toHaveText(["Search everything for “quarterly shelves”"]);
  await page.keyboard.press("Enter");
  const search = page.getByRole("dialog", { name: "Search and open" });
  await expect(search.getByRole("option").first()).toHaveAttribute("data-picker-id", to);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/node/${to}$`, "u"));
});

test("the node menu and ⌘K's search give the caret back where it was", async ({
  page,
  request,
}) => {
  const from = await add(request, "Where the person writes", ROOT);
  const id = await add(request, "written here", from);
  await page.goto(`/node/${from}`);
  const row = page.locator(`#kb-main [data-node-id="${id}"]`);
  const menu = page.getByRole("dialog", { name: "Node commands" });
  const search = page.getByRole("dialog", { name: "Search and open" });
  const palette = () => page.keyboard.press("ControlOrMeta+k");
  const opened = [
    { by: palette, shows: menu },
    { by: () => row.locator(".bullet-container").click({ button: "right" }), shows: menu },
    {
      by: async () => {
        await palette();
        await expect(menu).toBeVisible();
        await palette();
      },
      shows: search,
    },
  ];
  await row.locator(".kb-text").click();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  for (const { by, shows } of opened) {
    await by();
    await expect(shows).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(shows).toHaveCount(0);
    await page.keyboard.type("+");
  }
  await expect(row.locator(".kb-text")).toHaveText("w+++ritten here");
});

test("⌘K searches from a page that does not show the row last selected", async ({ page }) => {
  await page.goto("/");
  await page.locator(`[data-node-id="${ROOT}"] .node-content`).first().click();
  await expect(page.locator(`[data-node-id="${ROOT}"][data-active="true"]`)).toBeVisible();
  await page.getByRole("button", { name: "Graph", exact: true }).click();
  await expect(page).toHaveURL(/\/graph/u);
  await expect(page.locator(`[data-node-id="${ROOT}"]`)).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.getByRole("dialog", { name: "Search and open" })).toBeVisible();
});

test("⌘K searches after Back left the page the node menu was open on", async ({ page }) => {
  await page.goto("/graph");
  await expect(page).toHaveURL(/\/graph/u);
  await page.getByRole("button", { name: "Home", exact: true }).click();
  await openPaletteOn(page, ROOT);
  await page.goBack();
  await expect(page).toHaveURL(/\/graph/u);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+k");
  const search = page.getByRole("dialog", { name: "Search and open" });
  await expect(search).toBeVisible();
  // And again closes it.
  await page.keyboard.press("ControlOrMeta+k");
  await expect(search).toHaveCount(0);
});

test("a press beside ⌘K's field leaves the keys with it", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(`[data-node-id="${ROOT}"]`).first()).toBeVisible();
  await page.getByRole("button", { name: "Open search palette" }).click();
  const palette = page.getByRole("dialog", { name: "Search and open" });
  const field = palette.getByRole("combobox");
  const box = await settledBox(field);

  await page.mouse.click(box.x + box.width / 2, box.y - 6);
  await page.keyboard.type("render");
  await expect(field).toHaveValue("render");
  await page.keyboard.press("Escape");
  await expect(palette).toHaveCount(0);
});

test("a mouse at rest under ⌘K leaves the best match highlighted, and one that moves takes it", async ({
  page,
  request,
}) => {
  const best = await add(request, "Shelf", ROOT);
  for (const place of ["kitchen", "hall", "attic"])
    await add(request, `Shelf in the ${place}`, ROOT);
  await page.goto("/");
  await page.getByRole("button", { name: "Open search palette" }).click();
  const search = page.getByRole("dialog", { name: "Search and open" });
  const rows = search.getByRole("option");
  await page.keyboard.type("shel");
  await expect(rows.nth(3)).toBeVisible();
  const third = await settledBox(rows.nth(2));
  await page.keyboard.press("Escape");
  await expect(search).toHaveCount(0);
  await page.mouse.move(third.x + 60, third.y + third.height / 2);
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("shelf");
  const active = search.locator('[role="option"][aria-selected="true"]');
  await expect(rows.nth(3)).toBeVisible();
  await expect(active).toHaveAttribute("data-picker-id", best);
  await page.mouse.move(third.x + 80, third.y + third.height / 2);
  await expect(rows.nth(2)).toHaveAttribute("aria-selected", "true");
});

for (const width of [1280, 520, 390]) {
  test(`${width}px wide, ⌘K says what each node is and where it lives`, async ({
    page,
    request,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    const kitchen = await add(request, "Kitchen plans", ROOT);
    const garden = await add(request, "Garden plans", ROOT);
    const ids = [
      await add(request, "Measure the shelf", kitchen),
      await add(request, "Measure the shelf", garden),
    ];
    await page.goto("/");
    await page.getByRole("button", { name: "Open search palette" }).click();
    const search = page.getByRole("dialog", { name: "Search and open" });
    await page.keyboard.type("shelf measure");
    const rows = ids.map((id) => search.locator(`[data-picker-id="${id}"]`));
    await expect
      .poll(async () =>
        (
          await Promise.all(rows.map((row) => row.locator("[data-picker-note]").textContent()))
        ).toSorted((a, b) => String(a).localeCompare(String(b))),
      )
      .toEqual(["Garden plans", "Kitchen plans"]);
    for (const [i, row] of rows.entries()) {
      await expect(row).not.toContainText(ids[i] ?? "");
      const [whole, name] = await Promise.all([
        row.boundingBox(),
        row.getByTitle("Measure the shelf").boundingBox(),
      ]);
      expect(name?.width).toBeGreaterThanOrEqual((whole?.width ?? Infinity) / 2);
    }
  });
}
