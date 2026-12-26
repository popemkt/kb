// Deliberately .e2e.ts: Bun's recursive unit-test discovery must not load it.
//
// A frame shown as a calendar in a real page (DESIGN-UI.md → Calendar): it
// takes the room a board does, its chips are drawn at the routines
// calendar's density, two lines of label type at most in a month's cell so a
// busy day never grows its week, and a week's columns list their rows whole.
// A chip's words have its whole width, a day with more rows than it shows says
// so, and an event on the routines calendar's week never shows part of a time.
// The browser's clock is pinned, so the month shown is the same on every run.
import type { APIRequestContext, Locator, Page } from "playwright/test";
import { expect, pressQuiet, ringLostOn, settledBox, test } from "./harness-test.ts";

const ROOT = "render.fixture.root";
const FRAME = "cal.frame";
const ref = (v: string) => ({ t: "ref", v });
const str = (v: string) => ({ t: "str", v });
/** A field of the routines family, by its last word. */
const routine = (key: string) => `sys.f.routines.${key}`;

async function action<T>(
  request: APIRequestContext,
  id: string,
  input: Record<string, unknown>,
): Promise<T> {
  const response = await request.post("/api/action", { data: { id, input } });
  const receipt = (await response.json()) as { status: string; output: T };
  expect(receipt.status, JSON.stringify(receipt)).toBe("succeeded");
  return receipt.output;
}

/** The page of `FRAME`, its rows (id, text, due) shown as a calendar by their date. */
async function calendarOf(
  page: Page,
  request: APIRequestContext,
  rows: readonly (readonly [id: string, text: string, due: string])[],
): Promise<Locator> {
  await page.clock.setFixedTime(new Date("2026-11-14T10:00:00"));
  await action(request, "node.add", {
    id: "cal.f.due",
    text: "Due",
    parent: ROOT,
    props: [
      { field: "sys.f.type", value: ref("sys.field") },
      { field: "sys.f.fieldType", value: ref("sys.ft.date") },
    ],
  });
  await action(request, "node.add", { id: FRAME, text: "Plan", parent: ROOT, position: 0 });
  for (const [id, text, due] of rows)
    await action(request, "node.add", {
      id,
      text,
      parent: FRAME,
      props: [{ field: "cal.f.due", value: str(due) }],
    });

  await page.goto(`/node/${FRAME}`);
  const toolbar = page.locator(`[data-view-toolbar][data-frame-id="${FRAME}"]`).first();
  const gear = page.locator(`[data-view-toolbar-gear][data-frame-id="${FRAME}"]`).first();
  await expect(toolbar.or(gear)).toBeVisible();
  if (await gear.isVisible()) await pressQuiet(gear);
  await toolbar.locator('[data-mode-button="calendar"]').click();
  await toolbar.locator('[data-view-settings-button="true"]').click();
  const popover = page.getByTestId("view-settings-popover");
  await popover.locator('[data-qb-slot="date field"]').click();
  await page.keyboard.type("Due");
  await expect(page.locator('[role="option"]').filter({ hasText: /^\s*Due\s*$/ })).toBeVisible();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  return page.locator(`[data-calendar-view][data-frame-id="${FRAME}"]`);
}

/** Where a day's line starts, by its glyph or else its words, and its words' size. */
const lineOf = (row: Locator) =>
  row.evaluate((el) => {
    const said = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode();
    const range = document.createRange();
    if (said !== null) range.selectNodeContents(said);
    const { left } = (el.querySelector("svg") ?? range).getBoundingClientRect();
    return { left, size: getComputedStyle(said?.parentElement ?? el).fontSize };
  });

test("a month's chips take two lines at most, a busy day keeps its week's height, and a week lists rows whole", async ({
  page,
  request,
}) => {
  const view = await calendarOf(page, request, [
    ["cal.n.1", "A row whose text is far longer than any day's cell is wide", "2026-11-11"],
    ["cal.n.2", "Second on Wednesday", "2026-11-11"],
    ["cal.n.3", "Third on Wednesday", "2026-11-11"],
    ["cal.n.4", "Short", "2026-11-19"],
  ]);
  const long = view.locator('[data-calendar-chip="cal.n.1"]');
  await expect(long).toBeVisible();
  // A month's cell is wide enough to read: the grid has the room a board has, the list beside it.
  const cell = await settledBox(view.locator('[data-calendar-day="2026-11-25"]'));
  expect(cell.width).toBeGreaterThan(100);
  const short = await settledBox(view.locator('[data-calendar-chip="cal.n.4"]'));
  const longBox = await settledBox(long);
  // Two lines at most: the long text is cut at its second line, a little under twice a short chip's height.
  const text = long.locator(".kb-text-row");
  expect(await text.evaluate((el) => getComputedStyle(el).webkitLineClamp)).toBe("2");
  expect(await text.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  expect(longBox.height).toBeLessThan(short.height * 2.2);

  // A chip has no bullet, so its words start at its edge, level with its middle.
  const one = view.locator('[data-calendar-chip="cal.n.4"]');
  const words = await one.locator(".kb-text-row").evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const { left, top, height } = range.getBoundingClientRect();
    return { left, middle: top + height / 2 };
  });
  expect(words.left - short.x).toBeLessThan(8);
  expect(Math.abs(words.middle - (short.y + short.height / 2))).toBeLessThan(1);

  // Wednesday's three chips do not grow its week past a quiet one.
  const busy = await settledBox(view.locator('[data-calendar-day="2026-11-11"]'));
  const quiet = await settledBox(view.locator('[data-calendar-day="2026-11-25"]'));
  expect(Math.abs(busy.height - quiet.height)).toBeLessThan(1);

  // A week: seven tall columns, each row's text whole.
  await view.getByRole("button", { name: "Week", exact: true }).click();
  await expect(view.locator('[data-calendar-layout="week"]')).toBeVisible();
  const day = view.locator('[data-calendar-day="2026-11-11"]');
  const wednesday = await settledBox(day);
  expect(wednesday.height).toBeGreaterThanOrEqual(320);
  // It ends in an add row in its rows' type, whose plus starts where their words do.
  expect(await lineOf(day.locator("[data-add-row]"))).toEqual(
    await lineOf(day.locator("[data-calendar-chip]").first()),
  );
  const whole = view.locator('[data-calendar-chip="cal.n.1"] .kb-text-row');
  expect(await whole.evaluate((el) => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
  expect(await whole.evaluate((el) => getComputedStyle(el).webkitLineClamp)).toBe("none");
});

test("a layout that holds the focus wears a whole ring, its neighbour at its side", async ({
  page,
  request,
}) => {
  const view = await calendarOf(page, request, []);
  const layouts = view.getByRole("group", { name: "Span" }).getByRole("button");
  await expect(layouts).toHaveCount(3);
  for (const layout of await layouts.all()) expect(await ringLostOn(layout)).toEqual([]);
});

test("a day with more rows than it shows fades where they go on, under its number", async ({
  page,
  request,
}) => {
  const view = await calendarOf(
    page,
    request,
    Array.from({ length: 12 }, (_, i) => [`cal.n.${i}`, `Row ${i}`, "2026-11-11"] as const),
  );
  const full = view.locator('[data-calendar-day="2026-11-11"]');
  const rows = full.locator(".kb-edge-fade");
  await expect(full.locator("[data-calendar-chip]")).toHaveCount(12);
  await expect(rows).toHaveAttribute("data-more-below", "");
  await expect(rows).not.toHaveAttribute("data-more-above", "");
  expect(await rows.evaluate((el) => getComputedStyle(el).maskImage)).toContain("gradient");
  // Scrolled to its last row, the day still says which day it is.
  await full.locator("[data-calendar-chip]").last().scrollIntoViewIfNeeded();
  await expect(rows).toHaveAttribute("data-more-above", "");
  await expect(rows).not.toHaveAttribute("data-more-below", "");
  await expect(full.getByText("11", { exact: true })).toBeInViewport();
  // A day that shows all its rows has nothing to say.
  const quiet = view.locator('[data-calendar-day="2026-11-12"] .kb-edge-fade');
  expect(await quiet.evaluate((el) => getComputedStyle(el).maskImage)).toBe("none");
});

test.describe("the routines calendar", () => {
  // Routines is a family `kb ui` hosts, so this runs against `kb ui` itself.
  test.use({ harnessOptions: { hosted: true } });

  test("an event with little room cuts its name with an ellipsis, and shows no part of a time", async ({
    page,
    request,
  }) => {
    await page.clock.setFixedTime(new Date("2026-11-14T10:00:00"));
    await action(request, "extension.switch", { name: "routines", on: true });
    const { id: calendar } = await action<{ id: string }>(request, "node.add", {
      text: "Personal",
      parent: ROOT,
      props: [
        { field: "sys.f.type", value: ref("sys.tag.calendar") },
        { field: routine("sync"), value: ref(`${routine("sync")}.preview`) },
      ],
    });
    // Three at once, an hour each, and one too short for two lines.
    for (const [text, at, minutes] of [
      ["Review the plan with everybody", "12:00", 60],
      ["Lunch with the climbing group", "12:10", 60],
      ["Call the landlord", "12:20", 60],
      ["Standup in the big room", "09:00", 15],
    ] as const)
      await action(request, "node.add", {
        text,
        parent: ROOT,
        props: [
          { field: "sys.f.type", value: ref("sys.tag.routine") },
          { field: routine("calendar"), value: ref(calendar) },
          { field: routine("starts"), value: str("2026-11-12") },
          { field: routine("at"), value: str(at) },
          { field: routine("duration"), value: { t: "num", v: minutes } },
        ],
      });
    for (const width of [1280, 900, 640, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/calendar/week/2026-11-12");
      const events = page.locator("[data-entry]");
      await expect(events).toHaveCount(4);
      // A chip's own column has room for some of its name at any width.
      await expect(page.getByText("Standup in the big room", { exact: true })).toBeVisible();
      for (const event of await events.all()) {
        const shown = await event.evaluate((chip) => {
          const box = chip.getBoundingClientRect();
          const parts = [...chip.querySelectorAll("span")].filter(
            (part) => part.childElementCount === 0 && part.textContent !== "",
          );
          const seen = parts.flatMap((part) => {
            const { left, right, top } = part.getBoundingClientRect();
            const line = part.parentElement?.getBoundingClientRect();
            if (line === undefined || right === left || top > line.bottom - 1) return [];
            const cut = part.scrollWidth > part.clientWidth && part.clientWidth > 0;
            const whole = left >= box.left && right <= box.right + 0.5;
            return [{ text: part.textContent, whole, room: cut ? right - left : Infinity }];
          });
          // Its start, and the room its line has: from the chip's own padding to its edge.
          const [, start = ""] = /, (\d\d:\d\d)–/.exec(chip.getAttribute("aria-label") ?? "") ?? [];
          const probe = chip.appendChild(document.createElement("i"));
          probe.style.cssText = "position:absolute;white-space:nowrap;font-style:normal";
          probe.textContent = start;
          const needed = probe.getBoundingClientRect().width;
          probe.remove();
          const room = chip.clientWidth - Number.parseFloat(getComputedStyle(chip).paddingLeft);
          return { seen, start, fits: needed <= room, lines: chip.clientHeight / needed };
        });
        const { seen, start, fits, lines } = shown;
        // A chip with a second line says its start wherever that fits.
        if (lines > 1.2)
          expect(
            seen.some(({ text }) => text === start),
            `${start} at ${width}`,
          ).toBe(fits);
        for (const { text, whole, room } of seen) {
          expect(whole, `${text} at ${width}`).toBe(true);
          // Cut, it has room for a letter and its ellipsis.
          expect(room, `${text} at ${width}`).toBeGreaterThan(12);
        }
      }
    }
  });
});
