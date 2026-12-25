// Deliberately .e2e.ts: Bun's recursive unit-test discovery must not load it.
//
// No scroller keeps room for a scrollbar: kb's own thumb is drawn over the
// edge of the one in use (`lib/scrollbars.ts`), so a panel is as wide full as
// it is empty, and a region-spanning backdrop fills the layer under it. With
// classic scrollbars on (`playwright.config.ts`), at both content widths and
// on a phone: the region's content box is its whole width, no text or control
// it shows sits under the thumb, and the thumb and a wheel over it scroll it.
import type { APIRequestContext, Page } from "playwright/test";
import { expect, pressQuiet, test } from "./harness-test.ts";

const ROOT = "render.fixture.root";
const ROWS = 60;
/** A row long enough to wrap at any width, so the column's right edge is reached. */
const LONG = Array.from({ length: 40 }, (_, i) => `wrapping${i}`).join(" ");
const CONTENT_WIDTHS = ["centered", "full"] as const;
const WINDOWS = [
  { width: 1280, height: 900 },
  { width: 390, height: 844 },
] as const;

const REGION = '[data-main-region="scroll"]';
const THUMB = ".kb-scroll-thumb[data-shown]";
/** How far in from the region's right edge its thumb can sit (px). */
const TRACK = 12;

async function addRows(request: APIRequestContext) {
  for (let i = 0; i < ROWS; i++) {
    const text = i % 5 === 0 ? `Row ${i} ${LONG}` : `Row ${i}`;
    const res = await request.post("/api/action", {
      data: { id: "node.add", input: { id: `region.row.${i}`, text, parent: ROOT } },
    });
    expect((await res.json()).status).toBe("succeeded");
  }
}

async function setContentWidth(page: Page, width: (typeof CONTENT_WIDTHS)[number]) {
  await page.evaluate((mode) => {
    const key = "kb-prefs";
    const next = JSON.stringify({ ...JSON.parse(localStorage.getItem(key) ?? "{}"), width: mode });
    localStorage.setItem(key, next);
    window.dispatchEvent(new StorageEvent("storage", { key, newValue: next }));
  }, width);
  await expect(page.locator("html")).toHaveAttribute("data-width", width);
}

/** The region's gutter: how much narrower its content box is than its border box. */
function gutterOf(page: Page) {
  return page.evaluate((selector) => {
    const region = document.querySelector<HTMLElement>(selector);
    return region ? region.offsetWidth - region.clientWidth : -1;
  }, REGION);
}

/**
 * Every text run and control in the region whose box, within the region's
 * visible height, meets the strip its thumb is drawn over: each as its tag
 * and the text it starts with. The page that holds the keyboard for its rows
 * is no control: it is as wide as the region, and nobody presses it.
 */
function underTrack(page: Page) {
  return page.evaluate(
    ({ regionSelector, track }) => {
      const region = document.querySelector<HTMLElement>(regionSelector);
      if (!region) return ["no region"];
      const view = region.getBoundingClientRect();
      const meets = (box: DOMRect) =>
        box.width > 0 &&
        box.height > 0 &&
        box.right > view.right - track &&
        box.left < view.right &&
        box.bottom > view.top &&
        box.top < view.bottom;
      const seen = { opacityProperty: true, visibilityProperty: true };
      const found: string[] = [];
      const walker = document.createTreeWalker(region, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const parent = node.parentElement;
        const text = (node.textContent ?? "").trim();
        if (text === "" || !parent || !parent.checkVisibility(seen)) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        if ([...range.getClientRects()].some(meets))
          found.push(`text in <${parent.tagName.toLowerCase()}>: ${text.slice(0, 30)}`);
      }
      const controls = region.querySelectorAll(
        'a, button, input, select, textarea, [contenteditable="true"], [role="button"], [tabindex]:not([data-page-keyboard])',
      );
      for (const control of controls) {
        if (control.checkVisibility(seen) && meets(control.getBoundingClientRect()))
          found.push(`<${control.tagName.toLowerCase()}>: ${control.textContent.slice(0, 30)}`);
      }
      return found;
    },
    { regionSelector: REGION, track: TRACK },
  );
}

test("the scroll region keeps no gutter, and its content stays clear of the thumb", async ({
  page,
  request,
}) => {
  await addRows(request);
  for (const viewport of WINDOWS) {
    await page.setViewportSize(viewport);
    await page.goto(`/node/${ROOT}`);
    await expect(page.getByText(`Row ${ROWS - 1}`, { exact: true })).toBeAttached();
    for (const width of CONTENT_WIDTHS) {
      const label = `${width} ${viewport.width}`;
      await setContentWidth(page, width);
      expect(await gutterOf(page), `${label}: the region keeps a gutter`).toBe(0);
      await expect
        .poll(() => underTrack(page), { message: `${label}: content under the thumb's track` })
        .toEqual([]);
      // Scrolled to the end, the rows there are clear of it too.
      await page.locator(REGION).evaluate((region) => {
        region.scrollTop = region.scrollHeight;
      });
      await expect
        .poll(() => underTrack(page), { message: `${label}, scrolled: content under the track` })
        .toEqual([]);
      await page.locator(REGION).evaluate((region) => {
        region.scrollTop = 0;
      });
    }
  }
});

test("dragging the region's thumb, or a wheel over it, scrolls the region", async ({
  page,
  request,
}) => {
  await addRows(request);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/node/${ROOT}`);
  await expect(page.getByText(`Row ${ROWS - 1}`, { exact: true })).toBeAttached();
  const region = page.locator(REGION);
  const scrollTop = () => region.evaluate((element) => element.scrollTop);

  const thumb = page.locator(THUMB);
  await expect(thumb, "nothing is drawn at rest").toHaveCount(0);
  const edge = await region.boundingBox();
  if (edge === null) throw new Error("the region has no box");
  await page.mouse.move(edge.x + edge.width - 4, edge.y + 8);
  await expect(thumb, "the thumb shows with the pointer at the edge").toHaveCSS("opacity", "1");
  const box = await thumb.boundingBox();
  if (box === null) throw new Error("the thumb has no box");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 200, { steps: 5 });
  await page.mouse.up();
  await expect.poll(scrollTop, { message: "the drag scrolls the region" }).toBeGreaterThan(0);
  const dragged = await scrollTop();

  const moved = await thumb.boundingBox();
  if (moved === null) throw new Error("the thumb has no box");
  await page.mouse.move(moved.x + moved.width / 2, moved.y + moved.height / 2);
  await page.mouse.wheel(0, 400);
  await expect
    .poll(scrollTop, { message: "a wheel over the thumb scrolls the region" })
    .toBeGreaterThan(dragged);
});

test("a panel is as wide when it overflows as when it does not", async ({ page }) => {
  await page.goto("/");
  const row = page.locator("nav").getByText("Home", { exact: true });
  await expect(row).toBeVisible();
  const sidebar = row.locator('xpath=ancestor::*[contains(@class, "overflow-y-auto")][1]');
  const box = () =>
    sidebar.evaluate((panel) => ({
      inner: panel.clientWidth,
      overflows: panel.scrollHeight > panel.clientHeight,
    }));
  await page.setViewportSize({ width: 1280, height: 1400 });
  await expect.poll(box).toMatchObject({ overflows: false });
  const { inner } = await box();
  await page.setViewportSize({ width: 1280, height: 200 });
  await expect.poll(box).toEqual({ inner, overflows: true });
});

test("dragging an open picker's thumb scrolls it and leaves it open", async ({ page, request }) => {
  const add = async (input: Record<string, unknown>) => {
    const res = await request.post("/api/action", { data: { id: "node.add", input } });
    expect((await res.json()).status).toBe("succeeded");
  };
  // More fields than the filter's own list has room for, so it is searched and scrolls.
  const fields = Array.from({ length: 60 }, (_, i) => `region.field.${i}`);
  for (const id of fields) {
    await add({
      id,
      text: `Field ${id}`,
      parent: ROOT,
      props: [{ field: "sys.f.type", value: { t: "ref", v: "sys.field" } }],
    });
  }
  await add({ id: "region.frame", text: "Frame", parent: ROOT });
  await add({
    id: "region.filled",
    text: "Row",
    parent: "region.frame",
    props: fields.map((field) => ({ field, value: { t: "str", v: "x" } })),
  });
  await page.goto("/node/region.frame");
  const of = '[data-frame-id="region.frame"]';
  const toolbar = page.locator(`[data-view-toolbar]${of}`).first();
  const gear = page.locator(`[data-view-toolbar-gear]${of}`).first();
  await expect(toolbar.or(gear)).toBeVisible();
  if (await gear.isVisible()) await pressQuiet(gear);
  await toolbar.locator('[data-view-settings-button="true"]').click();
  const settings = page.getByTestId("view-settings-popover");
  await settings.locator("select").selectOption("field-is");
  await settings.getByRole("combobox").last().click();
  const list = page.locator("[data-option-panel]").getByRole("listbox");
  const at = await list.boundingBox();
  if (at === null) throw new Error("the list has no box");
  await page.mouse.move(at.x + at.width - 4, at.y + 30);
  const thumb = page.locator(THUMB);
  await expect(thumb).toHaveCSS("opacity", "1");
  await page.mouse.down();
  await page.mouse.move(at.x + at.width - 4, at.y + 90, { steps: 4 });
  await page.mouse.up();
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await expect(list, "the picker is still open").toBeVisible();
  await expect(settings, "so is what opened it").toBeVisible();
});
