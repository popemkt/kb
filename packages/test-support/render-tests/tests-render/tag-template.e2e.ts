// Deliberately .e2e.ts: Bun's recursive unit-test discovery must not load it.
//
// A tag's template on the tag's own page (DESIGN-UI.md → Template on a tag):
// its fields with their defaults and its rows, as one outline edited where it
// is, and what a new node with the tag starts with.
import type { APIRequestContext, Page } from "playwright/test";
import { expect, test } from "./harness-test.ts";

async function act(request: APIRequestContext, id: string, input: Record<string, unknown>) {
  const receipt = await (await request.post("/api/action", { data: { id, input } })).json();
  expect(receipt.status, receipt.message).toBe("succeeded");
  return receipt.output;
}

const PAGE = "tags.template.stop.tag";

/** The caret is in an empty text: a test types quicker than a click makes a row. */
const ready = (page: Page) => expect(page.locator("[contenteditable=true]:focus")).toHaveText("");

/** A tag with two fields on its page; its own content is one row. */
async function stop(page: Page, request: APIRequestContext) {
  await act(request, "field.define", { id: "stop.day", name: "Day" });
  await act(request, "field.define", { id: "stop.meet", name: "Meet at" });
  await act(request, "tag.define", {
    id: "stop.tag",
    name: "Stop",
    fields: ["stop.day", "stop.meet"],
  });
  await act(request, "node.add", { id: "stop.own", text: "About stops", parent: "stop.tag" });
  await page.goto("/node/stop.tag");
  const section = page.locator('[data-node-section="tags.template"]');
  await expect(section).toBeVisible();
  const add = section.getByRole("button", { name: "Type a row, or > for a field" });
  const texts = () =>
    section
      .locator("[data-node-row] .kb-text-row")
      .evaluateAll((all) => all.map((el) => el.textContent));
  const value = (name: string) =>
    section.locator(`[data-field="${name}"] [data-value-slot]`).first();
  const node = async (id: string) => {
    const got = await (
      await request.post("/api/action", { data: { id: "node.get", input: { id } } })
    ).json();
    return got.output?.node;
  };
  return { section, add, texts, value, node };
}

test("the first row typed in it makes the template, and the keyboard stays @webkit", async ({
  page,
  request,
}) => {
  const { add, texts, node } = await stop(page, request);
  await add.click();
  await ready(page);
  await page.keyboard.type("Check the opening times");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Book a table");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await page.keyboard.type("for four");
  await expect.poll(texts).toEqual(["Check the opening times", "Book a table", "for four"]);
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Shift+Tab");
  await expect.poll(async () => (await node(PAGE))?.children.length).toBe(3);
  await page.keyboard.press("ArrowUp");
  await page.keyboard.type("!");
  await expect.poll(texts).toEqual(["Check the opening times", "Book a !table", "for four"]);
});

test("a default typed in a field starts new nodes, before there is a page to hold it", async ({
  page,
  request,
}) => {
  const { value, node, section } = await stop(page, request);
  await value("stop.meet").click();
  await page.keyboard.type("The old pier");
  await page.keyboard.press("Enter");
  await expect(section.locator('[data-field="stop.meet"]').first()).toContainText("The old pier");
  await expect
    .poll(async () => (await node(PAGE))?.props["stop.meet"])
    .toEqual([{ t: "str", v: "The old pier" }]);
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(section.locator('[data-field="stop.meet"]').first()).not.toContainText("pier");
});

test("> adds a field to the tag, and the caret lands in its default", async ({ page, request }) => {
  const { add, node, section } = await stop(page, request);
  await add.click();
  await ready(page);
  await page.keyboard.type(">Weather");
  await page.keyboard.press("Enter");
  await expect(section.locator("[data-tag-field]")).toHaveCount(3);
  await expect.poll(async () => (await node("stop.tag")).props["sys.f.fields"]).toHaveLength(3);
  await expect(page.locator("[data-value-slot]:focus")).toBeVisible();
  await page.keyboard.type("Sunny");
  await page.keyboard.press("Enter");
  await expect(section).toContainText("Sunny");
});

test("arrows go through the page, its template's fields and rows, and back", async ({
  page,
  request,
}) => {
  await act(request, "node.add", { id: "n0", text: "x" });
  const { add, value, texts } = await stop(page, request);
  await add.click();
  await ready(page);
  await page.keyboard.type("First");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Second");
  await expect.poll(texts).toEqual(["First", "Second"]);
  await page.locator('[data-node-row][data-node-id="stop.own"]').first().click();
  await page.keyboard.press("Escape");
  const at = () =>
    page.evaluate(() => {
      const el = document.activeElement;
      return (
        el?.closest("[data-field]")?.getAttribute("data-field") ??
        el?.querySelector(".kb-text-row")?.textContent ??
        el?.tagName
      );
    });
  const seen = [await at()];
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press("ArrowDown");
    seen.push(await at());
  }
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press("ArrowUp");
    seen.push(await at());
  }
  expect(seen).toEqual([
    "About stops",
    "stop.day",
    "stop.meet",
    "First",
    "Second",
    "Second",
    "First",
    "stop.meet",
    "stop.day",
    "About stops",
  ]);
  await expect(value("stop.day")).toBeVisible();
});

test("new notes start with what is typed here, and one written before is asked first", async ({
  page,
  request,
}) => {
  const { add, value, section, node } = await stop(page, request);
  const held = async (id: string) => (await node(id))?.props["stop.meet"];
  await act(request, "node.add", { id: "stop.old", text: "Old", tags: ["stop.tag"] });
  await act(request, "node.add", { id: "stop.said", text: "Said", tags: ["stop.tag"] });
  const own = [{ t: "str", v: "At the hotel" }];
  await act(request, "node.update", {
    id: "stop.said",
    setProps: [{ field: "stop.meet", value: own[0] }],
  });
  await value("stop.meet").click();
  await page.keyboard.type("The old pier");
  await page.keyboard.press("Enter");
  await add.click();
  await ready(page);
  await page.keyboard.type("Book a table");
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await node(PAGE))?.children[0]?.text).toBe("Book a table");

  await act(request, "node.add", { id: "stop.new", text: "New", tags: ["stop.tag"] });
  const starts = [{ t: "str", v: "The old pier" }];
  expect(await held("stop.new")).toEqual(starts);
  expect((await node("stop.new")).children).toHaveLength(1);
  expect(await held("stop.old")).toBeUndefined();

  await section.getByRole("button", { name: "Update 2 notes" }).click();
  const asks = page.getByRole("dialog");
  await expect(asks).toContainText("fill in 1 field on 2 notes?");
  await asks.getByRole("button", { name: "Update" }).click();
  await expect.poll(() => held("stop.old")).toEqual(starts);
  expect(await held("stop.said")).toEqual(own);
});

test("what the template gained waits for the nodes that have the tag", async ({
  page,
  request,
}) => {
  const { add, section } = await stop(page, request);
  for (const id of ["stop.a", "stop.b"])
    await act(request, "node.add", { id, text: id, tags: ["stop.tag"] });
  const update = section.getByRole("button", { name: /^Update/ });
  await expect(update).toHaveCount(0);
  await add.click();
  await ready(page);
  await page.keyboard.type("Book a table");
  await expect(update).toHaveText("Update 2 notes");
  await update.click();
  await page.getByRole("dialog").getByRole("button", { name: "Update" }).click();
  await expect(update).toHaveCount(0);
  await page.goto("/node/stop.a");
  await expect(page.locator("[data-node-row]").first()).toContainText("Book a table");
});

test("rows are taken out, brought back and joined as on any page", async ({ page, request }) => {
  const { add, texts, section } = await stop(page, request);
  await add.click();
  await ready(page);
  await page.keyboard.type("One");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Two");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Three");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Shift+ArrowUp");
  await expect(section.locator("[data-selected='true'], [aria-selected='true']")).not.toHaveCount(
    0,
  );
  await page.keyboard.press("Backspace");
  await expect.poll(texts).toEqual(["One"]);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(texts).toEqual(["One", "Two", "Three"]);
  await section.locator(".kb-text-row", { hasText: "Two" }).first().click();
  await page.keyboard.press("Home");
  await page.keyboard.press("ControlOrMeta+ArrowLeft");
  await page.keyboard.press("Backspace");
  await expect.poll(texts).toEqual(["OneTwo", "Three"]);
});

test("opened on its own, a field added to it is the tag's too", async ({ page, request }) => {
  const { add, node } = await stop(page, request);
  await add.click();
  await ready(page);
  await page.keyboard.type("Book a table");
  await expect.poll(async () => (await node(PAGE))?.children.length).toBe(1);
  await page.goto(`/node/${PAGE}`);
  await page.getByRole("button", { name: "New node" }).click();
  await ready(page);
  await page.keyboard.type(">Weather");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await node("stop.tag")).props["sys.f.fields"]).toHaveLength(3);
  await expect(page.locator("[data-value-slot]:focus")).toBeVisible();
  await page.keyboard.type("Sunny");
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-zoomed-root-header]")).toContainText("Sunny");
});

test("a field of the tag moves and goes from its row, a parent tag's stays", async ({
  page,
  request,
}) => {
  await act(request, "field.define", { id: "place.where", name: "Where" });
  await act(request, "tag.define", { id: "place.tag", name: "Place", fields: ["place.where"] });
  const { section, node } = await stop(page, request);
  await act(request, "node.update", {
    id: "stop.tag",
    setProps: [{ field: "sys.f.extends", value: { t: "ref", v: "place.tag" } }],
  });
  expect((await node("stop.tag")).props["sys.f.extends"]).toHaveLength(1);
  const rows = () =>
    section
      .locator("[data-tag-field]")
      .evaluateAll((all) => all.map((el) => el.getAttribute("data-tag-field")));
  await expect.poll(rows).toEqual(["stop.day", "stop.meet", "place.where"]);
  const where = section.locator('[data-tag-field="place.where"]');
  await expect(where).toContainText("#Place");
  await expect(where.getByRole("button", { name: /Remove field/ })).toHaveCount(0);
  await section.locator('[data-tag-field="stop.day"]').hover();
  await section.getByRole("button", { name: "Move Day down" }).click();
  await expect.poll(rows).toEqual(["stop.meet", "stop.day", "place.where"]);
  await section.locator('[data-tag-field="stop.day"]').hover();
  await section.getByRole("button", { name: "Remove field Day from this tag" }).click();
  await expect.poll(rows).toEqual(["stop.meet", "place.where"]);
  await expect.poll(async () => (await node("stop.tag")).props["sys.f.fields"]).toHaveLength(1);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test("the template is written by touch @webkit", async ({ page, request }) => {
    const { add, texts, value, section } = await stop(page, request);
    await add.tap();
    await ready(page);
    await page.keyboard.type("Book a table");
    await expect.poll(texts).toEqual(["Book a table"]);
    await value("stop.meet").tap();
    await page.keyboard.type("The old pier");
    await page.keyboard.press("Enter");
    await expect(section.locator('[data-field="stop.meet"]').first()).toContainText("The old pier");
    await section.scrollIntoViewIfNeeded();
  });
});
