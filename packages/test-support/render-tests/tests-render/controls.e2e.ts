// Deliberately .e2e.ts: Bun's recursive unit-test discovery must not load it.
//
// The controls every screen shares (DESIGN-UI.md → Design tokens → Focus,
// and Cross-surface polish), as a browser draws them: what holds the focus
// wears the one ring, what opens wears the one caret, a press beside a small
// mark is still the mark's, and on a device that forces its own colours what
// is chosen and what is a colour still say so.
import type { Locator, Page } from "playwright/test";
import { expect, pressQuiet, ringLostOn, settledBox, test } from "./harness-test.ts";

const ROOT = "render.fixture.root";
const HELD = "render.controls.held";

/** The ring an element wears, and the ring's own colour. */
const ringOf = (element: Locator) =>
  element.evaluate((el) => {
    const { outlineStyle, outlineWidth, outlineColor } = getComputedStyle(el);
    const probe = document.body.appendChild(document.createElement("i"));
    probe.style.color = "var(--ring)";
    const ring = getComputedStyle(probe).color;
    probe.remove();
    return { drawn: `${outlineStyle} ${outlineWidth}`, own: outlineColor === ring };
  });

/** How wide and how tall the ground is, around an element's middle, whose press is its own. */
const reach = (element: Locator) =>
  element.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    const along = (dx: number, dy: number) => {
      let far = 0;
      while (far < 60 && el.contains(document.elementFromPoint(x + dx * far, y + dy * far))) far++;
      return far;
    };
    return { width: along(-1, 0) + along(1, 0) - 1, height: along(0, -1) + along(0, 1) - 1 };
  });

/** The fixture's root, open, holding `value` in a field of its own, of type `type`; the field's values. */
async function openWithValue(page: Page, type: string, value: unknown): Promise<Locator> {
  const post = async (id: string, input: unknown) => {
    const response = await page.request.post("/api/action", { data: { id, input } });
    const said = (await response.json()) as { status: string; message?: string };
    expect(said.status, said.message).toBe("succeeded");
  };
  await post("field.define", { name: "Held", id: HELD });
  await post("node.update", {
    id: HELD,
    setProps: [{ field: "sys.f.fieldType", value: { t: "ref", v: type } }],
  });
  await post("node.update", { id: ROOT, setProps: [{ field: HELD, value }] });
  await page.goto(`/node/${ROOT}`);
  return page.locator(`[data-field-values="${HELD}"]`);
}

/** The fixture's root, open, with a checkbox field nobody has ticked. */
async function openWithBox(page: Page): Promise<Locator> {
  const values = await openWithValue(page, "sys.ft.checkbox", { t: "bool", v: false });
  const box = values.getByRole("checkbox");
  await expect(box).toBeVisible();
  return box;
}

/** How much of an element is seen, in percent: its own opacity over that of everything it stands in. */
const opacityOf = (element: Locator) =>
  expect.poll(() =>
    element.evaluate((el) => {
      let share = 1;
      for (let at: Element | null = el; at !== null; at = at.parentElement)
        share *= Number(getComputedStyle(at).opacity);
      return Math.round(share * 100);
    }),
  );

/** One field set to the node `v`. */
const linked = (field: string, v: string) => [{ field, value: { t: "ref", v } }];

test("a choice from a set shows that it opens, and that it has the focus", async ({ page }) => {
  await page.goto(`/node/${ROOT}`);
  await pressQuiet(page.locator("[data-view-toolbar-gear]").first());
  await page.locator('[data-view-settings-button="true"]').first().click();
  const choice = page.getByTestId("view-settings-popover").locator("select").first();
  const box = choice.locator("..");
  await expect(box.locator("svg")).toBeVisible();
  expect((await ringOf(box)).drawn).toMatch(/^none/);
  await page.keyboard.press("Shift");
  await choice.focus();
  expect(await ringOf(box)).toEqual({ drawn: "solid 2px", own: true });
});

test.describe("the ring is whole", () => {
  test("on a link in a value, which is held to some lines", async ({ page }) => {
    const url = { t: "str", v: "https://example.org/a/long/way" };
    const values = await openWithValue(page, "sys.ft.url", url);
    expect(await ringLostOn(values.locator("[data-clamped] a.kb-md-link"))).toEqual([]);
  });

  test("on the first of a scroller's checkboxes", async ({ page }) => {
    await page.goto("/graph");
    await page.getByRole("button", { name: "Graph options", exact: true }).click();
    const kinds = page.getByRole("group", { name: "Relationships" }).getByRole("checkbox");
    expect(await ringLostOn(kinds.first())).toEqual([]);
  });

  test("on a card as wide as its scroller", async ({ page }) => {
    await page.goto("/atlas");
    await page.getByRole("button", { name: "Behind the page" }).click();
    expect(await ringLostOn(page.locator("[data-atlas-socket]").first())).toEqual([]);
  });

  test("on what the focus scrolls into view, half of it under the fold", async ({ page }) => {
    await page.goto("/settings/appearance");
    const controls = page.locator("[data-main-region]").first().getByRole("button");
    await settledBox(controls.first());
    const under = await controls.evaluateAll((all) =>
      all.findIndex((el) => el.getBoundingClientRect().top > innerHeight),
    );
    expect(under).toBeGreaterThan(0);
    const control = controls.nth(under);
    await control.evaluate((el) => {
      let scroller = el.parentElement;
      while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY))
        scroller = scroller.parentElement;
      const { top, height } = el.getBoundingClientRect();
      scroller?.scrollBy(0, top + height / 2 - scroller.getBoundingClientRect().bottom);
    });
    expect(await ringLostOn(control)).toEqual([]);
  });
});

test("a tag's pill fades under the pointer, and its remove comes up", async ({ page }) => {
  const said = await page.request.post("/api/action", {
    data: {
      id: "node.add",
      input: { id: "ch.row", text: "A row", parent: ROOT, tags: ["render.fixture.tag"] },
    },
  });
  expect(((await said.json()) as { status: string }).status).toBe("succeeded");
  await page.goto(`/node/${ROOT}`);
  const chip = page.locator('[data-node-id="ch.row"] [data-tag-chip]').first();
  const remove = chip.locator("[data-tag-remove]");
  await opacityOf(chip).toBe(100);
  await expect(remove).toHaveCSS("pointer-events", "none");
  await chip.hover({ position: { x: 24, y: 8 } });
  await opacityOf(chip).toBe(70);
  await opacityOf(remove).toBe(42);
  await remove.hover();
  await opacityOf(remove).toBe(70);
  await expect(chip).toHaveCSS("box-shadow", "none");
});

test("what cannot act fades by one amount, and once, its words with it", async ({ page }) => {
  await page.goto(`/node/${ROOT}`);
  await opacityOf(page.locator("header button:disabled").first()).toBe(40);

  await page.locator('[role="treeitem"]').nth(1).click();
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+Shift+c");
  const dialog = page.getByRole("dialog", { name: "Copy as…" });
  const box = dialog.getByRole("checkbox", { name: "Include fields and tags" });
  await dialog.getByRole("radio", { name: /^Markdown/ }).click();
  await opacityOf(box).toBe(100);
  await dialog.getByRole("radio", { name: /^Plain text/ }).click();
  await expect(box).toBeDisabled();
  await opacityOf(box).toBe(40);
  await opacityOf(dialog.getByText("Include fields and tags")).toBe(40);
});

test("a fold opens by the app's caret, not the browser's", async ({ page }) => {
  await page.goto(`/node/${ROOT}`);
  await expect(page.locator("[data-main-region]").first()).toContainText(/\S/);
  const caret = () =>
    page.evaluate(() => {
      const fold = document.querySelector("details") ?? document.createElement("details");
      fold.innerHTML = "<summary>More</summary>";
      document.body.append(fold);
      const summary = fold.firstElementChild ?? fold;
      const read = () => {
        const { display, maskImage, rotate } = getComputedStyle(summary, "::before");
        return { display, drawn: maskImage.startsWith("url("), rotate };
      };
      const marker = getComputedStyle(summary).listStyleType;
      const shut = read();
      fold.open = true;
      for (const turn of summary.getAnimations({ subtree: true })) turn.finish();
      return { marker, shut, open: read() };
    });
  expect(await caret()).toEqual({
    marker: "none",
    shut: { display: "inline-block", drawn: true, rotate: "none" },
    open: { display: "inline-block", drawn: true, rotate: "90deg" },
  });
});

test("a checkbox takes a press in the whole square of its line", async ({ page }) => {
  const box = await openWithBox(page);
  const { width, height } = await reach(box);
  expect(Math.min(width, height)).toBeGreaterThanOrEqual(23);
});

test("a cell the keys come to in a wide table stands clear of the edge's fade, and one pressed stays put", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 700 });
  const post = async (id: string, input: Record<string, unknown>) => {
    const response = await page.request.post("/api/action", { data: { id, input } });
    expect(((await response.json()) as { status: string }).status, id).toBe("succeeded");
  };
  const fields = Array.from({ length: 8 }, (_, i) => `ef.f.${i}`);
  for (const id of fields) await post("field.define", { name: `Column ${id}`, id });
  await post("node.add", {
    id: "ef.tag",
    text: "wide",
    props: [
      ...linked("sys.f.type", "sys.tag"),
      ...fields.flatMap((field) => linked("sys.f.fields", field)),
    ],
  });
  await post("node.add", {
    id: "ef.view",
    text: "",
    parent: null,
    props: linked("sys.f.view", "sys.view.outline.table"),
  });
  await post("node.add", { id: "ef", text: "Wide", props: linked("sys.f.views", "ef.view") });
  await post("node.add", {
    id: "ef.row",
    text: "A row",
    parent: "ef",
    tags: ["ef.tag"],
    props: fields.map((field) => ({ field, value: { t: "str", v: "a value" } })),
  });
  await page.goto("/node/ef");
  const table = page.locator(".kb-edge-fade").filter({ has: page.locator("table") });
  await expect(table).toHaveAttribute("data-more-end", "");
  const cells = table.locator("td [data-value-slot]");
  await expect(cells).toHaveCount(fields.length);
  // To the last column and back: how far each lies under the fade of an edge that hides more.
  const under: number[] = [];
  for (const cell of [...(await cells.all()), ...(await cells.all()).toReversed()]) {
    await cell.focus();
    under.push(
      await cell.evaluate((el) => {
        const scroller = el.closest(".kb-edge-fade");
        if (scroller === null) throw new Error("no scroller");
        const { left, right, width } = scroller.getBoundingClientRect();
        const held = el.getBoundingClientRect();
        const fade = Math.min(48, width / 5);
        const past = scroller.scrollWidth - scroller.clientWidth - scroller.scrollLeft;
        return Math.max(
          past > 1 ? held.right - (right - fade) : 0,
          scroller.scrollLeft > 1 ? left + fade - held.left : 0,
        );
      }),
    );
  }
  expect(Math.max(...under)).toBeLessThanOrEqual(1);

  // A press leaves the table where it is, so the second one of a double-click lands on the same word.
  const pressed = cells.nth(5);
  const showing = 40;
  await pressed.evaluate((el, show) => {
    const scroller = el.closest(".kb-edge-fade");
    if (scroller === null) throw new Error("no scroller");
    scroller.scrollLeft +=
      el.getBoundingClientRect().left - (scroller.getBoundingClientRect().right - show);
  }, showing);
  const at = () => table.evaluate((el) => el.scrollLeft);
  const [before, cell] = [await at(), await pressed.boundingBox()];
  if (cell === null) throw new Error("the cell is not drawn");
  await page.mouse.dblclick(cell.x + 16, cell.y + 10);
  await expect(pressed.locator("[contenteditable=true]")).toBeFocused();
  expect(await at()).toBe(before);
  expect(await page.evaluate(() => getSelection()?.toString())).toBe("value");
});

/** What CSS colours paint, as the page resolves them. */
const painted = (page: Page, colors: readonly string[]) =>
  page.evaluate(
    (asked) =>
      asked.map((color) => {
        const probe = document.body.appendChild(document.createElement("i"));
        probe.style.setProperty("forced-color-adjust", "none");
        probe.style.color = color;
        const { color: resolved } = getComputedStyle(probe);
        probe.remove();
        return resolved;
      }),
    colors,
  );

const facesOf = (element: Locator) =>
  element.evaluate((el) => {
    const { backgroundColor, color } = getComputedStyle(el);
    return { ground: backgroundColor, words: color };
  });

for (const colorScheme of ["light", "dark"] as const) {
  test.describe(`in the device's own colours (${colorScheme})`, () => {
    test.use({ colorScheme, contextOptions: { forcedColors: "active" } });

    test("what is chosen is filled as the device fills a selection", async ({ page }) => {
      await page.goto(`/node/${ROOT}`);
      const row = page.locator('[role="treeitem"]').nth(1);
      const bullet = row.locator("[data-bullet-dot]").first();
      const atRest = await facesOf(bullet);
      await row.click();
      await page.keyboard.press("Escape");
      await expect(row).toHaveAttribute("aria-selected", "true");
      const [ground = "", words = ""] = await painted(page, ["Highlight", "HighlightText"]);
      await expect.poll(() => facesOf(row)).toEqual({ ground, words });
      expect((await facesOf(row.locator(".kb-text-row").first())).words).toBe(words);
      // A mark inside, drawn in a mix of the ink, is drawn in the fill's.
      expect((await facesOf(bullet)).ground).not.toBe(atRest.ground);

      await page.keyboard.press("ControlOrMeta+k");
      const palette = page.getByRole("dialog");
      await expect(palette.locator('[role="option"][aria-selected="true"]')).toHaveCount(1);
      expect(await facesOf(palette.locator('[role="option"][aria-selected="true"]'))).toEqual({
        ground,
        words,
      });
      expect((await facesOf(palette.locator('[aria-selected="false"]').first())).ground).not.toBe(
        ground,
      );
    });

    test("a list with detail marks the row whose detail is shown", async ({ page }) => {
      const post = async (input: Record<string, unknown>) => {
        const response = await page.request.post("/api/action", {
          data: { id: "node.add", input },
        });
        expect(((await response.json()) as { status: string }).status).toBe("succeeded");
      };
      await post({
        id: "fc.view",
        text: "",
        parent: null,
        props: linked("sys.f.view", "sys.view.collections.detail"),
      });
      await post({ id: "fc.list", text: "Notes", props: linked("sys.f.views", "fc.view") });
      await post({ id: "fc.first", text: "First note", parent: "fc.list" });
      await post({ id: "fc.second", text: "Second note", parent: "fc.list" });
      await page.goto("/node/fc.list");
      await expect(page.locator('[data-detail-page="fc.first"]')).toBeVisible();
      const [ground = "", words = ""] = await painted(page, ["Highlight", "HighlightText"]);
      const row = (id: string) => page.locator(`[data-detail-row="${id}"]`);
      expect(await facesOf(row("fc.first"))).toEqual({ ground, words });
      expect((await facesOf(row("fc.first").locator(".kb-text-row"))).words).toBe(words);
      expect((await facesOf(row("fc.second"))).ground).not.toBe(ground);
    });

    test("a graph's words stand out from their ground, and its key keeps its colours", async ({
      page,
    }) => {
      await page.goto("/graph");
      const [ground = "", ink = ""] = await painted(page, ["Canvas", "CanvasText"]);
      const labels = page.locator("canvas.sigma-labels");
      // Each word is drawn in the ink, over a halo of the ground.
      const drawn = () =>
        labels.evaluate((el: HTMLCanvasElement) => {
          const pixels = el.getContext("2d")?.getImageData(0, 0, el.width, el.height).data ?? [];
          const seen = new Set<string>();
          for (let at = 0; at < pixels.length; at += 4) {
            if (pixels[at + 3] === 255)
              seen.add(`rgb(${pixels[at]}, ${pixels[at + 1]}, ${pixels[at + 2]})`);
          }
          return [...seen];
        });
      await expect.poll(drawn).toEqual(expect.arrayContaining([ground, ink]));
      const dot = page.locator('button[title^="Dim "] [style*="background-color"]').first();
      expect([ground, ink]).not.toContain((await facesOf(dot)).ground);
    });
  });
}

test.describe("to a finger", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 1,
  });

  test("a checkbox is a finger wide", async ({ page }) => {
    const box = await openWithBox(page);
    expect((await reach(box)).width).toBeGreaterThanOrEqual(43);
  });
});
