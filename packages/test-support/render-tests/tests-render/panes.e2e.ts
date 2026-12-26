// Deliberately .e2e.ts: Bun's recursive unit-test discovery must not load it.
//
// Entering a pane focuses it and moves nothing in it. Focusing a pane used
// to take its content off the page and put it back, between the pointer
// going down and coming up, so the pane jumped to its top and the click was
// lost. Both are the browser's: a real scroll region and a real press.
import { expect, test } from "./harness-test.ts";

const ROOT = "render.fixture.root";
const ROWS = 60;

test("one press in the pane without focus does what it does in a focused one, and leaves its scroll", async ({
  page,
  request,
}) => {
  const list = "panes.list";
  const rows = Array.from({ length: ROWS }, (_, i) => ({
    action: "node.add",
    input: { id: `panes.row.${i}`, text: `Row ${i}`, parent: list },
  }));
  const last = `panes.row.${ROWS - 1}`;
  for (const { action, input } of [
    { action: "node.add", input: { id: list, text: "A long list", parent: ROOT } },
    ...rows,
    { action: "node.add", input: { id: "panes.under", text: "Under the last", parent: last } },
  ]) {
    const res = await request.post("/api/action", { data: { id: action, input } });
    expect((await res.json()).status).toBe("succeeded");
  }
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`/outline/${list}`);

  // The first row opens in a pane beside, which takes the focus.
  const bullet = (id: string) => page.locator(`[data-node-id="${id}"] [data-bullet-kind]`).first();
  await bullet("panes.row.0").click({ modifiers: ["Shift"] });
  const tabs = page.locator("[data-pane-tab]");
  await expect(tabs).toHaveCount(2);
  await expect(tabs.nth(1)).toHaveAttribute("data-focused", "true");

  // The list is scrolled to its end by the wheel, which focuses nothing.
  const pane = page.locator(".kb-pane", { has: page.locator(`[data-node-id="${last}"]`) });
  const region = pane.locator("[data-main-region]");
  await region.hover();
  await page.mouse.wheel(0, 10_000);
  const scrollTop = () => region.evaluate((element) => element.scrollTop);
  await expect.poll(scrollTop).toBeGreaterThan(0);
  const before = await scrollTop();
  await expect(tabs.nth(1)).toHaveAttribute("data-focused", "true");

  // One press on the last row's bullet opens it, and the pane has the focus.
  await bullet(last).click();
  await expect(tabs.nth(0)).toHaveAttribute("data-focused", "true");
  await expect(pane.getByText("Under the last")).toBeVisible();
  expect(await scrollTop()).toBeGreaterThanOrEqual(before);
});
