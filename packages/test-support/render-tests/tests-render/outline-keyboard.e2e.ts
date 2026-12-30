// Deliberately .e2e.ts: Bun's recursive unit-test discovery must not load it.
//
// The keyboard after a press (DESIGN-UI.md → The outline holds the
// keyboard), end to end in a browser: whatever a press takes away or leaves
// behind, the next key does something. What has the focus goes with what is
// removed, and only a real page tells: a mouse gives a pressed button the
// focus, and the browser says nothing when it takes the button away.
import { FIELD_TYPE_OPTION_IDS, seenOf } from "@kb/model";
import type { APIRequestContext, Locator, Page } from "playwright/test";
import { expect, test } from "./harness-test.ts";

const PAGE = "ok.page";

/** Run kb action `id` over the API, and answer its output. */
async function invoke<T>(request: APIRequestContext, id: string, input: unknown): Promise<T> {
  const response = await request.post("/api/action", { data: { id, input } });
  const receipt = (await response.json()) as { status: string; message?: string; output?: T };
  expect(receipt.status, receipt.message).toBe("succeeded");
  return receipt.output as T;
}

const ref = (v: string) => ({ t: "ref", v });

/** Add a node, with the props `props` lists as field and value. */
async function add(
  request: APIRequestContext,
  id: string,
  text: string,
  parent = PAGE,
  props: readonly (readonly [string, unknown])[] = [],
): Promise<void> {
  await invoke(request, "node.add", {
    id,
    text,
    parent,
    props: props.map(([field, value]) => ({ field, value })),
  });
}

interface Held {
  readonly text: string;
  readonly props: Readonly<Record<string, readonly { readonly v: unknown }[]>>;
}

/** The node `id` as the store holds it. */
const held = async (request: APIRequestContext, id: string): Promise<Held> =>
  (await invoke<{ node: Held }>(request, "node.get", { id })).node;

const row = (scope: Page | Locator, id: string) =>
  scope.locator(`[data-node-row="true"][data-node-id="${id}"]`);
const bullet = (scope: Page | Locator, id: string) => row(scope, id).locator(".bullet-container");
const editor = (scope: Page | Locator, id: string) =>
  row(scope, id).locator('[contenteditable="true"]');
const column = (scope: Page | Locator) => scope.locator("[data-page-keyboard]");

/** Edit row `id`, the caret at the end of its text. */
async function edit(page: Page, id: string): Promise<void> {
  await row(page, id).locator(".node-content").click();
  await expect(editor(page, id)).toBeFocused();
  await page.keyboard.press("End");
}

/** The centre of `locator`, on screen. */
async function centre(locator: Locator): Promise<{ x: number; y: number }> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("not on screen");
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

test.beforeEach(async ({ page, request }) => {
  // Home can see a leaf gain its first child and remember it as open.
  // Build the tree before any outline watches it so the first press opens it.
  await page.goto("about:blank");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await invoke(request, "node.add", { id: PAGE, text: "Keyboard", parent: null });
  await add(request, "ok.tag", "errand", "ok.page", [["sys.f.type", ref("sys.tag")]]);
  await add(request, "ok.a", "alpha");
  await add(request, "ok.b", "bravo");
  await add(request, "ok.b1", "bravo one", "ok.b");
  await add(request, "ok.b2", "bravo two", "ok.b1");
});

test("a pressed bullet leaves the keyboard with the row, and one closed over it takes it", async ({
  page,
}) => {
  await page.goto(`/node/${PAGE}`);
  await expect(column(page)).toBeFocused();
  // With no row in use the page keeps it, and an arrow finds a row.
  await bullet(page, "ok.b").click();
  await expect(row(page, "ok.b1")).toBeVisible();
  await expect(column(page)).toBeFocused();

  await edit(page, "ok.a");
  await bullet(page, "ok.b").click();
  await expect(row(page, "ok.b1")).toHaveCount(0);
  await page.keyboard.type(" on");
  await expect(editor(page, "ok.a")).toHaveText("alpha on");

  // Put back where it was picked up, it leaves the text being typed too.
  const from = await centre(bullet(page, "ok.b"));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 30, from.y + 30, { steps: 5 });
  await page.mouse.move(from.x, from.y - 5, { steps: 5 });
  await page.mouse.up();
  await expect(page.locator('[data-row-drag-ghost="true"]')).toHaveCount(0);
  await page.keyboard.type("!");
  await expect(editor(page, "ok.a")).toHaveText("alpha on!");

  // The row it closes over a row in use is the one in use then.
  await bullet(page, "ok.b").click();
  await edit(page, "ok.b1");
  await bullet(page, "ok.b").click();
  await expect(row(page, "ok.b")).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(row(page, "ok.a")).toBeFocused();
});

test("a mention folded open under a page leaves the keyboard with the row edited", async ({
  page,
  request,
}) => {
  await add(request, "ok.m", "see [[ok.b|bravo]]", "ok.a");
  await add(request, "ok.m1", "under the mention", "ok.m");
  await page.goto("/node/ok.b");
  await page.getByText("References", { exact: false }).last().click();
  await edit(page, "ok.b1");
  await page.locator('[data-node-id="ok.m"] .bullet-container').click();
  await expect(page.getByText("under the mention")).toBeVisible();
  await page.keyboard.type(" on");
  await expect(editor(page, "ok.b1")).toHaveText("bravo one on");
});

test("a tag taken off by its x leaves the keyboard where it was", async ({ page, request }) => {
  await add(request, "ok.t1", "tagged", PAGE, [["sys.f.type", ref("ok.tag")]]);
  await add(request, "ok.t2", "tagged too", PAGE, [["sys.f.type", ref("ok.tag")]]);
  await page.goto(`/node/${PAGE}`);
  const takeOff = async (id: string) => {
    await row(page, id).locator("[data-tag-mark]").hover();
    await row(page, id).locator("[data-tag-remove]").click();
    await expect(row(page, id).locator("[data-tag-mark]")).toHaveCount(0);
  };
  await edit(page, "ok.a");
  await takeOff("ok.t1");
  await page.keyboard.type(" on");
  await expect(editor(page, "ok.a")).toHaveText("alpha on");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(column(page)).toBeFocused();
  await takeOff("ok.t2");
  await expect(column(page)).toBeFocused();
});

test("a checkbox is flipped by Space, Enter and a press on it, by no letter, and keeps the keyboard", async ({
  page,
  request,
}) => {
  await add(request, "ok.f", "packed", PAGE, [
    ["sys.f.type", ref("sys.field")],
    ["sys.f.fieldType", ref(FIELD_TYPE_OPTION_IDS.checkbox)],
  ]);
  await add(request, "ok.c", "crate", PAGE, [["ok.f", { t: "bool", v: false }]]);
  await page.goto(`/node/${PAGE}`);
  await bullet(page, "ok.c").click();
  const value = page.locator('[data-fields-for="ok.c"] [data-value-slot="checkbox"]');
  const flipped = (to: boolean) =>
    expect.poll(async () => (await held(request, "ok.c")).props["ok.f"]).toMatchObject([{ v: to }]);
  await value.getByRole("checkbox").click();
  await flipped(true);
  await expect(value).toBeFocused();
  await page.keyboard.press("Space");
  await flipped(false);
  await expect(value).toBeFocused();
  for (const key of ["x", "4", "F2"]) await page.keyboard.press(key);
  await page.keyboard.press("Enter");
  // Had a letter flipped it, Enter would have flipped it back.
  await flipped(true);
  await expect(value).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(row(page, "ok.c")).toBeFocused();
});

test("a card dropped in another column, and a condition undone, leave the page the keyboard @webkit", async ({
  page,
  request,
}) => {
  await add(request, "ok.s", "stage", PAGE, [
    ["sys.f.type", ref("sys.field")],
    ["sys.f.fieldType", ref(FIELD_TYPE_OPTION_IDS.ref)],
  ]);
  await add(request, "ok.s1", "Todo", "ok.s");
  await add(request, "ok.s2", "Done", "ok.s");
  await add(request, "ok.view", "", "views", [
    ["sys.f.view", ref("sys.view.outline.board")],
    ["sys.f.view.group", ref("ok.s")],
  ]);
  await add(request, "ok.board", "Jobs", PAGE, [["sys.f.views", ref("ok.view")]]);
  await add(request, "ok.j1", "First job", "ok.board", [["ok.s", ref("ok.s1")]]);
  await add(request, "ok.j2", "Second job", "ok.board", [["ok.s", ref("ok.s2")]]);
  await page.goto("/node/ok.board");
  await bullet(page, "ok.j1").dragTo(row(page, "ok.j2"));
  await expect
    .poll(async () => (await held(request, "ok.j1")).props["ok.s"])
    .toMatchObject([{ v: "ok.s2" }]);
  await expect(column(page)).toBeFocused();

  await add(request, "ok.q", "Open work", PAGE, [
    ["sys.f.query", { t: "str", v: "[:find ?id :where [?n :node/id ?id]]" }],
  ]);
  await page.goto("/node/ok.q");
  const builder = page.locator('[data-query-builder="ok.q"]');
  await builder.locator('[data-qb-slot="add-condition"]').first().click();
  for (const pick of ["has tag", "errand"]) {
    await expect(page.locator("input:focus")).toHaveCount(1);
    await page.keyboard.type(pick);
    await expect(page.getByRole("option").first()).toContainText(pick);
    await page.keyboard.press("Enter");
  }
  // The pick goes on to the condition's last slot, which the undo takes away.
  await expect(builder.locator('[data-qb-slot="remove"]')).toBeFocused();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(builder.locator('[aria-label="tag: errand"]')).toHaveCount(0);
  await expect(column(page)).toBeFocused();
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(builder.locator('[aria-label="tag: errand"]')).toHaveCount(1);
});

test("a pane opened beside the others takes the keyboard, from whichever pane it was opened", async ({
  page,
}) => {
  await page.goto(`/node/${PAGE}`);
  const pane = (at: number) => page.locator("[data-pane]").nth(at);
  await bullet(page, "ok.b").click();
  await expect(row(page, "ok.b1")).toBeVisible();
  const opened = async (from: Locator, id: string, count: number) => {
    await bullet(from, id).click({ modifiers: ["Shift"] });
    await expect(page.locator("[data-pane]")).toHaveCount(count);
    const made = page.locator("[data-pane]", {
      has: page.locator(`[data-frame-id="${id}"][data-zoomed-root-header]`),
    });
    await expect(column(made)).toBeFocused();
    return made;
  };
  const second = await opened(pane(0), "ok.b", 2);
  await page.keyboard.press("ArrowDown");
  await expect(row(second, "ok.b1")).toBeFocused();
  const third = await opened(second, "ok.b1", 3);
  await page.keyboard.type("written here");
  await expect(third.locator('[contenteditable="true"]')).toHaveText("written here");
});

/** The page's write of row `ok.a`'s text, over the text `from`. */
function written(from: string, text: string) {
  const node = { id: "ok.a", props: {}, children: [], createdAt: "", updatedAt: "" };
  const seen = seenOf([{ before: { ...node, text: from }, after: { ...node, text } }]);
  return { input: { id: "ok.a", text }, seen };
}

test("a line break is one write, and says nothing of it", async ({ page, request }) => {
  await page.goto(`/node/${PAGE}`);
  await edit(page, "ok.a");
  const writes: { readonly input: unknown; readonly seen: unknown }[] = [];
  page.on("request", (sent) => {
    if (!sent.url().endsWith("/api/action")) return;
    const { id, input, seen } = sent.postDataJSON() as Record<"id" | "input" | "seen", unknown>;
    if (id === "node.update") writes.push({ input, seen });
  });
  await page.keyboard.press("Shift+Enter");
  await expect.poll(async () => (await held(request, "ok.a")).text).toBe("alpha\n");
  await page.keyboard.type("two");
  await expect.poll(async () => (await held(request, "ok.a")).text).toBe("alpha\ntwo");
  await expect(page.locator('[data-kind="error"]')).toHaveCount(0);
  // The break and the word, each written over the text before it.
  expect(writes).toEqual([written("alpha", "alpha\n"), written("alpha\n", "alpha\ntwo")]);
});

test("Enter after a reference picked goes on to the next row, and F2 edits the words", async ({
  page,
  request,
}) => {
  await add(request, "ok.ada", "Ada Lovelace", "ok.b2");
  await page.goto(`/node/${PAGE}`);
  await edit(page, "ok.a");
  await page.keyboard.press("Enter");
  await page.keyboard.type("@Ada Love");
  await expect(page.getByRole("option").first()).toContainText("Ada Lovelace");
  await page.keyboard.press("Enter");
  const picked = page.locator('[data-node-row="true"]', { hasText: "Ada Lovelace" });
  await expect(picked).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator('[contenteditable="true"]:focus')).toHaveText("");
  await page.keyboard.type("bring the book");
  // The page's rows as the store holds them: the row written after the reference.
  const rows = async () =>
    (await invoke<{ node: { children: readonly Held[] } }>(request, "node.get", { id: PAGE })).node
      .children;
  await expect
    .poll(async () => (await rows()).map((each) => each.text))
    .toEqual(["errand", "alpha", "", "bring the book", "bravo"]);
  expect((await held(request, "ok.ada")).text).toBe("Ada Lovelace");

  await page.keyboard.press("Escape");
  await page.keyboard.press("ArrowUp");
  await expect(picked).toBeFocused();
  await page.keyboard.press("F2");
  await page.keyboard.press("End");
  await page.keyboard.type(", Countess");
  await expect
    .poll(async () => (await held(request, "ok.ada")).text)
    .toBe("Ada Lovelace, Countess");
});

test("Enter opens the next row on Home too, and one Escape takes an empty one back", async ({
  page,
  request,
}) => {
  const ids = ["ok.top.a", "ok.top.b", "ok.top.c"];
  for (const id of ids) await invoke(request, "node.add", { id, text: id, parent: null });
  await page.goto(`/node/${PAGE}`);
  await page.getByText("Home", { exact: true }).first().click();

  /** The texts of the rows from the first of them on, as the page shows them. */
  const texts = () =>
    page.locator('[data-node-row="true"][data-node-id]').evaluateAll((rows) => {
      const said = rows.map((each) => each.querySelector(".node-content")?.textContent ?? "");
      return said.slice(said.indexOf("ok.top.a")).map((text) => text.replaceAll("\u200b", ""));
    });
  await edit(page, "ok.top.a");
  await page.keyboard.press("Enter");
  await expect.poll(texts).toEqual(["ok.top.a", "", "ok.top.b", "ok.top.c"]);

  await page.keyboard.press("Escape");
  await expect.poll(texts).toEqual(ids);
  await expect(row(page, "ok.top.a")).toBeFocused();

  // With no row selected, the keys go on below the row they were on last.
  await page.keyboard.press("Escape");
  await expect(row(page, "ok.top.a")).not.toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.type("one");
  await page.keyboard.press("Enter");
  await page.keyboard.type("two");
  await expect.poll(texts).toEqual(["ok.top.a", "one", "two", "ok.top.b", "ok.top.c"]);
});
