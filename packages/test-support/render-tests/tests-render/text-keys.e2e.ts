// Deliberately .e2e.ts: Bun's recursive unit-test discovery must not load it.
//
// The keys over a phone's keyboard (DESIGN-UI.md → Keys over the keyboard):
// they stand on it, act on the row and its text as a keyboard's own keys do,
// never take the caret, and give their place to what a trigger offers.
import type { APIRequestContext, Page } from "playwright/test";
import { expect, test } from "./harness-test.ts";
import { ScreenKeyboard } from "./screen-keyboard.ts";

const PHONE = { width: 390, height: 844 };

test.use({ viewport: PHONE, hasTouch: true, isMobile: true, deviceScaleFactor: 1 });

async function act(request: APIRequestContext, id: string, input: Record<string, unknown>) {
  const receipt = await (await request.post("/api/action", { data: { id, input } })).json();
  expect(receipt.status, receipt.message).toBe("succeeded");
}

/** A day with three stops, on a phone; the second is being written, its caret at its end. */
async function writing(page: Page, request: APIRequestContext) {
  const keyboard = await ScreenKeyboard.on(page, PHONE);
  await act(request, "tag.define", { id: "keys.stop", name: "Stop" });
  await act(request, "node.add", { id: "keys.day", text: "Weekend on the bay" });
  for (const [i, text] of ["Pack the bag", "Collect tickets", "Breakfast"].entries())
    await act(request, "node.add", {
      id: `keys.${i}`,
      text,
      parent: "keys.day",
      tags: i === 2 ? ["keys.stop"] : [],
    });
  await page.goto("/node/keys.day");
  await page.locator('[data-node-id="keys.1"] .kb-text-row').first().tap();
  const text = page.locator('[data-node-id="keys.1"] [contenteditable]').first();
  await expect(text).toBeFocused();
  await page.keyboard.press("End");
  return { keyboard, text, keys: page.getByRole("toolbar", { name: "Editing keys" }) };
}

/** The rows of the day, each by its text and how deep it stands. */
const rows = (page: Page) =>
  page
    .locator('[data-node-row="true"][data-node-id^="keys."]')
    .evaluateAll((all) =>
      all.map((el) => [
        el.getAttribute("data-node-id"),
        (el.getAttribute("data-instance-key") ?? "").split("/").length,
      ]),
    );

test("the keys stand on the keyboard and act on the row without taking its caret @webkit", async ({
  page,
  request,
}) => {
  const { keyboard, text, keys } = await writing(page, request);
  await expect(keys).toBeVisible();
  const end = await keyboard.open(336);
  await expect
    .poll(() => keys.evaluate((el) => el.getBoundingClientRect().bottom))
    .toBeCloseTo(end, 0);

  const key = (name: string) => keys.getByRole("button", { name, exact: true });
  const [first, own, last] = await rows(page);
  await key("Indent").tap();
  await expect.poll(() => rows(page)).toEqual([first, [own?.[0], Number(own?.[1]) + 1], last]);
  await expect(text).toBeFocused();
  await expect(key("Indent")).toBeDisabled();
  await page.keyboard.type("!");
  await expect(text).toHaveText("Collect tickets!");
  await key("Outdent").tap();
  await expect.poll(() => rows(page)).toEqual([first, own, last]);
  await key("Move down").tap();
  await expect.poll(() => rows(page)).toEqual([first, last, own]);
  await expect(key("Move down")).toBeDisabled();
  await expect(text).toBeFocused();
  await expect(key("Redo")).toBeDisabled();
  await key("Undo").tap();
  await expect.poll(() => rows(page)).toEqual([first, own, last]);
  await expect(text).toBeFocused();
  await key("Redo").tap();
  await expect.poll(() => rows(page)).toEqual([first, last, own]);
  await expect(key("Check"), "no tag gives the row a box").toBeDisabled();

  await key("Hide keyboard").tap();
  await expect(keys).toHaveCount(0);
  await expect(page.locator("[contenteditable]")).toHaveCount(0);
});

test("a trigger offers its picks among the keys, typed or pressed @webkit", async ({
  page,
  request,
}) => {
  const { text, keys } = await writing(page, request);
  const picks = keys.getByRole("option");
  await keys.getByRole("button", { name: "Add tag" }).tap();
  await expect(text).toHaveText("Collect tickets #");
  await expect(picks.filter({ hasText: "Stop" })).toBeVisible();
  await expect(page.getByRole("listbox")).toHaveCount(1);
  await keys.getByRole("button", { name: "Back to the keys" }).tap();
  await expect(text).toHaveText(/^Collect tickets\s?$/);
  await expect(keys.getByRole("button", { name: "Indent" })).toBeVisible();

  await page.keyboard.type("#sto");
  await picks.first().tap();
  await expect(page.locator('[data-node-id="keys.1"]').getByText("Stop").first()).toBeVisible();
  await expect(text).toBeFocused();
  await expect(text).toHaveText(/^Collect tickets\s?$/);

  await keys.getByRole("button", { name: "Commands" }).tap();
  await page.keyboard.type("zzzz");
  await expect(keys.getByText("Nothing found")).toBeVisible();
  await keys.getByRole("button", { name: "Back to the keys" }).tap();
  await keys.getByRole("button", { name: "Link a node" }).tap();
  await page.keyboard.type("Breakf");
  await picks.first().tap();
  await expect(text).toContainText("Breakfast");
  await expect(text).toBeFocused();
});

test("the line being written stays clear of the keys, and a value has them too", async ({
  page,
  request,
}) => {
  await act(request, "field.define", { id: "keys.note", name: "note" });
  await act(request, "node.add", {
    id: "keys.long",
    text: "A long day",
    props: [{ field: "keys.note", value: { t: "str", v: "calm" } }],
  });
  for (let i = 0; i < 40; i += 1)
    await act(request, "node.add", {
      id: `keys.long.${i}`,
      text: `Stop ${i}`,
      parent: "keys.long",
    });
  const keyboard = await ScreenKeyboard.on(page, PHONE);
  await page.goto("/node/keys.long");
  const low = page.locator('[data-node-id="keys.long.24"] .kb-text-row').first();
  await low.tap();
  const keys = page.getByRole("toolbar", { name: "Editing keys" });
  await expect(keys).toBeVisible();
  await keyboard.open(336);
  const apart = async () => {
    const [line, bar] = await Promise.all([low.boundingBox(), keys.boundingBox()]);
    return (bar?.y ?? 0) - (line?.y ?? 0) - (line?.height ?? 0);
  };
  await expect.poll(apart).toBeGreaterThan(0);

  await page.locator('[data-main-region="scroll"]').evaluate((el) => el.scrollTo({ top: 0 }));
  await page.getByText("calm").tap();
  await expect(keys.getByRole("button", { name: "Link a node" })).toBeEnabled();
  await expect(keys.getByRole("button", { name: "Indent" })).toBeDisabled();
  await expect(keys.getByRole("button", { name: "Add tag" })).toBeDisabled();
  await keys.getByRole("button", { name: "Link a node" }).tap();
  await page.keyboard.type("Stop 7");
  await keys.getByRole("option").first().tap();
  await keys.getByRole("button", { name: "Hide keyboard" }).tap();
  await expect(keys).toHaveCount(0);
  await expect(page.getByText(/calm/).first()).toContainText("Stop 7");
});
