// Deliberately .e2e.ts: Bun's recursive unit-test discovery must not load it.
//
// Triggers in the text (DESIGN-UI.md → Triggers in the text), end to end in
// a browser: `#` tags the row it is typed in, `>` makes an empty line a
// field of the node it is under and puts the caret in its value, and `@`
// offers the date its query names first, with days on, and references that
// day; `[[` makes a node by the name typed, under today, with its reference.
import type { APIRequestContext, Page } from "playwright/test";
import { expect, test } from "./harness-test.ts";

const ROOT = "render.fixture.root";

/** Run kb action `id` over the API, and answer its output. */
async function invoke<T>(request: APIRequestContext, id: string, input: unknown): Promise<T> {
  const response = await request.post("/api/action", { data: { id, input } });
  const receipt = (await response.json()) as { status: string; message?: string; output?: T };
  expect(receipt.status, receipt.message).toBe("succeeded");
  return receipt.output as T;
}

const ref = (v: string) => ({ t: "ref", v });

interface Held {
  readonly text: string;
  readonly props: Record<string, { v: unknown }[]>;
  readonly children: readonly { readonly id: string }[];
}

/** The node `id` as the store holds it. */
const held = async (request: APIRequestContext, id: string): Promise<Held> =>
  (await invoke<{ node: Held }>(request, "node.get", { id })).node;

/** The ids of the nodes under `id`, as the store holds them. */
const under = async (request: APIRequestContext, id: string): Promise<string[]> =>
  (await held(request, id)).children.map((child) => child.id);

/** Add a row to this page and start editing it at its end. */
async function editRow(
  page: Page,
  request: APIRequestContext,
  text: string,
  parent = ROOT,
): Promise<string> {
  const { id } = await invoke<{ id: string }>(request, "node.add", { text, parent });
  await page.goto(`/node/${parent}`);
  const row = page.locator(`[data-node-row="true"][data-node-id="${id}"]`);
  await row.scrollIntoViewIfNeeded();
  await row.locator(".node-content").click();
  await expect(row).toHaveAttribute("data-active", "true");
  await page.keyboard.press("End");
  return id;
}

const picker = (page: Page) => page.getByRole("listbox");

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test("# offers the tags, and a pick takes it out of the text and tags the row @webkit", async ({
  page,
  request,
}) => {
  await invoke(request, "node.add", {
    id: "tr.t.reading",
    text: "reading",
    parent: ROOT,
    props: [{ field: "sys.f.type", value: ref("sys.tag") }],
  });
  const id = await editRow(page, request, "A book to finish");
  await page.keyboard.type(" #read");
  await expect(picker(page).getByRole("option").first()).toContainText("reading");
  await page.keyboard.press("Enter");
  await expect(picker(page)).toBeHidden();
  await expect
    .poll(async () => (await held(request, id)).props["sys.f.type"]?.map((v) => v.v))
    .toContain("tr.t.reading");
  expect((await held(request, id)).text).toBe("A book to finish ");

  // A tag no node of the person's wears waits to be searched for.
  await page.keyboard.type("#");
  await expect(picker(page).getByRole("option").filter({ hasText: "reading" })).toBeVisible();
  await expect(picker(page).getByRole("option").filter({ hasText: "shortcut" })).toHaveCount(0);
  await page.keyboard.press("Backspace");

  // `#` inside a word is text: no picker opens.
  await page.keyboard.type("in C#");
  await expect(picker(page)).toBeHidden();
});

test("> on an empty line makes it a field of the node it is under, the caret in its value", async ({
  page,
  request,
}) => {
  await invoke(request, "node.add", {
    id: "tr.f.effort",
    text: "effort",
    parent: ROOT,
    props: [{ field: "sys.f.type", value: ref("sys.field") }],
  });
  const id = await editRow(page, request, "");
  await page.keyboard.type(">effo");
  await expect(picker(page).getByRole("option").first()).toContainText("effort");
  await page.keyboard.press("Enter");
  // The line is taken away and the page's node holds the field
  // (DESIGN-UI.md → Triggers in the text).
  await expect.poll(async () => (await held(request, ROOT)).props["tr.f.effort"]).toHaveLength(1);
  expect(await under(request, ROOT)).not.toContain(id);
  // Its value is drawn in the page head, where the caret lands.
  const values = page.locator(
    `[data-fields-for="${ROOT}"] [data-field-values="tr.f.effort"] [data-value-slot]`,
  );
  await expect(values).toHaveCount(1);
  await expect(page.locator(`[data-node-id="${id}"]`)).toHaveCount(0);
  await expect(
    page.locator(
      `[data-fields-for="${ROOT}"] [data-field-values="tr.f.effort"] :is([data-value-slot]:focus, [data-value-slot] :focus)`,
    ),
  ).toHaveCount(1);
});

test("@ with days on offers the date first, and a pick references its day", async ({
  page,
  request,
}) => {
  await invoke(request, "extension.switch", { name: "days", on: true });
  const id = await editRow(page, request, "Due");
  await page.keyboard.type(" @tomorrow");
  await expect(picker(page).getByRole("option").first()).toContainText("Tomorrow");
  await page.keyboard.press("Enter");
  await expect(picker(page)).toBeHidden();

  // The day the pick made is the one days answers for tomorrow, made once.
  const tomorrow = await page.evaluate(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).toLocaleDateString(
      "en-CA",
    );
  });
  const day = await invoke<{ id: string; made: string[] }>(request, "ext.days.today", {
    day: tomorrow,
  });
  expect(day.made).toEqual([]);
  await expect
    .poll(async () => (await held(request, id)).text)
    .toMatch(new RegExp(`^Due \\[\\[${day.id}\\|`, "u"));
});

test("[[ makes a node by the name typed, under today, and one undo takes both back @webkit", async ({
  page,
  request,
}) => {
  await invoke(request, "extension.switch", { name: "days", on: true });
  const id = await editRow(page, request, "Meet");
  await page.keyboard.type(" [[Alice");
  await expect(picker(page).getByRole("option").first()).toHaveText("Create “Alice”");
  await page.keyboard.press("Enter");
  // The list stays while the server answers where today is, and makes it.
  await expect(picker(page)).toBeHidden({ timeout: 15_000 });
  const token = /^Meet \[\[([^|]+)\|Alice\]\]$/u;
  await expect.poll(async () => (await held(request, id)).text).toMatch(token);
  const alice = token.exec((await held(request, id)).text)?.[1] ?? "";
  const today = await page.evaluate(() => new Date().toLocaleDateString("en-CA"));
  const day = await invoke<{ id: string }>(request, "ext.days.today", { day: today });
  expect(await under(request, day.id)).toContain(alice);

  // One undo takes back the reference and the node, and leaves what was typed.
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(async () => (await held(request, id)).text).toBe("Meet [[Alice");
  await expect.poll(() => under(request, day.id)).not.toContain(alice);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect.poll(async () => (await held(request, id)).text).toMatch(token);

  // The reference opens the node it made.
  await page.keyboard.press("Escape");
  await page.locator(`[data-node-id="${id}"] [data-kb-ref-id="${alice}"]`).first().click();
  await expect(page).toHaveURL(new RegExp(`/node/${alice}`, "u"));
});

// The same real wire serves a row's menu and the section on a tag.
// An earlier edit must still be there after undoing the template write.
for (const scope of ["note", "tag", "offer"]) {
  test("one history step for a template write from " + scope, async ({ page, request }) => {
    const tag = "tr.trip";
    const note = "tr.note";
    const other = "tr.other";
    await invoke(request, "tag.define", { id: tag, name: "trip" });
    for (const id of [note, other])
      await invoke(request, "node.add", { id, text: id, parent: ROOT, tags: [tag] });
    const { page: template } = await invoke<{ page: string }>(request, "ext.tags.template", {
      tag,
    });
    if (scope === "offer") {
      await invoke(request, "tag.define", { id: "tr.event", name: "event" });
      await invoke(request, "node.update", {
        id: note,
        setProps: [{ field: "sys.f.type", value: ref("tr.event") }],
      });
      await invoke(request, "node.add", { id: "tr.reserve", text: "Reserve train", parent: note });
    } else {
      await invoke(request, "node.add", {
        id: "tr.example",
        text: "ZephyrDraftOnly",
        parent: template,
      });
      await invoke(request, "node.add", { text: "Nested", parent: "tr.example" });
    }
    const edit = await editRow(
      page,
      request,
      "Earlier",
      scope === "tag" ? tag : scope === "offer" ? note : ROOT,
    );
    await page.keyboard.type(" edit");
    await page.keyboard.press("Escape");
    const words = async () => (await held(request, edit)).text;
    await expect.poll(words).toBe("Earlier edit");

    if (scope === "tag") {
      await page
        .locator('[data-node-section="tags.template"]')
        .getByRole("button", { name: "Update", exact: true })
        .click();
    } else {
      const target = scope === "offer" ? "tr.reserve" : note;
      await page
        .locator('#kb-main [data-node-row][data-node-id="' + target + '"] .bullet-container')
        .first()
        .click({ button: "right" });
      const command = scope === "offer" ? "Add to a template" : "Update from template";
      await page
        .getByRole("dialog", { name: "Node commands" })
        .getByRole("option", { name: command })
        .click();
      if (scope === "offer") await page.getByRole("option", { name: "#trip" }).click();
    }
    const release = Promise.withResolvers<void>();
    if (scope === "note")
      await page.route("**/api/action", async (route) => {
        if (route.request().postData()?.includes('"ext.tags.update"') === true)
          await release.promise;
        await route.fallback();
      });
    if (scope !== "offer")
      await page
        .getByRole("dialog", { name: "Update from template" })
        .getByRole("button", { name: "Update", exact: true })
        .click();

    const parents = scope === "offer" ? [template] : scope === "tag" ? [note, other] : [note];
    const copies = async () => (await Promise.all(parents.map((id) => under(request, id)))).flat();
    if (scope === "note") {
      const copy = page.locator("#kb-main").getByText("ZephyrDraftOnly", { exact: true });
      try {
        await expect(copy).toBeVisible();
        expect(await copies()).toEqual([]);
        await page.keyboard.press("ControlOrMeta+z");
        await expect(copy).toBeHidden();
      } finally {
        release.resolve();
      }
      await page.waitForResponse(
        (response) => response.request().postData()?.includes('"history":"undo"') === true,
      );
      expect(await words()).toBe("Earlier edit");
      expect(await copies()).toEqual([]);
      await page.keyboard.press("ControlOrMeta+Shift+z");
    }
    await expect.poll(copies).toHaveLength(parents.length);
    const supplied = await copies();
    const descendants = () => Promise.all(supplied.map((id) => under(request, id)));
    const nested = await descendants();
    if (scope !== "offer") expect(nested.flat()).toHaveLength(parents.length);
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(copies).toEqual([]);
    expect(await words()).toBe("Earlier edit");
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await expect.poll(copies).toEqual(supplied);
    expect(await descendants()).toEqual(nested);
    expect(await words()).toBe("Earlier edit");
    if (scope === "offer") expect(await under(request, note)).toEqual(["tr.reserve", edit]);
    if (scope === "tag") {
      await page.goto("/");
      await expect(page.locator('[data-node-id="render.fixture.root"]').first()).toBeVisible();
      await page.keyboard.press("ControlOrMeta+k");
      const search = page.getByRole("dialog", { name: "Search and open" });
      await expect(search).toBeVisible();
      await page.keyboard.type("ZephyrDraftOnly");
      await expect(search.getByRole("option", { name: /ZephyrDraftOnly/ })).toHaveCount(2);
    }
    if (scope === "note") expect(await under(request, other)).toEqual([]);
  });
}
