// Deliberately .e2e.ts: Bun's recursive unit-test discovery must not load it.
//
// A node command and a picker step written as data (DESIGN-UI.md → The node
// menu), end to end: the test kit's example extension, installed and trusted
// in the scratch root, adds "Link to a note…" to the node menu. Its `when` is
// a query node, so a note is not offered it; on a plain row it opens its
// step, whose candidates are another query node's answer; and the pick
// calls kb's own `node.update` through the page's invoke path, which adds
// the note picked to the row's `links` field.
import type { APIRequestContext, Locator, Page } from "playwright/test";
import { expect, settledBox, test } from "./harness-test.ts";

test.use({ harnessOptions: { example: true } });

const ROOT = "render.fixture.root";
const NOTED = "example.noted";
const LINKS = "example.f.links";
const COMMAND = "Link to a note…";

/** Run kb action `id` over the API, and answer its output. */
async function invoke<T>(request: APIRequestContext, id: string, input: unknown): Promise<T> {
  const response = await request.post("/api/action", { data: { id, input } });
  const receipt = (await response.json()) as { status: string; message?: string; output?: T };
  expect(receipt.status, receipt.message).toBe("succeeded");
  if (receipt.output === undefined) throw new Error(`${id} answered nothing`);
  return receipt.output;
}

/** A new last child of the fixture root. */
async function add(
  request: APIRequestContext,
  input: { text: string; tags?: string[] },
): Promise<string> {
  return (await invoke<{ id: string }>(request, "node.add", { ...input, parent: ROOT })).id;
}

/** The values the store holds for `field` on `id`. */
async function valuesOf(request: APIRequestContext, id: string, field: string): Promise<unknown> {
  const { node } = await invoke<{ node: { props: Record<string, unknown> } }>(request, "node.get", {
    id,
    depth: 0,
  });
  return node.props[field] ?? [];
}

/** The node menu, opened by ⌘K on the row of `id` once a press on `target` has selected it. */
async function menuOn(page: Page, id: string, target: Locator): Promise<Locator> {
  await target.click();
  await expect(page.locator(`[data-node-id="${id}"][data-active="true"]`)).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  const menu = page.getByRole("dialog", { name: "Node commands" });
  await expect(menu).toBeVisible();
  return menu;
}

test("a command and a step written as data link a row to the note picked", async ({
  page,
  request,
}) => {
  const alpha = await add(request, { text: "Alpha note", tags: [NOTED] });
  await add(request, { text: "Beta note", tags: [NOTED] });
  const row = await add(request, { text: "A plain row" });
  await page.goto(`/node/${ROOT}`);

  // A note is not offered it: its `when` query answers only rows that are no note.
  const note = page.locator(`[data-node-id="${alpha}"] [data-example="note"]`);
  let menu = await menuOn(page, alpha, note);
  await expect(menu.getByRole("option", { name: "Add tag" })).toBeVisible();
  await expect(menu.getByRole("option", { name: COMMAND })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();

  // A plain row is, among the shell's own "make" rows.
  menu = await menuOn(page, row, page.locator(`[data-node-id="${row}"] .node-content`).first());
  await expect(menu.getByRole("option", { name: COMMAND })).toBeVisible();
  await page.keyboard.type("link to a note");
  await page.keyboard.press("Enter");

  // Its step: the notes, by their text, from the step's query node.
  const step = page.getByRole("dialog", { name: "Link to a note" });
  await expect(step).toBeVisible();
  await expect(step.getByPlaceholder("Search the notes…")).toBeVisible();
  await expect(step.getByRole("option")).toHaveText(["Alpha note", "Beta note"]);
  await page.keyboard.type("alpha");
  await page.keyboard.press("Enter");
  await expect(step).toBeHidden();

  // The pick is node.update's: the note is the row's link.
  await expect.poll(() => valuesOf(request, row, LINKS)).toEqual([{ t: "ref", v: alpha }]);
});

for (const screen of [
  { name: "a phone", viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
  { name: "a side panel", viewport: { width: 420, height: 800 } },
]) {
  const { name, ...use } = screen;
  test.describe(`on ${name}`, () => {
    // Reduced motion too: a style that changes as the menu opens must not keep it from the focus.
    test.use({ ...use, contextOptions: { reducedMotion: "reduce" } });

    test("the menu of the lowest row in view is in view, down to Delete", async ({
      page,
      request,
    }) => {
      const parent = await add(request, { text: "A long list" });
      const rows: string[] = [];
      for (let i = 1; i <= 40; i++) {
        const { id } = await invoke<{ id: string }>(request, "node.add", {
          text: `Row ${i}`,
          parent,
        });
        rows.push(id);
      }
      await page.goto(`/node/${parent}`);
      const { width, height } = screen.viewport;
      const block = (id: string) => page.locator(`[data-node-id="${id}"]`).first();
      await expect(block(rows[0] ?? "")).toBeVisible();
      let lowest = "";
      for (const id of rows) {
        const box = (await block(id).count()) === 0 ? null : await block(id).boundingBox();
        if (box !== null && box.y + box.height <= height) lowest = id;
      }
      await block(lowest).locator(".bullet-container").first().click({ button: "right" });

      const menu = page.getByRole("dialog", { name: "Node commands" });
      await expect(menu).toBeVisible();
      const box = await settledBox(menu);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      expect(box.y + box.height).toBeLessThanOrEqual(height);

      // A finger is shown the commands; a keyboard is ready to filter them.
      const filter = menu.getByRole("textbox");
      await expect("hasTouch" in use ? menu : filter).toBeFocused();
      // A key typed there is the filter's either way, never the row's the menu is about.
      const typed = await settledBox(filter);
      await page.keyboard.type("del");
      await expect(filter).toHaveValue("del");
      await expect(menu.getByRole("option", { name: "Add tag" })).toHaveCount(0);
      // Fewer commands move the list's end, not the filter.
      expect((await settledBox(filter)).y).toBe(typed.y);
      await filter.fill("");

      await menu.getByRole("option", { name: "Delete node" }).click();
      await expect(block(lowest)).toHaveCount(0);
    });
  });
}
