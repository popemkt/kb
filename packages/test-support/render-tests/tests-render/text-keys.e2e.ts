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

test("a keyboard that opens while the keys still load is one they stand on @webkit", async ({
  page,
  request,
}) => {
  const { keyboard, keys } = await writing(page, request);
  const end = await keyboard.open(336);
  await expect
    .poll(() => keys.evaluate((el) => el.getBoundingClientRect().bottom))
    .toBeCloseTo(end, 0);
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

test("the picks follow the caret, Escape keeps the text, and a pick taken back can be made again @webkit", async ({
  page,
  request,
}) => {
  const { text, keys } = await writing(page, request);
  const picks = keys.getByRole("option");
  const key = (name: string) => keys.getByRole("button", { name, exact: true });
  await key("Add tag").tap();
  await expect(picks.first()).toBeVisible();
  // The caret goes elsewhere in the same row, as a finger puts it there.
  const caretTo = (at: "in" | "end") =>
    text.evaluate((el, to) => {
      const words = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode();
      if (to === "in") document.getSelection()?.collapse(words, 3);
      else document.getSelection()?.selectAllChildren(el);
      if (to === "end") document.getSelection()?.collapseToEnd();
    }, at);
  await caretTo("in");
  await expect(key("Indent")).toBeVisible();
  await expect(picks).toHaveCount(0);
  await expect(text).toHaveText("Collect tickets #");

  await caretTo("end");
  await page.keyboard.type("sto");
  await expect(picks.first()).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(key("Indent")).toBeVisible();
  await expect(text).toBeFocused();
  await expect(text).toHaveText("Collect tickets #sto");

  await page.keyboard.press("Backspace");
  await picks.first().tap();
  await expect(text).toHaveText(/^Collect tickets\s?$/);
  await key("Undo").tap();
  await expect(text).toHaveText("Collect tickets #st");
  await key("Redo").tap();
  await expect(text).toHaveText(/^Collect tickets\s?$/);
  await expect(text).toBeFocused();
});

test("a key is dimmed where its row has nowhere to go or a lock keeps the list", async ({
  page,
  request,
  harness,
}) => {
  const { keys } = await writing(page, request);
  const key = (name: string) => keys.getByRole("button", { name, exact: true });
  await expect(key("Indent")).toBeEnabled();
  const locked = await request.post("/api/action", {
    data: { id: "node.lock", input: { id: "keys.0", parts: ["children"] } },
    headers: { Origin: harness.url },
  });
  expect((await locked.json()).status).toBe("succeeded");
  await expect(key("Indent")).toBeDisabled();
  await expect(key("Outdent")).toBeEnabled();

  await page.goto("/");
  await page.locator('[data-node-id="keys.day"] .kb-text-row').first().tap();
  await expect(key("Indent")).toBeVisible();
  await expect(key("Outdent")).toBeDisabled();
});

test("a value takes its picks back and makes them again", async ({ page, request }) => {
  await writing(page, request);
  await act(request, "field.define", { id: "keys.note", name: "note" });
  await act(request, "node.update", {
    id: "keys.day",
    setProps: [{ field: "keys.note", value: { t: "str", v: "calm" } }],
  });
  await page.getByText("calm").tap();
  const value = page.locator('[data-editable-text][contenteditable="true"]');
  const keys = page.getByRole("toolbar", { name: "Editing keys" });
  const key = (name: string) => keys.getByRole("button", { name, exact: true });
  await expect(value).toBeFocused();
  await expect(key("Undo")).toBeDisabled();
  await page.keyboard.press("End");
  await key("Link a node").tap();
  await page.keyboard.type("Breakf");
  await keys.getByRole("option").first().tap();
  await expect(value).toHaveText("calm Breakfast");
  await key("Undo").tap();
  await expect(value).toHaveText("calm [[Breakf");
  await key("Redo").tap();
  await expect(value).toHaveText("calm Breakfast");
  await page.keyboard.press("ControlOrMeta+z");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(value).toHaveText("calm");
  await expect(value).toBeFocused();
});

test("a key pressed in the middle of a composed word keeps the word", async ({ page, request }) => {
  const { text, keys } = await writing(page, request);
  const key = (name: string) => keys.getByRole("button", { name, exact: true });
  const ime = await page.context().newCDPSession(page);
  // As a phone's keyboard writes a word: composed, letter by letter, until the word is over.
  const compose = async (word: string) => {
    for (let n = 1; n <= word.length; n += 1)
      await ime.send("Input.imeSetComposition", {
        text: word.slice(0, n),
        selectionStart: n,
        selectionEnd: n,
      });
  };
  await page.keyboard.type(" #");
  await compose("sto");
  await expect(keys.getByRole("option").last()).toHaveText('Create tag "sto"');
  await key("Back to the keys").tap();
  await expect(text).toHaveText(/^Collect tickets\s?$/);

  await page.keyboard.type("#");
  await compose("sto");
  await keys.getByRole("option").first().tap();
  await expect(page.locator('[data-node-id="keys.1"]').getByText("Stop").first()).toBeVisible();
  await expect(text).toHaveText(/^Collect tickets\s?$/);

  await compose("today");
  await expect(text).toHaveText("Collect tickets today");
  // The word is the text's own before the row is drawn elsewhere, so no keyboard writes it again.
  await page.evaluate(() =>
    document.addEventListener("compositionend", (e) => {
      const row = e.target instanceof Element ? e.target.closest("[data-instance-key]") : null;
      const deep = row?.getAttribute("data-instance-key")?.split("/").length;
      document.body.dataset["ended"] = `${e.data} at ${deep}`;
    }),
  );
  await key("Indent").tap();
  await expect(page.locator("body")).toHaveAttribute("data-ended", "today at 3");
  await expect.poll(async () => (await rows(page))[1]?.[1]).toBe(4);
  await expect(text).toHaveText("Collect tickets today");
  await expect(text).toBeFocused();
  await page.keyboard.type(" too");
  await expect(text).toHaveText("Collect tickets today too");
  await compose("!!");
  await key("Undo").tap();
  await expect(text).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator('[data-node-row="true"]')).toHaveCount(4);
});

test("a text its keyboard is put away from offers nothing until it is written in again @webkit", async ({
  page,
  request,
}) => {
  const { text, keys } = await writing(page, request);
  await page.keyboard.type(" #");
  await expect(keys.getByRole("option").first()).toBeVisible();
  // As a phone's own Done key leaves it.
  await text.evaluate((el: HTMLElement) => el.blur());
  await expect(keys).toHaveCount(0);
  await expect(page.getByRole("option")).toHaveCount(0);
  await text.evaluate((el: HTMLElement) => el.focus());
  await expect(keys.getByRole("option").first()).toBeVisible();
});

test("a word being composed is never taken for a command, nor drawn over @webkit", async ({
  page,
  request,
}) => {
  const { text } = await writing(page, request);
  const all = page.locator('[data-node-row="true"]');
  const count = await all.count();
  // A text drawn anew hears what is composed, and not that it began.
  const kept = await text.evaluate((el) => {
    const words = document.createTextNode(" **cà**");
    el.append(words);
    el.dispatchEvent(
      new InputEvent("input", {
        bubbles: true,
        inputType: "insertCompositionText",
        isComposing: true,
      }),
    );
    // Its Enter, from a keyboard that marks no key as the composition's.
    el.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    return words.isConnected;
  });
  expect(kept).toBe(true);
  await expect(text).toHaveText("Collect tickets **cà**");
  await expect(all).toHaveCount(count);
  await text.dispatchEvent("compositionend");
  await expect(text.locator("strong")).toHaveText("cà");
});

test("a value and its slot agree on whether a word is being composed @webkit", async ({
  page,
  request,
}) => {
  await writing(page, request);
  await act(request, "field.define", { id: "keys.note", name: "note" });
  await act(request, "node.update", {
    id: "keys.day",
    setProps: [{ field: "keys.note", value: { t: "str", v: "calm" } }],
  });
  await page.getByText("calm").tap();
  const value = page.locator('[data-editable-text][contenteditable="true"]');
  await expect(value).toBeFocused();
  const typed = (inputType: string, isComposing: boolean) =>
    value.evaluate(
      (el, init) => void el.dispatchEvent(new InputEvent("input", { bubbles: true, ...init })),
      { inputType, isComposing },
    );
  await typed("insertCompositionText", true);
  await page.keyboard.press("Enter");
  await expect(value, "Enter is the word's").toBeFocused();
  await expect(value).toHaveText("calm");

  // Plain typing says the word is over, whatever else was heard: Enter goes on to a next value.
  await typed("insertText", false);
  await page.keyboard.press("Enter");
  await expect(value).toHaveText("");

  // Nor does a word outlive the editor it was typed in.
  await typed("insertCompositionText", true);
  await value.evaluate((el: HTMLElement) => el.blur());
  await expect(value).toHaveCount(0);
  const slot = page.locator("[data-value-slot]").filter({ hasText: "calm" });
  await slot.focus();
  await page.keyboard.press("Enter");
  await expect(value).toHaveText("calm");
  await typed("insertCompositionText", true);
  await value.evaluate((el: HTMLElement) => el.blur());
  await slot.focus();
  await page.keyboard.press("Enter");
  await expect(value).toBeFocused();
  await expect(page.getByText("calm")).toBeVisible();
});
