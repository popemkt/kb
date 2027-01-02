// Deliberately .e2e.ts: Bun's recursive unit-test discovery must not load it.
//
// Trash on the page (DESIGN-UI.md → Trash), end to end in a browser over a
// store that keeps what is deleted: a deleted row goes there, undo or Restore
// puts it back in its place, and it is deleted for good only once a person has
// read what still refers to it. A row dragged onto Trash in the sidebar goes
// there as a delete puts it, and comes out where it is dropped. A finger has
// no undo key, so what it deletes says where it went. Today comes out of it for
// a person who asks for today, and for no page that only loads.
import type { APIRequestContext, Locator, Page } from "playwright/test";
import { extensionNodeId, present, SYSTEM_IDS } from "@kb/model";
import { Fingers } from "./fingers.ts";
import { expect, test } from "./harness-test.ts";

const ROOT = "render.fixture.root";
const BEFORE = "render.trash.before";
/** Of an id's shape, or a reference that kept a name reads as plain words once the node is gone. */
const BOOK = "01KZZZZZZZZZZZZZZZZZZZB00K";
const NOTE = "render.trash.note";
const { trash, trashEnabledField } = SYSTEM_IDS;

/** What a test does to the store its page is over, and reads of it, as that page's person. */
class Store {
  readonly #request: APIRequestContext;
  readonly #url: string;

  constructor(request: APIRequestContext, url: string) {
    this.#request = request;
    this.#url = url;
  }

  async invoke<T>(id: string, input: unknown): Promise<T> {
    const response = await this.#request.post("/api/action", {
      data: { id, input, actor: "human", approved: true },
      headers: { Origin: this.#url },
    });
    const receipt = (await response.json()) as { status: string; message?: string; output: T };
    expect(receipt.status, receipt.message).toBe("succeeded");
    return receipt.output;
  }

  /** The ids of the children of `id`, in order. */
  async childrenOf(id: string): Promise<string[]> {
    const { node } = await this.invoke<{ node: { children?: { id: string }[] } }>("node.get", {
      id,
      depth: 1,
    });
    return (node.children ?? []).map((child) => child.id);
  }

  /** The rows of this file under the fixture's root, in order. */
  async rows(): Promise<string[]> {
    return (await this.childrenOf(ROOT)).filter((id) => [BEFORE, BOOK, NOTE].includes(id));
  }
}

const it = test.extend<{ store: Store }>({
  /** Deletes go to Trash there, and a book with a page under it stands between two rows, the last naming it. */
  store: async ({ request, harness, page }, provide) => {
    // No page watches the rows being made: each loads as it was left.
    await page.goto("about:blank");
    const store = new Store(request, new URL(harness.url).origin);
    await store.invoke("node.update", {
      id: extensionNodeId("core"),
      setProps: [{ field: trashEnabledField, value: { t: "bool", v: true } }],
    });
    for (const row of [
      { id: BEFORE, text: "The row before", parent: ROOT },
      { id: BOOK, text: "A book on type", parent: ROOT },
      { id: "render.trash.page", text: "Its first page", parent: BOOK },
      { id: NOTE, text: `Read [[${BOOK}|A book on type]] again`, parent: ROOT },
    ])
      await store.invoke("node.add", row);
    await provide(store);
  },
});

const row = (page: Page, id: string) =>
  page.locator(`[data-node-row="true"][data-node-id="${id}"]`);
const bullet = (page: Page, id: string) => row(page, id).locator(".bullet-container");
/** The sidebar's way to Trash, which takes rows dropped on it. */
const place = (page: Page) => page.locator(`[data-drop-node="${trash}"]`);
const toast = (page: Page) => page.locator(".kb-toast");
/** The state the note's reference to the book is drawn in. */
const reference = (page: Page) => row(page, NOTE).locator("[data-ref-state]");

/** Select row `id`, with the keyboard on it. */
async function select(page: Page, id: string): Promise<void> {
  await row(page, id).locator(".node-content").click();
  await page.keyboard.press("Escape");
  await expect(row(page, id)).toHaveAttribute("aria-selected", "true");
}

async function centre(locator: Locator): Promise<{ x: number; y: number }> {
  const box = present(await locator.boundingBox(), "a box on screen");
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

const heightOf = async (locator: Locator): Promise<number> =>
  present(await locator.boundingBox(), "a box on screen").height;

/** Press the bullet of `id` and carry it to `to`, still pressed. */
async function carry(page: Page, id: string, to: { x: number; y: number }): Promise<void> {
  const from = await centre(bullet(page, id));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x, from.y - 12, { steps: 3 });
  await page.mouse.move(to.x, to.y, { steps: 8 });
}

it("what is deleted goes to Trash, and undo or Restore puts it back in its place", async ({
  page,
  store,
}) => {
  const placed = await store.rows();
  await page.goto(`/node/${ROOT}`);
  await select(page, BOOK);
  await page.keyboard.press("Delete");
  await expect(row(page, BOOK)).toHaveCount(0);
  await expect.poll(() => store.childrenOf(trash)).toEqual([BOOK]);
  // The row beside it is selected, and what names it says where it is.
  await expect(row(page, BEFORE)).toHaveAttribute("aria-selected", "true");
  await expect(reference(page)).toHaveAttribute("title", "In Trash");

  await page.keyboard.press("ControlOrMeta+z");
  await expect(row(page, BOOK)).toBeVisible();
  await expect(reference(page)).toHaveCount(0);
  await expect.poll(() => store.rows()).toEqual(placed);

  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect.poll(() => store.childrenOf(trash)).toEqual([BOOK]);
  await place(page).click();
  const held = page.getByRole("row").filter({ has: row(page, BOOK) });
  // Where it was, and what refers to it.
  await expect(held).toContainText("Fixture root");
  await expect(held).toContainText("Read A book on type again");
  await held.hover();
  await held.getByRole("button", { name: "Restore" }).click();
  await expect(row(page, BOOK)).toHaveCount(0);
  await expect(toast(page)).toContainText("Restored to Fixture root");
  await expect.poll(() => store.rows()).toEqual(placed);
});

it("what is in Trash is deleted for good only once a person has read what refers to it", async ({
  page,
  store,
}) => {
  await page.goto(`/node/${ROOT}`);
  await select(page, BOOK);
  await page.keyboard.press("Delete");
  await place(page).click();
  await select(page, BOOK);
  await page.keyboard.press("Delete");

  const asked = page.getByRole("dialog", { name: "Delete for good" });
  await expect(asked).toContainText("A book on type");
  await expect(asked).toContainText("Still referred to by");
  await expect(asked.getByText("Read A book on type again")).toBeVisible();
  await expect(asked.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(asked).toHaveCount(0);
  await expect(row(page, BOOK)).toHaveAttribute("aria-selected", "true");
  expect(await store.childrenOf(trash)).toEqual([BOOK]);

  await page.keyboard.press("Delete");
  await asked.getByRole("button", { name: "Delete for good" }).click();
  await expect(asked).toHaveCount(0);
  await expect(toast(page)).toContainText("Deleted A book on type for good");
  await expect(toast(page).getByRole("button", { name: "Undo" })).toHaveCount(0);
  await expect(row(page, BOOK)).toHaveCount(0);
  await expect.poll(() => store.childrenOf(trash)).toEqual([]);

  // Nor does the move that put it in Trash come back.
  await page.keyboard.press("ControlOrMeta+z");
  await expect(toast(page).filter({ hasText: "Could not undo" })).toContainText("is gone");
  await page.goBack();
  await expect(reference(page)).toHaveAttribute("title", "Deleted");
});

it("the question approves nothing before it is read, and keeps the keyboard when it is asked again", async ({
  page,
  store,
}) => {
  await store.invoke("node.delete", { id: BEFORE });
  await store.invoke("node.delete", { id: BOOK });
  await page.goto(`/node/${trash}`);
  const read = Promise.withResolvers<void>();
  await page.route("**/api/action", async (route) => {
    if (route.request().postData()?.includes('"trash.list"') === true) await read.promise;
    await route.fallback();
  });
  await page.getByRole("button", { name: "Empty Trash" }).click();

  const asked = page.getByRole("dialog", { name: "Delete for good" });
  const cancel = asked.getByRole("button", { name: "Cancel" });
  const approve = asked.getByRole("button", { name: "Delete for good" });
  await expect(cancel).toBeFocused();
  await expect(asked).toHaveCSS("opacity", "1");
  await expect(approve).toHaveCount(0);
  const at = await cancel.boundingBox();
  read.resolve();
  await expect(approve).toBeVisible();
  expect((await cancel.boundingBox())?.x).toBe(at?.x);
  await expect(asked.locator('[data-purge="count"]')).toHaveText("3 nodes");

  await store.invoke("node.update", { id: BOOK, text: "A book on ink" });
  await approve.click();
  await expect(asked.getByRole("alert")).toContainText("A book on ink");
  await expect(cancel).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(approve).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(asked).toHaveCount(0);
  await expect(toast(page)).toContainText("Deleted 3 nodes for good");
  expect(await store.childrenOf(trash)).toEqual([]);
});

it("a value kb keeps of a row in Trash is read and followed, and nothing edits it", async ({
  page,
  store,
}) => {
  await store.invoke("node.delete", { id: BOOK });
  const kept = () =>
    store.invoke<{ node: { props?: Record<string, unknown> } }>("node.get", { id: BOOK });
  const before = (await kept()).node.props;
  const quiet = async () => {
    await expect(page.locator('[data-editing="true"]')).toHaveCount(0);
    await expect(page.getByRole("dialog")).toHaveCount(0);
  };

  await page.goto(`/node/${trash}`);
  const cells = page
    .getByRole("row")
    .filter({ has: row(page, BOOK) })
    .locator("[data-field-values]");
  await expect(cells).toHaveCount(3);
  // A date points nowhere here: a press on it edits any other one.
  await cells.nth(1).locator("[data-value-slot]").click();
  await quiet();
  for (const cell of await cells.all()) {
    await cell.locator("[data-value-slot]").focus();
    for (const key of ["Enter", "7", "Backspace"]) await page.keyboard.press(key);
    await quiet();
  }
  await expect(row(page, BOOK)).toBeVisible();
  // A press on a reference follows it.
  await cells.getByText("Fixture root").click();
  await expect(page).toHaveURL(new RegExp(`/node/${ROOT}$`));

  // On its own page the same, until Edit is pressed. The bar over it says it is in Trash,
  // so what kb keeps of that is behind the page's one "+N".
  await page.goto(`/node/${BOOK}`);
  const since = page.locator(`[data-field-values="${SYSTEM_IDS.trashAtField}"]`);
  const more = page.locator("[data-tucked-fields]");
  await expect(more).toBeVisible();
  await expect(since).toHaveCount(0);
  await expect(page.locator("#kb-main").getByText(/was (under|at)/)).toHaveCount(0);
  await more.click();
  await page.getByRole("button", { name: "in Trash since" }).click();
  await since.locator("[data-value-slot]").click();
  await quiet();
  await page.getByRole("button", { name: "Edit", exact: true }).first().click();
  await since.locator("[data-value-slot]").click();
  await expect(page.locator('[data-editing="true"]')).toHaveCount(1);
  await page.keyboard.press("Escape");
  expect((await kept()).node.props).toEqual(before);
});

it("Tab goes on from a row in Trash to what can be done with it, and no key moves it", async ({
  page,
  store,
}) => {
  await store.invoke("node.delete", { id: BEFORE });
  await store.invoke("node.delete", { id: BOOK });
  await page.goto(`/node/${trash}`);
  const actions = page.getByRole("row").filter({ has: row(page, BOOK) });
  const held = await store.childrenOf(trash);
  const under = await store.childrenOf(BOOK);

  await select(page, BOOK);
  await page.keyboard.press("Tab");
  await expect(actions.getByRole("button", { name: "Restore" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(actions.getByRole("button", { name: "Delete for good" })).toBeFocused();

  await row(page, BOOK).locator(".node-content").click();
  await expect(row(page, BOOK).locator('[contenteditable="true"]')).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await expect(actions.getByRole("button", { name: "Restore" })).toBeFocused();
  expect(await store.childrenOf(trash)).toEqual(held);
  expect(await store.childrenOf(BOOK)).toEqual(under);
});

it("the search goes to Trash by its name, and leaves the page it is opened over where it is", async ({
  page,
  store,
}) => {
  await page.goto(`/node/${BOOK}`);
  await expect(row(page, "render.trash.page")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("trash");
  const found = page.getByRole("dialog").getByRole("option");
  await expect(found.first()).toContainText("Go to Trash");
  await expect(found.filter({ hasText: "Table" })).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/node/${trash}$`));
  expect(await store.childrenOf(trash)).toEqual([]);

  // Where the page has been lists the book, and not Trash, which has a row of its own.
  await expect(place(page)).toBeVisible();
  const sidebar = page.locator("aside");
  await expect(sidebar.getByRole("button", { name: "A book on type" })).toBeVisible();
  await expect(sidebar.getByRole("button", { name: "Trash", exact: true })).toHaveCount(1);
});

it("a row dragged onto Trash goes there, and one dragged out of it lands where it is dropped", async ({
  page,
  store,
}) => {
  await page.setViewportSize({ width: 1400, height: 1200 });
  await page.goto(`/node/${ROOT}`);
  const placed = await store.rows();
  await expect(row(page, NOTE)).toBeVisible();
  await carry(page, BOOK, await centre(place(page)));
  await expect(place(page)).toHaveAttribute("data-drop-lit", "");
  await page.mouse.up();
  await expect(row(page, BOOK)).toHaveCount(0);
  await expect.poll(() => store.childrenOf(trash)).toEqual([BOOK]);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => store.rows()).toEqual(placed);

  // Again, and out of Trash in a pane beside, to stand before the first of the rows.
  await carry(page, BOOK, await centre(place(page)));
  await page.mouse.up();
  await expect.poll(() => store.childrenOf(trash)).toEqual([BOOK]);
  await bullet(page, NOTE).click({ modifiers: ["Shift"] });
  await expect(page.locator("[data-pane-tab]")).toHaveCount(2);
  await place(page).click();
  await expect(row(page, BOOK)).toBeVisible();
  const text = present(await row(page, BEFORE).locator(".node-content").boundingBox(), "its text");
  await carry(page, BOOK, { x: text.x - 12, y: text.y + 2 });
  await page.mouse.up();
  await expect.poll(() => store.rows()).toEqual([BOOK, BEFORE, NOTE]);
  expect(await store.childrenOf(trash)).toEqual([]);
});

it("today in Trash comes out for a new node, and not for a page that loads", async ({
  page,
  store,
}) => {
  await store.invoke("extension.switch", { name: "days", on: true });
  const { id: today, made } = await store.invoke<{ id: string; made: string[] }>(
    "ext.days.today",
    {},
  );
  const journal = present(made[0], "the journal, made first");
  await store.invoke("node.delete", { id: journal });
  await page.goto("/");
  await expect(row(page, ROOT)).toBeVisible();
  await expect(page).toHaveURL(/\/$/u);
  await expect(row(page, journal)).toHaveCount(0);
  expect(await store.childrenOf(trash)).toEqual([journal]);
  await expect(toast(page)).toHaveCount(0);

  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("Add node");
  await expect(page.getByRole("option", { name: "Add node", exact: true })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(toast(page)).toHaveText("Restored Daily notes from Trash");
  await expect(row(page, today)).toBeVisible();
  await expect.poll(() => store.childrenOf(trash)).toEqual([]);
  await expect.poll(() => store.childrenOf(today)).toHaveLength(1);
});

it("the mark of what is in Trash keeps to the line of the name's last word", async ({
  page,
  store,
}) => {
  await store.invoke("node.delete", { id: BOOK });
  await page.goto(`/node/${ROOT}`);
  await expect(reference(page)).toBeVisible();
  // However the name wraps, its last line is never narrower than its last word.
  const { word, lines } = await reference(page).evaluate((name) => {
    const { parentElement: block, firstChild: text } = name;
    const written = text?.textContent;
    if (block === null || text === null || typeof written !== "string")
      throw new Error("no name to measure");
    const last = document.createRange();
    last.setStart(text, written.lastIndexOf(" ") + 1);
    last.setEnd(text, written.length);
    return {
      word: last.getBoundingClientRect().width,
      lines: Array.from({ length: 120 }, (_, i) => {
        block.style.maxWidth = `${60 + i * 2}px`;
        return [...name.getClientRects()].at(-1)?.width ?? 0;
      }),
    };
  });
  expect(word).toBeGreaterThan(0);
  expect(Math.min(...lines)).toBeGreaterThanOrEqual(word);
});

it("the mark of what is in Trash is drawn in the device's own colours too", async ({
  page,
  store,
}) => {
  await store.invoke("node.delete", { id: BOOK });
  await page.emulateMedia({ forcedColors: "active" });
  await page.goto(`/node/${ROOT}`);
  const paint = await reference(page).evaluate((name) => ({
    mark: getComputedStyle(name, "::after").backgroundColor,
    ground: getComputedStyle(document.body).backgroundColor,
    ink: getComputedStyle(name).color,
  }));
  expect(paint.mark).toBe(paint.ink);
  expect(paint.mark).not.toBe(paint.ground);
});

it.describe("with a finger", () => {
  it.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  it("Restore names the node it takes out, and every answer is tall enough to press", async ({
    page,
    store,
  }) => {
    await store.invoke("node.delete", { id: BOOK });
    await page.goto(`/node/${BOOK}`);
    await page.getByRole("button", { name: "Delete for good" }).tap();
    const question = page.getByRole("dialog");
    for (const name of ["Cancel", "Delete for good"])
      expect(await heightOf(question.getByRole("button", { name }))).toBeGreaterThanOrEqual(32);
    await question.getByRole("button", { name: "Cancel" }).tap();

    await page.goto("/node/render.trash.page");
    const restore = page.getByRole("button", { name: "Restore A book on type" });
    expect(await heightOf(restore)).toBeGreaterThanOrEqual(32);
    await restore.tap();
    await expect.poll(() => store.childrenOf(trash)).toEqual([]);
  });

  it("the menu says where a row goes, and what was done offers it back", async ({
    page,
    store,
  }) => {
    const placed = await store.rows();
    await page.goto(`/node/${ROOT}`);
    await expect(row(page, BOOK)).toBeVisible();
    await row(page, BOOK).evaluate((el) => el.scrollIntoView({ block: "center" }));
    const at = await centre(bullet(page, BOOK));
    const fingers = await Fingers.on(page);
    await fingers.touch(at);
    const menu = page.locator('[data-palette-list="true"]');
    await expect(menu).toBeVisible();
    await fingers.lift();
    // The menu keeps the lift's own click; a tap after it is the person's.
    await page.waitForTimeout(500);
    await menu.getByRole("option", { name: "Move to Trash" }).tap();
    await expect(row(page, BOOK)).toHaveCount(0);
    await expect(toast(page)).toContainText("Moved to Trash");
    await toast(page).getByRole("button", { name: "Undo" }).tap();
    await expect(row(page, BOOK)).toBeVisible();
    await expect.poll(() => store.rows()).toEqual(placed);
  });
});
