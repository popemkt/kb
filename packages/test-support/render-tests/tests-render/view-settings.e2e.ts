// Deliberately .e2e.ts: Bun's recursive unit-test discovery must not load it.
//
// A frame's view toolbar in a real page: a board is grouped from it, a
// table's fields are shown and hidden and its page size is chosen there, and
// a filter is added and taken away, each written to the frame's view node and
// read back by the view. Screenshots of the toolbar over a board and over a
// table are written beside the run.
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

/** The page of `FRAME`, a node made with `props`; answers its view control. */
async function controlOf(page: Page, request: APIRequestContext, props: readonly object[] = []) {
  const response = await request.post("/api/action", {
    data: { id: "node.add", input: { id: FRAME, text: "Reading notes", parent: ROOT, props } },
  });
  expect((await response.json()).status).toBe("succeeded");
  await page.goto(`/node/${FRAME}`);
  return page.locator(`[data-view-button][data-frame-id="${FRAME}"]`);
}

const toolbarOf = (page: Page) => page.locator(`[data-view-toolbar="${FRAME}"]`);

/** Open the toolbar's menu named `name` and take the choice labelled `label`. */
async function pick(page: Page, name: string, label: string) {
  await toolbarOf(page).getByRole("button", { name, exact: true }).click();
  await choiceOf(page, label).click();
}

/** The choice labelled `label` in the menu that is open. */
const choiceOf = (page: Page, label: string) =>
  page.locator("[data-choice-menu]").getByRole("option", { name: new RegExp(`^${label}\\b`) });

test("a frame's group, fields, page size and filter are set from its view toolbar", async ({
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
    ["vs.n.b", "Build the toolbar", "vs.s.doing"],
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
  await pressQuiet(page.locator(`[data-view-button][data-frame-id="${FRAME}"]`));
  const toolbar = toolbarOf(page);
  await toolbar.locator('[data-mode-button="board"]').click();

  // A board with no group field lays its rows out as lanes; the toolbar groups it.
  const board = page.locator(`[data-board-cards-view][data-frame-id="${FRAME}"]`).first();
  await expect(board).toHaveAttribute("data-lanes", "true");
  // A board declares a group field and fields, and no page size.
  await expect(toolbar.getByRole("button", { name: /rows a page/ })).toHaveCount(0);
  await pick(page, "Group", "status");
  await expect(board).not.toHaveAttribute("data-lanes", "true");
  await expect(toolbar.getByRole("button", { name: "Group: status" })).toBeVisible();
  await expect(page.getByText("Doing", { exact: true }).first()).toBeVisible();
  // It stands over the board, and covers none of it.
  const [bar, under] = [await settledBox(toolbar), await settledBox(board)];
  expect(under.y).toBeGreaterThanOrEqual(bar.y + bar.height);
  await settled(page);
  await page.screenshot({ path: testInfo.outputPath("view-toolbar-board.png") });

  // A table: its fields, page size and filter.
  await toolbar.locator('[data-mode-button="table"]').click();
  const table = page.locator(`[data-table-view][data-frame-id="${FRAME}"]`);
  const heads = table.locator("th");
  // Naming none, the table shows the fields the rows' tags declare.
  await expect(heads).toHaveText([/Name/, /status/]);
  // The menu stays for the next field.
  await pick(page, "Fields", "owner");
  await expect(heads).toHaveText([/Name/, /status/, /owner/]);
  // A head's name starts where the words of its column's cells start.
  const row = table.locator('tr[data-node-id="vs.n.a"]');
  for (const [head, cell] of [
    ["Name", row.locator(".kb-text-row").first()],
    ["owner", row.locator('[data-field="vs.f.owner"]')],
  ] as const) {
    const named = await wordsAt(table.locator("th").filter({ hasText: head }));
    expect(Math.abs(named - (await wordsAt(cell))), head).toBeLessThan(1);
  }
  await choiceOf(page, "status").click();
  await expect(heads).toHaveText([/Name/, /owner/]);
  // The last field shown stays: naming none would show the tags' fields again.
  await choiceOf(page, "owner").click();
  await expect(heads).toHaveText([/Name/, /owner/]);
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-choice-menu]")).toHaveCount(0);
  await expect(toolbar, "Escape shuts the menu, and not the toolbar").toBeVisible();
  await pick(page, "100 rows a page", "10");
  await expect(toolbar.getByRole("button", { name: "10 rows a page" })).toBeVisible();
  // A filter: a field, then one of the values its rows hold, in one menu.
  await pick(page, "Filter", "status");
  await choiceOf(page, "Doing").click();
  const rows = table.locator("tbody tr[data-node-id]");
  await expect(rows).toHaveCount(2);
  await settled(page);
  await page.screenshot({ path: testInfo.outputPath("view-toolbar-table.png") });
  await toolbar.getByRole("button", { name: "Remove filter status: Doing" }).click();
  await expect(rows).toHaveCount(3);

  // A table wider than its window fades where it goes on, and one that fits does not.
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

  test("the toolbar takes the lines it needs, and nothing leaves the pane", async ({
    page,
    request,
  }) => {
    await pressQuiet(await controlOf(page, request));
    const toolbar = toolbarOf(page);
    await toolbar.locator('[data-mode-button="table"]').click();
    // The title keeps its words whole (never a letter a line), beside its control.
    const title = await settledBox(page.locator('[data-zoom-title="true"]').first());
    expect(title.width).toBeGreaterThan(60);
    // One row of views, each still named.
    const tops = new Set<number>();
    for (const mode of await toolbar.locator("[data-mode-button]").all()) {
      tops.add(Math.round((await settledBox(mode)).y));
      expect(await mode.getAttribute("aria-label")).not.toBe("");
    }
    expect(tops.size).toBe(1);
    // A filter by words longer than the pane is cut where it is said, not the pane.
    await toolbar.getByRole("button", { name: "Filter" }).click();
    await page.keyboard.type("words much longer than the pane they are typed in, to their end");
    await page.keyboard.press("Enter");
    await expect(toolbar.locator("[data-view-filter]")).toBeVisible();
    for (const button of await toolbar.getByRole("button").all()) {
      const { x, width } = await settledBox(button);
      expect(x + width).toBeLessThanOrEqual(360);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      360,
    );
  });

  test.describe("to a finger", () => {
    test.use({ hasTouch: true, isMobile: true });

    test("its buttons are 44px wide, and its control shows and hides it", async ({
      page,
      request,
    }) => {
      const control = await controlOf(page, request);
      await control.tap();
      const toolbar = toolbarOf(page);
      await expect(toolbar).toBeVisible();
      for (const button of await toolbar.getByRole("button").all()) {
        expect((await settledBox(button)).width).toBeGreaterThanOrEqual(44);
        await expect(button).toBeInViewport({ ratio: 1 });
      }
      await control.tap();
      await expect(toolbar).toHaveCount(0);
    });

    test("a query's own button stands beside the control, in sight", async ({ page, request }) => {
      const edn = '[:find ?id :where [?n :node/id ?id] [?n :node/id "none"]]';
      const query = { field: "sys.f.query", value: { t: "str", v: edn } };
      const control = await controlOf(page, request, [query]);
      await expect(control).toBeInViewport({ ratio: 1 });
      await page.getByRole("button", { name: "Edit query" }).tap();
      await expect(page.locator(`[data-query-builder="${FRAME}"]`)).toBeVisible();
      // Both at once: what is asked for, then how it is shown.
      await control.tap();
      const [builder, toolbar] = [
        await settledBox(page.locator(`[data-query-builder="${FRAME}"]`)),
        await settledBox(toolbarOf(page)),
      ];
      expect(toolbar.y).toBeGreaterThanOrEqual(builder.y + builder.height);
    });
  });
});
