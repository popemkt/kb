// Deliberately .e2e.ts: Bun's recursive unit-test discovery must not load it.
//
// Tab through a page's rows (DESIGN-UI.md → Outline editor, "One Tab stop"),
// in a real browser, which alone knows where Tab goes: from a page just
// loaded, past a row with an empty reference and an empty date, to the page's
// end and out of it. And what the rows' one stop leaves alone: a press
// between them, and a page longer than the screen.
import type { APIRequestContext, Page } from "playwright/test";
import { expect, test } from "./harness-test.ts";

async function call(request: APIRequestContext, id: string, input: unknown): Promise<void> {
  const response = await request.post("/api/action", { data: { id, input } });
  const receipt = (await response.json()) as { status: string; message?: string };
  expect(receipt.status, receipt.message).toBe("succeeded");
}

/** A page of three rows, the second tagged with an empty reference and an empty date, the last naming the first. */
async function seed(request: APIRequestContext): Promise<void> {
  for (const [id, name, type] of [
    ["f.owner", "Owner", "sys.ft.ref"],
    ["f.when", "When", "sys.ft.date"],
  ]) {
    await call(request, "field.define", { id, name });
    await call(request, "node.update", {
      id,
      setProps: [{ field: "sys.f.fieldType", value: { t: "ref", v: type } }],
    });
  }
  await call(request, "tag.define", {
    id: "g.chore",
    name: "chore",
    fields: ["f.owner", "f.when"],
  });
  await call(request, "node.add", { id: "p.page", text: "Tab page", parent: null });
  await call(request, "node.add", { id: "p.one", text: "one", parent: "p.page" });
  await call(request, "node.add", {
    id: "p.chore",
    text: "chore",
    parent: "p.page",
    tags: ["g.chore"],
  });
  await call(request, "node.add", {
    id: "p.last",
    text: "last, see [[p.one|one]]",
    parent: "p.page",
  });
}

interface Stop {
  readonly name: string;
  /** In the main column, not the shell around it. */
  readonly main: boolean;
  /** The node of the row it is, or that draws it; null for the page's own. */
  readonly row: string | null;
  readonly picker: boolean;
}

/** Press `key` and say where the focus went, each element numbered once so a stop is told from its twin. */
async function step(page: Page, key: string): Promise<Stop & { readonly at: string }> {
  await page.keyboard.press(key);
  return page.evaluate(() => {
    const el = document.activeElement;
    if (!(el instanceof HTMLElement)) throw new Error("no focus");
    el.dataset["tabSeen"] ??= String(document.querySelectorAll("[data-tab-seen]").length);
    return {
      at: el === document.body ? "page" : el.dataset["tabSeen"],
      name: el.getAttribute("aria-label") ?? el.textContent.slice(0, 40),
      main: el.closest("main") !== null,
      row: el.closest("[data-node-block]")?.getAttribute("data-node-id") ?? null,
      picker: document.querySelector('[role="listbox"]') !== null,
    };
  });
}

test("Tab goes from a loaded page through its rows and out, stopping nowhere twice @webkit", async ({
  page,
  request,
}) => {
  await seed(request);
  await page.goto("/node/p.page");
  await expect(page.locator("[data-page-keyboard]")).toBeFocused();
  // The keyboard rests on the row with the empty values, selected and let go of.
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowRight");
  await expect(page.locator('[data-field="f.when"]')).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-page-keyboard]")).toBeFocused();

  const stops: (Stop & { at: string })[] = [];
  for (let i = 0; i < 60; i += 1) {
    const stop = await step(page, "Tab");
    if (!stop.main) break;
    stops.push(stop);
  }
  expect(stops.length).toBeLessThan(60);
  expect(new Set(stops.map((stop) => stop.at)).size).toBe(stops.length);
  // One row's worth of stops: no other row's, and no picker opened on the way.
  expect(new Set(stops.flatMap((stop) => stop.row ?? []))).toEqual(new Set(["p.chore"]));
  expect(stops.some((stop) => stop.picker)).toBe(false);
  expect(stops.filter((stop) => stop.name === "Set value")).toHaveLength(2);
  // And past the rows is the page's add row.
  expect(stops.findLastIndex((stop) => stop.row === "p.chore")).toBeLessThan(
    stops.findIndex((stop) => stop.name === "New node"),
  );
});

test("an empty reference opens by a key, Tab closes it and goes on, and Escape stays @webkit", async ({
  page,
  request,
}) => {
  await seed(request);
  await page.goto("/node/p.chore");
  await expect(page.locator("[data-page-keyboard]")).toBeFocused();
  const field = page.locator('[data-field="f.owner"]');
  const owner = field.locator("[data-value-slot]");
  await owner.focus();
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await page.keyboard.type("one");
  await expect(page.getByRole("listbox")).toBeVisible();
  await expect(field.locator("input")).toHaveValue("one");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await expect(field.locator("input")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Configure field When" })).toBeFocused();
  // Back again, and nothing opens.
  await page.keyboard.press("Shift+Tab");
  await expect(owner).toBeFocused();
  await expect(page.getByRole("listbox")).toHaveCount(0);
  // Escape in the picker hands the keyboard to the slot, not to the page.
  await page.keyboard.press("Enter");
  await expect(page.getByRole("listbox")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await expect(owner).toBeFocused();
});

test("a press beside a row's value leaves the page where it is, and the arrows bring a row to it", async ({
  page,
  request,
}) => {
  await seed(request);
  for (let i = 0; i < 40; i += 1) {
    await call(request, "node.add", {
      id: `p.row${i}`,
      text: `row ${i}`,
      parent: "p.page",
      ...(i === 39 ? { tags: ["g.chore"] } : {}),
    });
  }
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.goto("/node/p.page");
  const column = page.locator("[data-page-keyboard]");
  const scroller = page.locator("[data-main-region]");
  const scrolled = () => scroller.evaluate((el) => el.scrollTop);
  await expect(column).toBeFocused();
  // The last row, from the page's top: selected, and in view.
  await page.keyboard.press("ArrowUp");
  const last = page.locator('[data-node-row="true"][data-node-id="p.row39"]');
  await expect(last).toBeFocused();
  await expect(last).toBeInViewport();
  await page.keyboard.press("ArrowRight");
  const label = page.locator('[data-field="f.when"]').last().getByText("When");
  await expect(label).toBeVisible();
  // The keyboard rests on the first row, out of view.
  await page.locator('[data-node-row="true"][data-node-id="p.one"]').focus();
  await label.scrollIntoViewIfNeeded();
  const at = await scrolled();
  expect(at).toBeGreaterThan(300);
  await label.click();
  await expect(column).toBeFocused();
  expect(await scrolled()).toBe(at);
});
