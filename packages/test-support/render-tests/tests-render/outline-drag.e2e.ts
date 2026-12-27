// Deliberately .e2e.ts: Bun's recursive unit-test discovery must not load it.
//
// A row's drag (DESIGN-UI.md → Outline editor, "A row moves anywhere"), end
// to end in a browser: a press on a bullet that travels picks the row up, a
// ghost follows the pointer and a line shows where it lands; the drop moves
// it there as one write the server stores, one undo putting it back. Past a
// row's text start it lands as that row's child; a range goes together;
// Escape puts it down; the page scrolls near its edges. A finger drags a row
// only once it has held it, so a swipe that starts on a bullet scrolls.
import type { APIRequestContext, Locator, Page } from "playwright/test";
import { Fingers } from "./fingers.ts";
import { expect, test } from "./harness-test.ts";

const ROOT = "render.fixture.root";

/** Run kb action `id` over the API, and answer its output. */
async function invoke<T>(request: APIRequestContext, id: string, input: unknown): Promise<T> {
  const response = await request.post("/api/action", { data: { id, input } });
  const receipt = (await response.json()) as { status: string; message?: string; output?: T };
  expect(receipt.status, receipt.message).toBe("succeeded");
  if (receipt.output === undefined) throw new Error(`${id} answered nothing`);
  return receipt.output;
}

const add = async (request: APIRequestContext, text: string): Promise<string> =>
  (await invoke<{ id: string }>(request, "node.add", { text, parent: ROOT })).id;

/** The ids of the children of `id`, in order, as the store holds them. */
async function childrenOf(request: APIRequestContext, id: string): Promise<string[]> {
  const { node } = await invoke<{ node: { children?: { id: string }[] } }>(request, "node.get", {
    id,
    depth: 1,
  });
  return (node.children ?? []).map((child) => child.id);
}

/** The order `ids` stand in under the root, as the store holds them. */
const orderOf = async (request: APIRequestContext, ids: readonly string[]) =>
  (await childrenOf(request, ROOT)).filter((id) => ids.includes(id));

const row = (page: Page, id: string) =>
  page.locator(`[data-node-row="true"][data-node-id="${id}"]`);

const bullet = (page: Page, id: string) => row(page, id).locator(".bullet-container");

/** The centre of `locator`, on screen. */
async function centre(locator: Locator): Promise<{ x: number; y: number }> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("not on screen");
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** A point on row `id`: `dy` px from its top, `dx` px from its text start. */
async function onRow(page: Page, id: string, dx: number, dy: number) {
  const text = await row(page, id).locator(".node-content").boundingBox();
  const box = await row(page, id).boundingBox();
  if (text === null || box === null) throw new Error("not on screen");
  return { x: text.x + dx, y: box.y + dy };
}

type Point = { x: number; y: number };

/**
 * Press the bullet of `id` with the mouse and carry it to `to`, measured
 * once the bullet is on screen, still pressed.
 */
async function pickUp(page: Page, id: string, to: () => Promise<Point>): Promise<void> {
  await bullet(page, id).scrollIntoViewIfNeeded();
  const from = await centre(bullet(page, id));
  const at = await to();
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(at.x, at.y, { steps: 8 });
}

/** Whether what the pointer passes can be selected now. */
const selects = (page: Page) =>
  page.evaluate(
    () =>
      getComputedStyle(document.documentElement).getPropertyValue("-webkit-user-select") !== "none",
  );

const ghost = (page: Page) => page.locator('[data-row-drag-ghost="true"]');
const line = (page: Page) => page.locator('[data-row-drop-line="true"]');
/** The row's menu, which a finger's hold opens. */
const menu = (page: Page) => page.locator('[data-palette-list="true"]');

/** How far the scroller that row `id` stands in has scrolled. */
const scrolledFrom = (page: Page, id: string) =>
  row(page, id).evaluate((el) => {
    for (let at = el.parentElement; at !== null; at = at.parentElement) {
      const { overflowY } = getComputedStyle(at);
      if ((overflowY === "auto" || overflowY === "scroll") && at.scrollHeight > at.clientHeight) {
        return at.scrollTop;
      }
    }
    return document.scrollingElement?.scrollTop ?? 0;
  });

test.beforeEach(async ({ page }) => {
  // The fixture's tab opens at the harness's URL and goes live there. Left
  // there, it watches the rows a test writes before its own load, and a row
  // that gains a child in its view stays open, a choice it stores for the
  // page the test loads next. Away from the app, no page watches the setup,
  // and a row loads with the children it has: closed.
  await page.goto("about:blank");
  // Tall enough that the rows stand clear of the edges a drag scrolls at.
  await page.setViewportSize({ width: 1280, height: 1400 });
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test("a row dragged above another lands before it, where the line was, and one undo puts it back @webkit", async ({
  page,
  request,
}) => {
  const ids = [
    await add(request, "Alpha row"),
    await add(request, "Bravo row"),
    await add(request, "Charlie row"),
  ];
  const [alpha = "", , charlie = ""] = ids;
  await page.goto(`/node/${ROOT}`);
  await expect(row(page, charlie)).toBeVisible();

  await pickUp(page, charlie, () => onRow(page, alpha, -12, 4));
  await expect(ghost(page)).toContainText("Charlie row");
  await expect(line(page)).toBeVisible();
  expect(await selects(page)).toBe(false);
  // The line is on Alpha's top edge.
  const top = (await row(page, alpha).boundingBox())?.y ?? 0;
  const drawn = await line(page).boundingBox();
  expect(Math.abs((drawn?.y ?? 0) + (drawn?.height ?? 0) / 2 - top)).toBeLessThan(2);
  await page.mouse.up();

  await expect(ghost(page)).toHaveCount(0);
  await expect(line(page)).toHaveCount(0);
  expect(await selects(page)).toBe(true);
  await expect.poll(() => orderOf(request, ids)).toEqual([charlie, ...ids.slice(0, 2)]);
  // The row moved is the one selected, where it landed.
  await expect(row(page, charlie)).toHaveAttribute("aria-selected", "true");

  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => orderOf(request, ids)).toEqual(ids);
});

test("past a row's text start, a row lands as its first child, the row opening to show it", async ({
  page,
  request,
}) => {
  const moving = await add(request, "Row to file away");
  const shelf = await add(request, "Shelf row");
  const kept = await invoke<{ id: string }>(request, "node.add", {
    text: "Already on the shelf",
    parent: shelf,
  });
  await page.goto(`/node/${ROOT}`);
  // The shelf had its child when the page loaded, so it opens closed: its child not drawn.
  await expect(row(page, shelf)).toBeVisible();
  await expect(row(page, kept.id)).toHaveCount(0);

  await pickUp(page, moving, () => onRow(page, shelf, 40, 20));
  await expect(line(page)).toBeVisible();
  await page.mouse.up();

  await expect.poll(() => childrenOf(request, shelf)).toEqual([moving, kept.id]);
  await expect(row(page, moving)).toBeVisible();
  await expect(row(page, kept.id)).toBeVisible();
});

test("Escape puts a dragged row down where it was, and its press is not a click", async ({
  page,
  request,
}) => {
  const ids = [await add(request, "Stays first"), await add(request, "Stays second")];
  const [first = "", second = ""] = ids;
  const child = await invoke<{ id: string }>(request, "node.add", {
    text: "A child of the second",
    parent: second,
  });
  await page.goto(`/node/${ROOT}`);
  // The row had its child when the page loaded, so it opens closed; a click on its bullet opens it.
  await bullet(page, second).click();
  await expect(row(page, child.id)).toBeVisible();

  await pickUp(page, second, () => onRow(page, first, -12, 4));
  await expect(line(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(ghost(page)).toHaveCount(0);
  await page.mouse.up();

  await expect.poll(() => orderOf(request, ids)).toEqual(ids);
  // The bullet's click (collapse) was not made: its child is still drawn.
  await expect(row(page, child.id)).toBeVisible();
  // A click that does not travel is still a click.
  await bullet(page, second).click();
  await expect(row(page, child.id)).toHaveCount(0);
});

test("a range of rows dragged goes together, in order", async ({ page, request }) => {
  const ids = [
    await add(request, "Range one"),
    await add(request, "Range two"),
    await add(request, "Range end"),
  ];
  const [one = "", two = "", end = ""] = ids;
  await page.goto(`/node/${ROOT}`);
  await row(page, one).locator(".node-content").click();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Shift+ArrowDown");
  await expect(row(page, two)).toHaveAttribute("aria-selected", "true");

  await pickUp(page, two, () => onRow(page, end, -12, 20));
  await expect(ghost(page)).toContainText("+1");
  await page.mouse.up();

  await expect.poll(() => orderOf(request, ids)).toEqual([end, one, two]);
  for (const id of [one, two]) {
    await expect(row(page, id)).toHaveAttribute("aria-selected", "true");
  }
});

test.describe("a finger", () => {
  test.use({ hasTouch: true, isMobile: true, deviceScaleFactor: 1 });

  /** Longer than a hold (`LONG_PRESS_MS`). */
  const HOLD_MS = 600;

  /** Thirty rows on a phone, the page scrolled to its middle; the row there and the one two above it. */
  async function phone(page: Page, request: APIRequestContext) {
    await page.setViewportSize({ width: 390, height: 844 });
    const ids: string[] = [];
    for (let i = 0; i < 30; i += 1) ids.push(await add(request, `Touched ${i}`));
    const [above = "", , held = ""] = ids.slice(14);
    await page.goto(`/node/${ROOT}`);
    await expect(row(page, held)).toBeAttached();
    await row(page, held).evaluate((el) => el.scrollIntoView({ block: "center" }));
    const from = await centre(bullet(page, held));
    const to = await onRow(page, above, -12, 4);
    return { ids, above, held, from, to, fingers: await Fingers.on(page) };
  }

  test("that swipes from a bullet scrolls the page, and moves nothing", async ({
    page,
    request,
  }) => {
    const { ids, held, from, fingers } = await phone(page, request);
    const before = await scrolledFrom(page, held);
    await fingers.touch(from);
    await fingers.slide([from], [{ x: from.x, y: from.y - 160 }]);
    await expect(ghost(page)).toHaveCount(0);
    await fingers.lift();
    await expect.poll(() => scrolledFrom(page, held)).toBeGreaterThan(before + 80);
    // Past the time a hold takes, too: the press was the page's from its first move.
    await page.waitForTimeout(HOLD_MS);
    await expect(menu(page)).toHaveCount(0);
    expect(await orderOf(request, ids)).toEqual(ids);
  });

  test("that holds a bullet, then moves, drags the row, and the page stays still", async ({
    page,
    request,
  }) => {
    const { ids, above, held, from, to, fingers } = await phone(page, request);
    const before = await scrolledFrom(page, held);
    await fingers.touch(from);
    await expect(menu(page)).toBeVisible();
    await fingers.slide([from], [to]);
    await expect(menu(page)).toHaveCount(0);
    await expect(ghost(page)).toContainText("Touched 16");
    await expect(line(page)).toBeVisible();
    expect(await scrolledFrom(page, held)).toBe(before);
    await fingers.lift();

    const landed = ids.filter((id) => id !== held);
    landed.splice(landed.indexOf(above), 0, held);
    await expect.poll(() => orderOf(request, ids)).toEqual(landed);
    await expect(ghost(page)).toHaveCount(0);
    await expect(menu(page)).toHaveCount(0);
    // The row is still on screen, and there is no key to undo with: the drop says so.
    const said = page.locator('[data-kind="info"]');
    await expect(said).toContainText("Moved to Fixture root");
    await said.getByRole("button", { name: "Undo" }).tap();
    await expect.poll(() => orderOf(request, ids)).toEqual(ids);
  });

  test("that holds a bullet and lifts leaves the row's menu open", async ({ page, request }) => {
    const { ids, held, from, fingers } = await phone(page, request);
    await fingers.touch(from);
    await expect(menu(page)).toBeVisible();
    await fingers.lift();
    await page.waitForTimeout(HOLD_MS);
    await expect(menu(page)).toBeVisible();
    await expect(row(page, held)).toHaveAttribute("aria-selected", "true");
    expect(await orderOf(request, ids)).toEqual(ids);
  });

  test("the platform takes away mid-drag puts the row down where it was", async ({
    page,
    request,
  }) => {
    const { ids, from, to, fingers } = await phone(page, request);
    await fingers.touch(from);
    await expect(menu(page)).toBeVisible();
    await fingers.slide([from], [to]);
    await expect(line(page)).toBeVisible();
    await fingers.cancel();
    await expect(ghost(page)).toHaveCount(0);
    await expect(line(page)).toHaveCount(0);
    expect(await orderOf(request, ids)).toEqual(ids);
  });
});

test("near the bottom of the page, a drag scrolls it", async ({ page, request }) => {
  await page.setViewportSize({ width: 900, height: 480 });
  const first = await add(request, "Row 0");
  for (let i = 1; i < 40; i += 1) await add(request, `Row ${i}`);
  await page.goto(`/node/${ROOT}`);
  await expect(row(page, first)).toBeVisible();

  await bullet(page, first).scrollIntoViewIfNeeded();
  const before = await scrolledFrom(page, first);
  const from = await centre(bullet(page, first));
  await pickUp(page, first, () => Promise.resolve({ x: from.x, y: 470 }));
  await expect.poll(() => scrolledFrom(page, first)).toBeGreaterThan(before);
  await page.keyboard.press("Escape");
  await page.mouse.up();
});
