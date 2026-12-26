// Deliberately .e2e.ts: Bun's recursive unit-test discovery must not load it.
//
// A frame's view settings in a real page: a board asks for its group field
// and is grouped from the settings popover, a table's fields are removed and
// added there, and its page size is chosen, each written to the frame's view
// node and read back by the view. Screenshots of the popover over a board
// and over a table are written beside the run.
import { FIELD_TYPE_OPTION_IDS } from "@kb/model";
import type { APIRequestContext, Locator, Page } from "playwright/test";
import { expect, pressQuiet, settledBox, test } from "./harness-test.ts";

const ROOT = "render.fixture.root";
const FRAME = "vs.frame";

const ref = (v: string) => ({ t: "ref", v });

/** Wait out the page's transitions, so a screenshot shows it settled. */
const settled = (page: Page) =>
  page.waitForFunction(() =>
    document.getAnimations().every((animation) => animation.playState !== "running"),
  );

/** Where the first words inside `box` start, in px from the window's left edge. */
const wordsAt = (box: Locator) =>
  box.evaluate((element) => {
    const words = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, (node) =>
      /\S/u.test(node.textContent ?? "") ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP,
    );
    const range = document.createRange();
    range.selectNodeContents(words.nextNode() ?? element);
    return range.getBoundingClientRect().left;
  });

/** Open the page of `FRAME`, a node made with `props`, and answer its toolbar. */
async function barOf(page: Page, request: APIRequestContext, props: readonly object[] = []) {
  await request.post("/api/action", {
    data: { id: "node.add", input: { id: FRAME, text: "Reading notes", parent: ROOT, props } },
  });
  await page.goto(`/node/${FRAME}`);
  return page.locator(`[data-view-toolbar][data-frame-id="${FRAME}"]`);
}

/** Each button of `toolbar` takes a finger, and those named are in sight whole. */
async function inReach(toolbar: Locator, ...names: readonly string[]) {
  await expect(toolbar).toBeVisible();
  for (const button of await toolbar.getByRole("button").all()) {
    expect((await settledBox(button)).width).toBeGreaterThanOrEqual(44);
  }
  for (const name of names) {
    const button = toolbar.getByRole("button", { name, exact: true });
    await expect(button).toBeInViewport({ ratio: 1 });
  }
}

/** Open the slot named `name` and take the candidate labelled `label`. */
async function pick(scope: Locator, page: Page, name: string, label: string) {
  await scope.locator(`[data-qb-slot="${name}"]`).click();
  await page.keyboard.type(label);
  await expect(
    page
      .locator('[role="option"]')
      .filter({ hasText: new RegExp(`^\\s*${label}\\s*$`) })
      .first(),
  ).toBeVisible();
  await page.keyboard.press("Enter");
}

test("a frame's group, fields and page size are set from its view settings", async ({
  page,
  request,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const action = async (id: string, input: Record<string, unknown>) => {
    const response = await request.post("/api/action", { data: { id, input } });
    const receipt = await response.json();
    expect(receipt.status, JSON.stringify(receipt)).toBe("succeeded");
    return receipt;
  };

  for (const [id, text, type] of [
    ["vs.f.status", "status", FIELD_TYPE_OPTION_IDS.ref],
    ["vs.f.owner", "owner", FIELD_TYPE_OPTION_IDS.text],
  ] as const) {
    await action("node.add", {
      id,
      text,
      parent: ROOT,
      props: [
        { field: "sys.f.type", value: ref("sys.field") },
        { field: "sys.f.fieldType", value: ref(type) },
      ],
    });
  }
  for (const [id, text] of [
    ["vs.s.doing", "Doing"],
    ["vs.s.done", "Done"],
  ] as const) {
    await action("node.add", { id, text, parent: "vs.f.status" });
  }
  await action("node.add", {
    id: "vs.t.task",
    text: "task",
    parent: ROOT,
    props: [
      { field: "sys.f.type", value: ref("sys.tag") },
      { field: "sys.f.fields", value: ref("vs.f.status") },
    ],
  });
  await action("node.add", { id: FRAME, text: "Sprint", parent: ROOT, position: 0 });
  for (const [id, text, status] of [
    ["vs.n.a", "Write the spec", "vs.s.done"],
    ["vs.n.b", "Build the popover", "vs.s.doing"],
    ["vs.n.c", "Take screenshots", "vs.s.doing"],
  ] as const) {
    await action("node.add", {
      id,
      text,
      parent: FRAME,
      props: [
        { field: "sys.f.type", value: ref("vs.t.task") },
        { field: "vs.f.status", value: ref(status) },
        { field: "vs.f.owner", value: { t: "str", v: "kb" } },
      ],
    });
  }

  await page.goto(`/node/${FRAME}`);
  const toolbar = page.locator(`[data-view-toolbar][data-frame-id="${FRAME}"]`).first();
  const gear = page.locator(`[data-view-toolbar-gear][data-frame-id="${FRAME}"]`).first();
  // The zoomed header tucks the toolbar behind a gear until it is opened.
  await expect(toolbar.or(gear)).toBeVisible();
  if (await gear.isVisible()) await pressQuiet(gear);
  await toolbar.locator('[data-mode-button="board"]').click();

  // A board with no group field lays its rows out as lanes; the popover groups it.
  const board = page.locator(`[data-board-cards-view][data-frame-id="${FRAME}"]`).first();
  await expect(board).toHaveAttribute("data-lanes", "true");
  await toolbar.locator('[data-view-settings-button="true"]').click();
  const popover = page.getByTestId("view-settings-popover");
  const sections = popover.locator(`[data-view-settings-sections="${FRAME}"]`);
  await expect(sections).toBeVisible();
  // A board declares a group field and fields, and no page size.
  await expect(sections.locator('[data-qb-slot="page size"]')).toHaveCount(0);
  await pick(sections, page, "group by", "status");
  await expect(board).not.toHaveAttribute("data-lanes", "true");
  await expect(sections.locator('[data-qb-slot="group by"]')).toHaveAttribute(
    "aria-label",
    "group by: status",
  );
  await expect(page.getByText("Doing", { exact: true }).first()).toBeVisible();
  // Every setting's name is drawn whole.
  const cut = await popover
    .locator("[data-field-name] > span")
    .evaluateAll((names) =>
      names.filter((name) => name.scrollWidth > name.clientWidth).map((name) => name.textContent),
    );
  expect(cut).toEqual([]);
  await settled(page);
  await page.screenshot({ path: testInfo.outputPath("view-settings-board.png") });
  await page.keyboard.press("Escape");
  await page.mouse.click(1200, 880);

  // A table: its fields and page size.
  await expect(toolbar.or(gear)).toBeVisible();
  if (await gear.isVisible()) await pressQuiet(gear);
  await toolbar.locator('[data-mode-button="table"]').click();
  await toolbar.locator('[data-view-settings-button="true"]').click();
  await expect(sections).toBeVisible();
  const columns = sections.locator(`[data-view-columns="${FRAME}"]`);
  // Naming none, the table shows the fields the rows' tags declare.
  await expect(columns.locator("[data-view-column]")).toHaveCount(1);
  await pick(sections, page, "add field", "owner");
  await expect(columns.locator("[data-view-column]")).toHaveCount(2);
  await expect(
    page.locator("th, [role='columnheader']").filter({ hasText: "owner" }).first(),
  ).toBeVisible();
  // A head's name starts where the words of its column's cells start.
  const table = page.locator(`[data-table-view][data-frame-id="${FRAME}"]`);
  const row = table.locator('tr[data-node-id="vs.n.a"]');
  for (const [head, cell] of [
    ["Name", row.locator(".kb-text-row").first()],
    ["owner", row.locator('[data-field="vs.f.owner"]')],
  ] as const) {
    const named = await wordsAt(table.locator("th").filter({ hasText: head }));
    expect(Math.abs(named - (await wordsAt(cell))), head).toBeLessThan(1);
  }
  await columns.getByRole("button", { name: "Remove field status" }).click();
  await expect(columns.locator("[data-view-column]")).toHaveCount(1);
  await expect(columns.locator('[data-view-column="vs.f.owner"]')).toBeVisible();
  // The last field shown is not removable: naming none would show the tags' fields again.
  await expect(columns.getByRole("button", { name: /^Remove field/ })).toHaveCount(0);
  await pick(sections, page, "page size", "10 rows");
  await expect(sections.locator('[data-qb-slot="page size"]')).toHaveAttribute(
    "aria-label",
    "page size: 10 rows",
  );
  await settled(page);
  await page.screenshot({ path: testInfo.outputPath("view-settings-table.png") });
  await popover.screenshot({ path: testInfo.outputPath("view-settings-popover.png") });

  // A table wider than its window fades where it goes on, and one that fits does not.
  await page.keyboard.press("Escape");
  await expect(table).not.toHaveAttribute("data-more-end", "");
  await page.setViewportSize({ width: 320, height: 780 });
  await expect(table).toHaveAttribute("data-more-end", "");
  expect(await table.evaluate((el) => getComputedStyle(el).maskImage)).toContain("gradient");

  // Each choice is the frame's view node's: read back from the store.
  const response = await request.post("/api/action", {
    data: { id: "node.get", input: { id: FRAME, depth: 1 } },
  });
  const stored = JSON.stringify(await response.json());
  expect(stored).toContain("vs.f.owner");
  expect(errors).toEqual([]);
});

test.describe("in a narrow pane", () => {
  test.use({ viewport: { width: 360, height: 780 } });

  test("a page head's view toolbar stays one row of glyphs, its settings in reach", async ({
    page,
    request,
  }) => {
    const response = await request.post("/api/action", {
      data: {
        id: "node.add",
        input: { id: FRAME, text: "Reading notes", parent: ROOT, position: 0 },
      },
    });
    expect((await response.json()).status).toBe("succeeded");
    await page.goto(`/node/${FRAME}`);
    const toolbar = page.locator(`[data-view-toolbar][data-frame-id="${FRAME}"]`).first();
    const gear = page.locator(`[data-view-toolbar-gear][data-frame-id="${FRAME}"]`).first();
    await expect(toolbar.or(gear)).toBeVisible();
    if (await gear.isVisible()) await pressQuiet(gear);
    await toolbar.locator('[data-mode-button="table"]').click();

    const title = await settledBox(page.locator('[data-zoom-title="true"]').first());
    const settings = await settledBox(toolbar.locator('[data-view-settings-button="true"]'));
    const bar = await settledBox(toolbar);
    // The title keeps its words whole (never a letter a line), and nothing leaves the pane.
    expect(title.width).toBeGreaterThan(60);
    // One row of glyphs, each still named: the control never splits.
    const modes = toolbar.locator("[data-mode-button]");
    const tops = new Set<number>();
    for (const mode of await modes.all()) {
      tops.add(Math.round((await settledBox(mode)).y));
      expect(await mode.getAttribute("aria-label")).not.toBe("");
    }
    expect(tops.size).toBe(1);
    // The gear is on that row too (it is a little taller than a mode button).
    const [top = Number.NaN] = tops;
    expect(Math.abs(settings.y - top)).toBeLessThan(4);
    await expect(toolbar.locator('[data-mode-button="table"]')).toHaveAccessibleName("Table");
    expect(bar.x + bar.width).toBeLessThanOrEqual(360);
    expect(settings.x + settings.width).toBeLessThanOrEqual(360);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      360,
    );
  });

  test("a filter's value is typed in the room its name leaves, and nothing slides", async ({
    page,
    request,
  }) => {
    const toolbar = await barOf(page, request);
    await pressQuiet(page.locator(`[data-view-toolbar-gear][data-frame-id="${FRAME}"]`));
    await toolbar.getByRole("button", { name: "View settings" }).click();
    const popover = page.getByTestId("view-settings-popover");
    const value = popover.getByPlaceholder("value");
    await value.focus();
    await page.keyboard.type("a value much longer than the box it is typed in, to its end");
    await page.keyboard.press("Tab");
    const slid = await popover.evaluate((el) =>
      [el, ...el.querySelectorAll("*")]
        .filter((box) => box.tagName !== "INPUT")
        .map((box) => box.scrollLeft),
    );
    expect(Math.max(...slid)).toBe(0);
    const [box, shell] = [await settledBox(value), await settledBox(popover)];
    expect(box.x + box.width).toBeLessThan(shell.x + shell.width);
  });

  test.describe("to a finger", () => {
    test.use({ hasTouch: true, isMobile: true });

    test("its buttons are 44px wide, and its settings and × stay in sight", async ({
      page,
      request,
    }) => {
      const toolbar = await barOf(page, request);
      await page.locator(`[data-view-toolbar-gear][data-frame-id="${FRAME}"]`).tap();
      await inReach(toolbar, "View settings", "Collapse view options");
      await toolbar.getByRole("button", { name: "Collapse view options" }).tap();
      await expect(toolbar).toHaveCount(0);
    });

    test("a query's Query button stays in sight beside its settings", async ({ page, request }) => {
      const edn = '[:find ?id :where [?n :node/id ?id] [?n :node/id "none"]]';
      const query = { field: "sys.f.query", value: { t: "str", v: edn } };
      await inReach(await barOf(page, request, [query]), "Query", "View settings");
    });
  });
});
