// Deliberately .e2e.ts: Bun's recursive unit-test discovery must not load it.
//
// A caret stays a caret, a selection stays a selection (DESIGN-UI.md → Two
// keymaps, one row), in a browser: which text ↑ and ↓ go to is read off
// where the page draws them, and which line of it off where its words wrap.
import { fieldTypeValue, SYSTEM_IDS } from "@kb/model";
import type { APIRequestContext, Page } from "playwright/test";
import { expect, test } from "./harness-test.ts";

const PAGE = "cw.page";
const LONG =
  "alpha is a row whose words are many more than one line of a page this narrow can hold, so they wrap";
const ref = (v: string) => ({ t: "ref", v });
const str = (v: string) => ({ t: "str", v });

async function add(
  request: APIRequestContext,
  id: string,
  text: string,
  parent: string | null = PAGE,
  props: Readonly<Record<string, unknown>> = {},
): Promise<void> {
  const fields = Object.entries(props).map(([field, value]) => ({ field, value }));
  const response = await request.post("/api/action", {
    data: { id: "node.add", input: { id, text, parent, props: fields } },
  });
  const receipt = await response.json();
  expect(receipt.status, receipt.message).toBe("succeeded");
}

/** What holds the keyboard: the text a caret is in, or the row or value that is selected. */
const held = (page: Page) =>
  page.evaluate(() => {
    const at = document.activeElement;
    const words = (at?.textContent ?? "").slice(0, 5);
    if (at?.getAttribute("contenteditable") === "true") return `caret ${words}`;
    if (at?.matches("[data-value-slot]") === true) return `value ${words}`;
    return at?.matches("[data-node-row], [data-zoom-title]") === true ? `row ${words}` : "nothing";
  });

/** Where the caret is drawn. */
const caret = (page: Page) =>
  page.evaluate(() => {
    const box = window.getSelection()?.getRangeAt(0).getClientRects()[0];
    return { x: box?.left ?? 0, y: box?.top ?? 0 };
  });

/** What holds the keyboard after each of `count` presses of `key`. */
async function walk(page: Page, key: "ArrowUp" | "ArrowDown", count: number) {
  const steps: string[] = [];
  for (let press = 0; press < count; press += 1) {
    await page.keyboard.press(key);
    steps.push(await held(page));
  }
  return steps;
}

const row = (page: Page, id: string) =>
  page.locator(`[data-node-row="true"][data-node-id="${id}"]`);

test.beforeEach(async ({ page, request }) => {
  await page.setViewportSize({ width: 640, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await add(request, PAGE, "Walk", null);
  for (const [id, type] of [
    ["cw.a-note", "text"],
    ["cw.b-done", "checkbox"],
    ["cw.c-more", "text"],
  ] as const)
    await add(request, id, id.slice(5), null, {
      "sys.f.type": ref("sys.field"),
      [SYSTEM_IDS.fieldTypeField]: fieldTypeValue(type),
    });
  await add(request, "cw.a", LONG, PAGE, {
    [SYSTEM_IDS.descriptionField]: str("describes the row"),
    "cw.a-note": str("noted beside it"),
    "cw.b-done": { t: "bool", v: true },
    "cw.c-more": str("moreover it says"),
  });
  await add(request, "cw.b", "bravo is the row after it");
  await page.goto(`/node/${PAGE}`);
  await row(page, "cw.a").locator(".bullet-container").click();
  await expect(page.getByText("moreover it says")).toBeVisible();
});

test("a caret goes from text to text, keeping its column, and stays at the last @webkit", async ({
  page,
}) => {
  const words = await row(page, "cw.a").locator(".kb-text-row").first().boundingBox();
  if (words === null) throw new Error("the row is not drawn");
  await page.mouse.click(words.x + 90, words.y + 8);
  const from = await caret(page);
  await page.keyboard.press("ArrowDown");
  expect(await held(page)).toBe("caret alpha");
  expect((await caret(page)).y).toBeGreaterThan(from.y);
  await page.keyboard.press("ArrowUp");

  const down = ["caret descr", "caret noted", "caret moreo", "caret bravo"];
  await expect.poll(async () => (await caret(page)).y).toBe(from.y);
  while ((await held(page)) === "caret alpha") await page.keyboard.press("ArrowDown");
  expect([await held(page), ...(await walk(page, "ArrowDown", 4))]).toEqual([
    ...down,
    "caret bravo",
  ]);
  await page.keyboard.press("Home");
  for (let step = 0; step < 12; step += 1) await page.keyboard.press("ArrowRight");
  const start = await caret(page);
  expect(await walk(page, "ArrowUp", 4)).toEqual([
    "caret moreo",
    "caret noted",
    "caret descr",
    "caret alpha",
  ]);
  // Up into a row that wraps is onto its last line, the nearest one, in the
  // column the walk began in, though the values stand further in.
  const landed = await caret(page);
  expect(landed.y).toBeGreaterThan(from.y);
  expect(Math.abs(landed.x - start.x)).toBeLessThan(12);
  while ((await held(page)) === "caret alpha") await page.keyboard.press("ArrowUp");
  expect([await held(page), ...(await walk(page, "ArrowUp", 1))]).toEqual([
    "caret Walk",
    "caret Walk",
  ]);
});

test("a selection goes through the values at rest and out to a row, selected", async ({ page }) => {
  await row(page, "cw.a").locator(".kb-text-row").first().click();
  await page.keyboard.press("Escape");
  expect(await held(page)).toBe("row alpha");
  expect(await walk(page, "ArrowDown", 4)).toEqual([
    "value noted",
    "value ",
    "value moreo",
    "row bravo",
  ]);
  expect(await walk(page, "ArrowUp", 5)).toEqual([
    "value moreo",
    "value ",
    "value noted",
    "row alpha",
    "row Walk",
  ]);
});

test("a press on a value opens it without lighting it up first", async ({ page }) => {
  const value = page.locator("[data-value-slot]", { hasText: "noted beside it" });
  const box = await value.boundingBox();
  if (box === null) throw new Error("the value is not drawn");
  const ground = () => value.evaluate((el) => getComputedStyle(el).backgroundColor);
  const rest = await ground();
  await page.mouse.move(box.x + 30, box.y + box.height / 2);
  await page.mouse.down();
  await expect(value).toBeFocused();
  expect(await ground()).toBe(rest);
  await page.mouse.up();
  expect(await held(page)).toBe("caret noted");
  await page.keyboard.press("Enter");
  await expect(value).toBeFocused();
  expect(await ground()).not.toBe(rest);
});
