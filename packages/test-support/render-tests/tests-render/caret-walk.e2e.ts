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

test("a number that cannot be kept stays under the caret, its stored value untouched", async ({
  page,
  request,
}) => {
  await add(request, "cw.n", "count", null, {
    "sys.f.type": ref("sys.field"),
    [SYSTEM_IDS.fieldTypeField]: fieldTypeValue("number"),
  });
  await add(request, "cw.c", "charlie", PAGE, { "cw.n": { t: "num", v: 17 } });
  await add(request, "cw.d", "delta");
  await row(page, "cw.c").locator(".bullet-container").click();
  await page.getByText("17", { exact: true }).click();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.type("x");
  await page.keyboard.press("ArrowDown");
  expect(await held(page)).toBe("caret 1x7");
  // Kept at rest instead, Backspace takes out the refused words, not the value.
  await page.keyboard.press("Enter");
  expect(await held(page)).toBe("value 1x7");
  await page.keyboard.press("Backspace");
  expect(await held(page)).toBe("value 17");
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowDown");
  expect(await held(page)).toBe("caret delta");
  await expect(page.getByText("17", { exact: true })).toBeVisible();
});

test("at the page's last text the browser takes the caret to the line's end", async ({
  page,
  request,
}) => {
  await add(request, "cw.c", "charlie", PAGE, {
    [SYSTEM_IDS.descriptionField]: str("the last words"),
  });
  await page.getByText("the last words").click();
  await page.keyboard.press("Home");
  const start = await caret(page);
  await page.keyboard.press("ArrowDown");
  expect(await held(page)).toBe("caret the l");
  // A line's end by ↓ is the Mac's own; elsewhere the caret stays where it is.
  if (process.platform === "darwin") expect((await caret(page)).x).toBeGreaterThan(start.x + 40);
});

test("only a window of another width starts the column anew", async ({ page, request }) => {
  for (const name of ["one", "two", "three"])
    await add(request, `cw.same.${name}`, "the very same words");
  await add(request, "cw.same.short", "x");
  await add(request, "cw.same.last", "the very same words");
  await page.setViewportSize({ width: 1280, height: 900 });
  // A key can come before the page is told of the new size: here it never is.
  await page.evaluate(() =>
    window.addEventListener("resize", (told) => told.stopImmediatePropagation(), true),
  );
  await row(page, "cw.same.one").locator(".kb-text-row").first().click();
  await page.keyboard.press("Home");
  for (let step = 0; step < 8; step += 1) await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowDown");
  await page.setViewportSize({ width: 1600, height: 900 });
  const second = await caret(page);
  await page.keyboard.press("ArrowDown");
  const third = await caret(page);
  expect(Math.abs(third.x - second.x)).toBeLessThan(2);
  // One of another height keeps it, over a row too short to hold it.
  await page.keyboard.press("ArrowDown");
  expect(await held(page)).toBe("caret x");
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.keyboard.press("ArrowDown");
  expect(Math.abs((await caret(page)).x - third.x)).toBeLessThan(2);
});

for (const [name, view] of [
  ["a table", "sys.view.outline.table"],
  ["cards", "sys.view.outline.cards"],
] as const)
  test(`the arrows go through ${name} as through rows`, async ({ page, request }) => {
    await add(request, "cw.view", "", null, {
      "sys.f.view": ref(view),
      "sys.f.view.display": ref("cw.a-note"),
    });
    await add(request, "cw.frame", "Frame", null, { "sys.f.views": ref("cw.view") });
    const long =
      "second note, of so many words that its cell has to wrap them, twice or more often";
    for (const [id, note] of [
      ["1 one", "first note"],
      ["2 two", long.repeat(3)],
      ["3 three", "third note"],
    ] as const)
      await add(request, `cw.${id[0]}`, id, "cw.frame", { "cw.a-note": str(note) });
    await page.goto("/node/cw.frame");

    await row(page, "cw.2").locator(".kb-text-row").first().click();
    await page.keyboard.press("Escape");
    expect(await walk(page, "ArrowDown", 1)).toEqual(["value secon"]);
    expect(await walk(page, "ArrowUp", 3)).toEqual(["row 2 two", "value first", "row 1 one"]);

    await page.keyboard.press("Enter");
    if (name === "cards") {
      const texts = ["caret first", "caret 2 two", "caret secon"];
      expect(await walk(page, "ArrowDown", 3)).toEqual(texts);
      return;
    }
    expect(await walk(page, "ArrowDown", 2)).toEqual(["caret 2 two", "caret 3 thr"]);
    await page.getByText("first note").click();
    expect(await walk(page, "ArrowDown", 1)).toEqual(["caret secon"]);
    while ((await held(page)) === "caret secon") await page.keyboard.press("ArrowDown");
    expect(await held(page)).toBe("caret third");
  });
