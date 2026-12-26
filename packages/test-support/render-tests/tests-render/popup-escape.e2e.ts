// Deliberately .e2e.ts: Bun's recursive unit-test discovery must not load it.
//
// One Escape closes whatever is open over the page (DESIGN-UI.md → Popovers
// dismiss one way), in a browser, where the focus is the browser's own: each
// kind of popup is opened as a person opens it, Escape is pressed once, and
// the popup is gone with the keyboard back where it was. Those the keyboard
// may have left, by a press on nothing or before the popup took it, close too.
import type { APIRequestContext, Locator, Page } from "playwright/test";
import { expect, test } from "./harness-test.ts";

const ROOT = "render.fixture.root";
const ROW = "esc.row";

const ref = (v: string) => ({ t: "ref", v });
const str = (v: string) => ({ t: "str", v });

async function invoke(request: APIRequestContext, id: string, input: unknown): Promise<void> {
  const response = await request.post("/api/action", { data: { id, input } });
  const receipt = (await response.json()) as { status: string; message?: string };
  expect(receipt.status, receipt.message).toBe("succeeded");
}

/** Open a popup, press Escape once, and it is gone. */
async function closesOnEscape(page: Page, popup: Locator, open: () => Promise<void>) {
  await open();
  await expect(popup).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(popup).toBeHidden();
}

/** Take the keyboard out of whatever has it, as a press on nothing does. */
const looseFocus = (page: Page) =>
  page.evaluate(() => {
    window.dispatchEvent(new PointerEvent("pointerup"));
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });

/** The row, in sight on its parent's page. */
async function rowOf(page: Page): Promise<Locator> {
  await page.goto(`/node/${ROOT}`);
  const row = page.locator(`[data-node-row="true"][data-node-id="${ROW}"]`);
  await row.scrollIntoViewIfNeeded();
  return row;
}

/** The text of the row being edited, and that the keyboard is in it. */
async function editing(page: Page, text: string) {
  await expect(page.locator("[contenteditable=true]:focus")).toHaveText(text);
}

test.beforeEach(async ({ page, request }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await invoke(request, "node.add", { id: ROW, text: "A row", parent: ROOT });
});

test("in a row being typed in: the lists, and a command's step", async ({ page }) => {
  await (await rowOf(page)).locator(".node-content").click();
  await page.keyboard.press("End");

  const list = page.getByRole("listbox");
  for (const trigger of ["/", "#", "@", "[["]) {
    await closesOnEscape(page, list, () => page.keyboard.type(` ${trigger}`));
    await editing(page, `A row ${trigger}`);
    for (const _ of ` ${trigger}`) await page.keyboard.press("Backspace");
  }

  // A command opened straight at its step has no list of commands behind it.
  const step = page.getByRole("dialog", { name: "Add tag" });
  await closesOnEscape(page, step, async () => {
    await page.keyboard.type(" /tag");
    await page.getByRole("option", { name: "Add tag" }).first().click();
    await expect(step).toContainText("esc close");
  });
  await page.keyboard.type("and on");
  await editing(page, "A row and on");
});

test("when an extension that drives pages from the keyboard takes the Escape", async ({ page }) => {
  // It keeps the key from the page and takes the focus out of the text.
  await page.addInitScript(() => {
    window.addEventListener(
      "keydown",
      (e) => {
        const text = document.activeElement;
        if (e.key !== "Escape" || !e.isTrusted || !(text instanceof HTMLElement)) return;
        if (!text.isContentEditable && !(text instanceof HTMLInputElement)) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        text.blur();
      },
      true,
    );
  });
  // No hand is as quick as this one: a person's Escape comes once the key before it is answered.
  const answered = () => page.evaluate(() => new Promise((done) => setTimeout(done, 20)));
  const row = await rowOf(page);
  await row.locator(".node-content").click();
  await page.keyboard.press("End");
  for (const trigger of ["/", "[["]) {
    await closesOnEscape(page, page.getByRole("listbox"), async () => {
      await page.keyboard.type(` ${trigger}`);
      await answered();
    });
    await page.keyboard.type("on");
    await editing(page, `A row ${trigger}on`);
    for (const _ of ` ${trigger}on`) await page.keyboard.press("Backspace");
    await editing(page, "A row");
  }
  await answered();
  // With no popup open it is the row's: the row is selected, and the keys are its own.
  await page.keyboard.press("Escape");
  await expect(row).toBeFocused();

  const search = page.getByRole("dialog", { name: "Search and open" });
  await closesOnEscape(page, search, () =>
    page.getByRole("button", { name: "Open search palette" }).click(),
  );
});

test("no Escape is heard when somebody else moves the row being written in", async ({
  page,
  request,
}) => {
  // The page draws the row at its new place, and the browser takes the focus out on the way.
  const above = async (id: string) => {
    await invoke(request, "node.update", { id, position: 0 });
    await expect(page.locator(`[data-node-row="true"]`).first()).toHaveAttribute(
      "data-node-id",
      id,
    );
  };
  await invoke(request, "field.define", { name: "said", id: "esc.said" });
  const setProps = [{ field: "esc.said", value: str("first") }];
  await invoke(request, "node.update", { id: ROW, setProps });
  for (const id of ["esc.one", "esc.two"])
    await invoke(request, "node.add", { id, text: "Another", parent: ROOT });

  const row = await rowOf(page);
  await row.locator(".node-content").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" and");
  await above("esc.one");
  await page.keyboard.type(" on");
  await editing(page, "A row and on");

  await page.keyboard.press("ControlOrMeta+ArrowDown");
  const value = page.locator('[data-field-values="esc.said"] [data-value-slot]');
  await value.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("End");
  await page.keyboard.type(" and");
  await above("esc.two");
  await page.keyboard.type(" on");
  await editing(page, "first and on");
});

test("over the page: a row's menu and the search", async ({ page }) => {
  const row = await rowOf(page);
  // A step picked from the menu's own commands goes back to them first.
  const step = page.getByRole("dialog", { name: "Add tag" });
  const menu = page.getByRole("dialog", { name: "Node commands" });
  await closesOnEscape(page, step, async () => {
    await row.locator("button").first().click({ button: "right" });
    await expect(menu).toBeVisible();
    await page.keyboard.type("add tag");
    await page.keyboard.press("Enter");
    await expect(step).toContainText("esc back");
  });
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();

  const search = page.getByRole("dialog", { name: "Search and open" });
  const openSearch = () => page.getByRole("button", { name: "Open search palette" }).click();
  await closesOnEscape(page, search, openSearch);
  await closesOnEscape(page, search, async () => {
    await openSearch();
    await expect(search).toBeVisible();
    await looseFocus(page);
  });
});

test("in a value: its options, its nodes and its calendar", async ({ page, request }) => {
  const field = async (id: string, type: string, value: object) => {
    await invoke(request, "field.define", { name: id.slice(4), id });
    await invoke(request, "node.update", {
      id,
      setProps: [{ field: "sys.f.fieldType", value: ref(type) }],
    });
    await invoke(request, "node.update", { id: ROW, setProps: [{ field: id, value }] });
  };
  await field("esc.about", "sys.ft.ref", ref(ROOT));
  await field("esc.due", "sys.ft.date", str("2026-12-30"));
  await field("esc.stage", "sys.ft.ref", ref(ROOT));
  await invoke(request, "node.add", { id: "esc.idea", text: "Idea", parent: "esc.stage" });

  await page.goto(`/node/${ROW}`);
  for (const [id, popup] of [
    ["esc.stage", page.getByRole("listbox")],
    ["esc.about", page.getByRole("listbox")],
    ["esc.due", page.locator("[data-date-editor]")],
  ] as const) {
    const value = page.locator(`[data-field-values="${id}"] [data-value-slot]`).first();
    await closesOnEscape(page, popup, async () => {
      await value.focus();
      await page.keyboard.press("Enter");
    });
  }
});

test("on a page: the bar behind its gear, and a tag's list of fields", async ({
  page,
  request,
}) => {
  await page.goto(`/node/${ROW}`);
  const gear = page.getByRole("button", { name: "View options" });
  const bar = page.locator(`[data-view-toolbar="true"][data-frame-id="${ROW}"]`);
  const openBar = async () => {
    await page.locator('[data-zoom-title="true"]').hover();
    await gear.click();
  };
  await closesOnEscape(page, bar, openBar);
  await expect(gear).toBeFocused();
  await closesOnEscape(page, bar, async () => {
    await openBar();
    await looseFocus(page);
  });

  // What the bar opened closes first, alone.
  const settings = page.getByTestId("view-settings-popover");
  await closesOnEscape(page, settings, async () => {
    await openBar();
    await bar.locator('[data-view-settings-button="true"]').click();
  });
  await expect(bar).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(bar).toBeHidden();

  await invoke(request, "tag.define", { name: "escaped", id: "esc.tag" });
  await page.goto("/node/esc.tag");
  const add = page.getByRole("textbox", { name: "Add a field to this tag" });
  await closesOnEscape(page, page.getByRole("listbox", { name: "Fields" }), async () => {
    await add.click();
    await page.keyboard.type("a field nobody wants");
  });
  await expect(add).toHaveValue("");
});

test("from a frame in the popup, whose keys the page does not hear", async ({ page }) => {
  const row = await rowOf(page);
  // What is copied, as a document draws it.
  await closesOnEscape(page, page.getByRole("dialog", { name: "Copy as…" }), async () => {
    await row.locator("button").first().click({ button: "right" });
    await page.keyboard.type("copy as");
    await page.keyboard.press("Enter");
    await page.getByText("Rich text", { exact: true }).click();
    const preview = page.locator('iframe[data-testid="copy-as-preview"]');
    await preview.click();
    await expect(preview).toBeFocused();
  });
});

test("a press in a frame beside the popup is a press elsewhere", async ({ page }) => {
  await page.goto(`/node/${ROW}`);
  // As a view that runs in a frame is.
  await page.evaluate(() => {
    const frame = document.createElement("iframe");
    frame.style.cssText = "position: fixed; right: 0; bottom: 0; width: 80px; height: 80px";
    frame.sandbox.add("allow-scripts");
    document.body.append(frame);
  });
  await page.locator('[data-zoom-title="true"]').hover();
  await page.getByRole("button", { name: "View options" }).click();
  const bar = page.locator(`[data-view-toolbar="true"][data-frame-id="${ROW}"]`);
  await expect(bar).toBeVisible();
  await page.locator("body > iframe").click();
  await expect(bar).toBeHidden();
});

test("on a graph and a canvas: their menus, pickers and search", async ({ page, request }) => {
  await page.goto("/graph");
  await expect(page.getByTestId("graph-stage")).toBeVisible();
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  for (const [name, popup] of [
    ["Perspective", page.getByRole("dialog", { name: "Graph perspectives" })],
    ["Graph options", page.getByTestId("graph-settings-panel")],
    ["Search", page.getByTestId("graph-search")],
  ] as const) {
    await closesOnEscape(page, popup, () => button(name).click());
    await closesOnEscape(page, popup, async () => {
      await button(name).click();
      await expect(popup).toBeVisible();
      await looseFocus(page);
    });
  }

  await invoke(request, "node.add", {
    id: "esc.canvas",
    text: "A canvas",
    parent: null,
    props: [{ field: "sys.f.type", value: ref("sys.tag.canvas") }],
  });
  await page.goto("/canvas/esc.canvas");
  await expect(page.getByRole("toolbar", { name: "Canvas tools" })).toBeVisible();
  await closesOnEscape(page, page.getByRole("menu", { name: "View" }), () =>
    page.locator('[title="View menu (`)"]').click(),
  );
  await closesOnEscape(page, page.getByRole("listbox", { name: "Nodes" }), () =>
    page.locator('[title^="Add kb node"]').click(),
  );
});

test("on a narrow screen: the sidebar that floats over the page", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(`/node/${ROW}`);
  await closesOnEscape(page, page.locator("aside[aria-hidden=false]"), () =>
    page.getByRole("button", { name: "Expand sidebar" }).click(),
  );
  await expect(page.getByRole("button", { name: "Expand sidebar" })).toBeFocused();
});
