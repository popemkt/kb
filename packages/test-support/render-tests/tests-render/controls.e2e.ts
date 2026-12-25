// Deliberately .e2e.ts: Bun's recursive unit-test discovery must not load it.
//
// The controls every screen shares (DESIGN-UI.md → Design tokens → Focus,
// and Cross-surface polish), as a browser draws them: what holds the focus
// wears the one ring, what opens wears the one caret, and a press beside a
// small mark is still the mark's.
import type { Locator, Page } from "playwright/test";
import { expect, pressQuiet, test } from "./harness-test.ts";

const ROOT = "render.fixture.root";
const DONE = "render.controls.done";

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

/** The fixture's root, open, with a checkbox field nobody has ticked. */
async function openWithBox(page: Page): Promise<Locator> {
  const post = async (id: string, input: unknown) => {
    const response = await page.request.post("/api/action", { data: { id, input } });
    const said = (await response.json()) as { status: string; message?: string };
    expect(said.status, said.message).toBe("succeeded");
  };
  await post("field.define", { name: "Done", id: DONE });
  await post("node.update", {
    id: DONE,
    setProps: [{ field: "sys.f.fieldType", value: { t: "ref", v: "sys.ft.checkbox" } }],
  });
  await post("node.update", {
    id: ROOT,
    setProps: [{ field: DONE, value: { t: "bool", v: false } }],
  });
  await page.goto(`/node/${ROOT}`);
  const box = page.locator(`[data-field-values="${DONE}"]`).getByRole("checkbox");
  await expect(box).toBeVisible();
  return box;
}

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
