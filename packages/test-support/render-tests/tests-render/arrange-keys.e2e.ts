// Deliberately .e2e.ts: Bun's recursive unit-test discovery must not load it.
//
// Arranging the keys over a phone's keyboard (DESIGN-UI.md → Keys over the
// keyboard): the row opens up where it is, a key is tapped or dragged on,
// off and along it, and Done goes back to writing.
import type { APIRequestContext, Locator, Page } from "playwright/test";
import { Fingers } from "./fingers.ts";
import { expect, test } from "./harness-test.ts";
import { ScreenKeyboard } from "./screen-keyboard.ts";

const PHONE = { width: 390, height: 844 };

test.use({ viewport: PHONE, hasTouch: true, isMobile: true, deviceScaleFactor: 1 });

const SHIPPED = [
  "Outdent",
  "Indent",
  "Divider",
  "Add tag",
  "Link a node",
  "Commands",
  "Divider",
  "Undo",
  "Move up",
  "Move down",
  "Check",
  "Redo",
];

async function act(request: APIRequestContext, id: string, input: Record<string, unknown>) {
  const receipt = await (await request.post("/api/action", { data: { id, input } })).json();
  expect(receipt.status, receipt.message).toBe("succeeded");
}

/** The editor, opened from the keys of a row that is being written. */
async function arranging(
  page: Page,
  request: APIRequestContext,
  shown: readonly string[] | null = SHIPPED,
) {
  const keyboard = await ScreenKeyboard.on(page, PHONE);
  await act(request, "node.add", { id: "keys.day", text: "Weekend on the bay" });
  for (const [i, text] of ["Pack the bag", "Collect tickets"].entries())
    await act(request, "node.add", { id: `keys.${i}`, text, parent: "keys.day" });
  await page.goto("/node/keys.day");
  await page.locator('[data-node-id="keys.1"] .kb-text-row').first().tap();
  const text = page.locator('[data-node-id="keys.1"] [contenteditable]').first();
  await expect(text).toBeFocused();
  await keyboard.open(336);
  const keys = page.getByRole("toolbar", { name: "Editing keys" });
  await keys.getByRole("button", { name: "Arrange keys" }).tap();
  const dock = page.getByRole("dialog", { name: "Arrange keys" });
  await expect(dock).toBeVisible();
  await keyboard.open(0);
  const row = dock.locator("[data-key-row]");
  const spare = dock.getByRole("region", { name: "Not in the row" });
  const key = (name: string) => row.getByRole("button", { name, exact: true });
  const chip = (name: string) => spare.getByRole("button", { name, exact: true });
  const order = () =>
    row.getByRole("button").evaluateAll((all) => all.map((el) => el.getAttribute("aria-label")));
  if (shown !== null) await expect.poll(order).toEqual(shown);
  return { keyboard, text, keys, dock, row, spare, key, chip, order };
}

/** Its middle, in sight and no longer moving. */
async function middle(el: Locator) {
  await el.scrollIntoViewIfNeeded();
  await el.evaluate(async (at) => {
    // A touch lands where the page was last drawn, not where a scroll has just put it.
    for (const _ of [1, 2]) await new Promise(requestAnimationFrame);
    await Promise.all(at.getAnimations({ subtree: true }).map(({ finished }) => finished));
  });
  const box = await el.boundingBox();
  if (!box) throw new Error("not drawn");
  return { x: box.x + box.width / 2, y: box.y + box.height / 2, width: box.width };
}

test("a key goes on, along and off the row by taps, and Done goes back to writing @webkit", async ({
  page,
  request,
}) => {
  const { text, keys, dock, key, chip, order } = await arranging(page, request);
  await expect(text, "the keyboard is gone").not.toBeFocused();
  await expect(dock.getByRole("button", { name: "Undo", exact: true }).first()).toBeDisabled();
  await expect(dock.getByRole("button", { name: "Reset" })).toHaveCount(0);

  await key("Move up").tap();
  await expect(key("Move up")).toHaveAttribute("aria-pressed", "true");
  await dock.getByRole("button", { name: "Move left" }).tap();
  await expect
    .poll(async () => (await order()).slice(6, 9))
    .toEqual(["Divider", "Move up", "Undo"]);
  await expect(key("Move up"), "stays the one held").toHaveAttribute("aria-pressed", "true");
  await dock.getByRole("button", { name: "Take off" }).tap();
  await expect(key("Move up")).toHaveCount(0);
  await expect(chip("Move up")).toBeVisible();

  await chip("Copy node ID").tap();
  await expect.poll(async () => (await order()).at(-1)).toBe("Copy node ID");
  // However far the spare keys are scrolled, what can be done with a key stands over them.
  await key("Redo").tap();
  await expect(dock.getByRole("button", { name: "Take off" })).toBeInViewport({ ratio: 1 });
  await dock.getByRole("button", { name: "Undo", exact: true }).first().tap();
  await expect(chip("Copy node ID")).toBeVisible();
  await dock.getByRole("button", { name: "Redo", exact: true }).first().tap();
  await expect.poll(async () => (await order()).at(-1)).toBe("Copy node ID");
  await dock.getByRole("button", { name: "Undo", exact: true }).first().tap();

  await dock.getByRole("button", { name: "Done" }).tap();
  await expect(dock).toHaveCount(0);
  await expect(text).toBeFocused();
  await expect(keys.getByRole("button", { name: "Move down" })).toHaveCount(1);
  await expect(keys.getByRole("button", { name: "Move up" })).toHaveCount(0);

  // Kept, and kb's own again on Reset.
  await page.reload();
  await page.locator('[data-node-id="keys.1"] .kb-text-row').first().tap();
  await expect(keys.getByRole("button", { name: "Move down" })).toHaveCount(1);
  await expect(keys.getByRole("button", { name: "Move up" })).toHaveCount(0);
  await keys.getByRole("button", { name: "Arrange keys" }).tap();
  await dock.getByRole("button", { name: "Reset" }).tap();
  await expect.poll(order).toEqual(SHIPPED);
  await expect(dock.getByRole("button", { name: "Reset" })).toHaveCount(0);
});

test("the search finds a command the row does not offer now @webkit", async ({ page, request }) => {
  const { dock, spare, chip } = await arranging(page, request);
  await dock.getByRole("searchbox").or(dock.getByRole("textbox")).fill("divid");
  await expect(spare.locator("[data-key-id]")).toHaveCount(1);
  await expect(chip("Divider")).toBeVisible();
  await dock.getByRole("searchbox").or(dock.getByRole("textbox")).fill("zzz");
  await expect(spare.getByText("Nothing found.")).toBeVisible();
});

test("a press in a text goes on writing there @webkit", async ({ page, request }) => {
  const { dock, key } = await arranging(page, request);
  await key("Check").tap();
  await dock.getByRole("button", { name: "Take off" }).tap();
  await expect(key("Check")).toHaveCount(0);
  await page.locator('[data-node-id="keys.0"] .kb-text-row').first().tap();
  await expect(dock).toHaveCount(0);
  await expect(page.locator('[data-node-id="keys.0"] [contenteditable]').first()).toBeFocused();
  const keys = page.getByRole("toolbar", { name: "Editing keys" });
  await expect(keys.getByRole("button", { name: "Indent" })).toHaveCount(1);
  await expect(keys.getByRole("button", { name: "Check" })).toHaveCount(0);
});

test("the command opens it from the text it is typed in, for that row", async ({
  page,
  request,
}) => {
  const { dock, keys, text, order } = await arranging(page, request);
  await dock.getByRole("button", { name: "Done" }).tap();
  await expect(text).toBeFocused();
  await page.keyboard.press("End");
  await page.keyboard.type(" /arrange");
  await keys.getByRole("option", { name: "Arrange keys" }).tap();
  await expect(dock).toBeVisible();
  await expect.poll(order).toEqual(SHIPPED);
  await dock.getByRole("button", { name: "Done" }).tap();
  await expect(dock).toHaveCount(0);
  await expect(text).toBeFocused();
  await expect(text).toHaveText(/^Collect tickets\s?$/);
});

test("a finger drags a key along the row, off it, and a held spare one in", async ({
  page,
  request,
}) => {
  const { dock, row, spare, key, chip, order } = await arranging(page, request);
  const fingers = await Fingers.on(page);
  const inHand = page.locator("[data-key-in-hand]");
  const drag = async (from: Locator, to: { x: number; y: number }, held = false) => {
    const at = await middle(from);
    await fingers.touch(at);
    if (held) await expect(inHand).toHaveCount(1);
    await fingers.slide([at], [to]);
  };

  const undo = await middle(key("Undo"));
  await drag(key("Outdent"), { x: undo.x + 4, y: undo.y });
  // The row shows the result while the key is in the hand.
  const shown = SHIPPED.slice(1).toSpliced(7, 0, "Outdent");
  await expect.poll(order).toEqual(shown);
  await fingers.lift();
  await expect.poll(order).toEqual(shown);
  await expect(inHand).toHaveCount(0);

  const pool = await middle(spare);
  await drag(key("Check"), pool);
  await fingers.lift();
  await expect(chip("Check")).toBeVisible();
  await expect(key("Check")).toHaveCount(0);

  const first = await middle(key("Indent"));
  await drag(chip("Copy node ID"), { x: first.x - 15, y: first.y }, true);
  await expect.poll(async () => (await order())[0]).toBe("Copy node ID");
  await fingers.lift();
  await expect.poll(async () => (await order())[0]).toBe("Copy node ID");

  // A swipe over the spare keys scrolls them and takes none up.
  const before = await order();
  const from = await middle(spare.locator("[data-key-id]").nth(4));
  await fingers.touch(from);
  await fingers.slide([from], [{ x: from.x, y: from.y - 100 }]);
  await expect(inHand).toHaveCount(0);
  await fingers.lift();
  expect(await order()).toEqual(before);
  await expect(row).toBeVisible();
  await expect(dock).toBeVisible();
});

test("Escape lets the key in the hand go, then the one held, then the editor", async ({
  page,
  request,
}) => {
  const { dock, key, order, text } = await arranging(page, request);
  const from = await middle(key("Outdent"));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 90, from.y, { steps: 4 });
  await expect(page.locator("[data-key-in-hand]")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-key-in-hand]")).toHaveCount(0);
  await page.mouse.up();
  await expect.poll(order).toEqual(SHIPPED);
  await key("Indent").tap();
  await expect(key("Indent")).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await expect(key("Indent")).toHaveAttribute("aria-pressed", "false");
  await expect(text, "the keyboard stays in the editor").not.toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dock).toHaveCount(0);
  await expect(text).toBeFocused();
});

test("a key in the hand goes back when the row changes under it, and one named twice is one", async ({
  page,
  request,
}) => {
  const { key, order } = await arranging(page, request);
  const from = await middle(key("Outdent"));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 90, from.y, { steps: 4 });
  const inHand = page.locator("[data-key-in-hand]");
  await expect(inHand).toHaveCount(1);
  await act(request, "node.update", {
    id: "sys.extension.outline",
    setProps: [{ field: "sys.f.outline.keys", value: { t: "str", v: "tag indent undo tag undo" } }],
  });
  await expect(inHand).toHaveCount(0);
  await page.mouse.up();
  await expect.poll(order).toEqual(["Add tag", "Indent", "Undo"]);
  await key("Undo").tap();
  await expect(key("Undo")).toHaveAttribute("aria-pressed", "true");
});

test("going to another page ends it, and the page has its own Undo again @webkit", async ({
  page,
  request,
}) => {
  const { dock, key } = await arranging(page, request);
  await key("Check").tap();
  await dock.getByRole("button", { name: "Take off" }).tap();
  await expect(key("Check")).toHaveCount(0);
  await page.evaluate(() => {
    history.pushState(null, "", "/node/keys.0");
    dispatchEvent(new PopStateEvent("popstate"));
  });
  await expect(dock).toHaveCount(0);
  await page.goBack();
  await page.locator('[data-node-id="keys.0"] .kb-text-row').first().tap();
  const keys = page.getByRole("toolbar", { name: "Editing keys" });
  await keys.getByRole("button", { name: "Arrange keys" }).tap();
  await expect(dock, "nothing is left open behind it").toBeVisible();
  await expect(dock.getByRole("button", { name: "Undo", exact: true }).first()).toBeDisabled();
});

test("Done goes back into the value that was being written @webkit", async ({ page, request }) => {
  const { dock, keys } = await arranging(page, request);
  await dock.getByRole("button", { name: "Done" }).tap();
  await act(request, "field.define", { id: "keys.note", name: "note" });
  await act(request, "node.update", {
    id: "keys.day",
    setProps: ["calm", "another"].map((v) => ({ field: "keys.note", value: { t: "str", v } })),
  });
  await page.getByText("calm").tap();
  const value = page.locator('[data-editable-text][contenteditable="true"]');
  await expect(value).toBeFocused();
  await value.press("End");
  await page.keyboard.type(" sea");
  await page.keyboard.press("ArrowLeft");
  await keys.getByRole("button", { name: "Arrange keys" }).tap();
  await expect(dock).toBeVisible();
  await expect(dock.getByRole("button", { name: "Undo", exact: true }).first()).toBeDisabled();
  await dock.getByRole("button", { name: "Done" }).tap();
  await expect(value).toBeFocused();
  await page.keyboard.type("!");
  await expect(value).toHaveText("calm se!a");
});

test("a command that takes words opens with none, and Done stays in reach on a low screen", async ({
  page,
  request,
}) => {
  const { keyboard, dock, keys, chip, order } = await arranging(page, request);
  const search = dock.getByRole("searchbox").or(dock.getByRole("textbox"));
  await search.fill("search every");
  await chip("Search everything…").tap();
  await expect.poll(async () => (await order()).at(-1)).toBe("Search everything…");
  await search.focus();
  await keyboard.open(560);
  await expect
    .poll(async () => (await dock.getByRole("button", { name: "Done" }).boundingBox())?.y)
    .toBeGreaterThanOrEqual(0);
  await keyboard.open(0);
  await dock.getByRole("button", { name: "Done" }).tap();
  await keys.getByRole("button", { name: "Search everything…" }).tap();
  await expect(page.getByRole("dialog").getByRole("combobox")).toBeFocused();
  await expect(page.getByRole("dialog").getByRole("combobox")).toHaveValue("");
});

test("on a low screen a swipe over the row scrolls to the spare keys, and a held key is taken up", async ({
  page,
  request,
}) => {
  await act(request, "node.update", {
    id: "sys.extension.outline",
    setProps: [
      {
        field: "sys.f.outline.keys",
        value: { t: "str", v: `outdent indent tag link commands undo up ${"| ".repeat(60)}redo` },
      },
    ],
  });
  const { keyboard, dock, row, key } = await arranging(page, request, null);
  await keyboard.open(640);
  const body = dock.locator("[data-scrolls]");
  await expect(body).toHaveCount(1);
  const fingers = await Fingers.on(page);
  const inHand = page.locator("[data-key-in-hand]");
  const at = await middle(key("Undo"));
  await fingers.touch(at);
  await fingers.slide([at], [{ x: at.x, y: at.y - 80 }]);
  await expect(inHand).toHaveCount(0);
  await fingers.lift();
  await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBeGreaterThan(20);
  await body.evaluate((el) => el.scrollTo({ top: 0 }));
  await fingers.touch(await middle(key("Undo")));
  await expect(inHand).toHaveCount(1);
  await fingers.lift();
  await expect(row).toBeVisible();
});

const number = (v: number) => ({ field: "keys.count", value: { t: "num", v } });

test("Done goes back into a number that is saved in other words, whoever adds one meanwhile", async ({
  page,
  request,
}) => {
  const { dock, keys } = await arranging(page, request);
  await dock.getByRole("button", { name: "Done" }).tap();
  await act(request, "field.define", { id: "keys.count", name: "count" });
  await act(request, "node.update", {
    id: "keys.count",
    setProps: [{ field: "sys.f.fieldType", value: { t: "ref", v: "sys.ft.number" } }],
  });
  await act(request, "node.update", { id: "keys.day", setProps: [number(7), number(8)] });
  const values = page.locator('[data-field-values="keys.count"]');
  await values.getByText("7", { exact: true }).tap();
  const value = values.locator('[contenteditable="true"]');
  await expect(value).toBeFocused();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("03");
  await keys.getByRole("button", { name: "Arrange keys" }).tap();
  await expect(values.getByText("3", { exact: true })).toBeVisible();
  await act(request, "node.update", { id: "keys.day", setProps: [number(9)] });
  await expect(values.getByText("9", { exact: true })).toBeVisible();
  await dock.getByRole("button", { name: "Done" }).tap();
  await expect(value).toBeFocused();
  await expect(value).toHaveText("3");
});

const note = (v: string) => ({ field: "keys.note", value: { t: "str", v } });

test("Done after a value was emptied opens a new one, never the one somebody adds meanwhile", async ({
  page,
  request,
}) => {
  const { dock, keys } = await arranging(page, request);
  await dock.getByRole("button", { name: "Done" }).tap();
  await act(request, "field.define", { id: "keys.note", name: "note" });
  await act(request, "node.update", { id: "keys.day", setProps: ["calm", "warm"].map(note) });
  const values = page.locator('[data-field-values="keys.note"]');
  await values.getByText("calm").tap();
  const value = values.locator('[contenteditable="true"]');
  await expect(value).toBeFocused();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  await keys.getByRole("button", { name: "Arrange keys" }).tap();
  await expect(values.locator("[data-value-slot]")).toHaveCount(1);
  await act(request, "node.update", { id: "keys.day", setProps: [note("theirs")] });
  await expect(values.getByText("theirs")).toBeVisible();
  await dock.getByRole("button", { name: "Done" }).tap();
  await expect(value).toBeFocused();
  await expect(value).toHaveText("");
});
