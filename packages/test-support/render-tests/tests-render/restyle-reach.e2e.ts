// Deliberately .e2e.ts: Bun's recursive unit-test discovery must not load it.
//
// How much of a page the browser styles again when a row is added to it
// (DESIGN-UI.md → Page-head backdrops → The words over a backdrop read). A
// rule may reach further than what it matches: one that finds a thing by what
// stands before it or by its place in a list can have the browser style every
// row for one. Only a real browser reckons it, so its own trace tells.
import type { Browser } from "playwright/test";
import { expect, test } from "./harness-test.ts";

const ROOT = "render.fixture.root";
const PAGE = "rr.page";
const ROWS = 40;
const ADDED = 3;
/** What a row added restyles: itself, and what its neighbours say of it. A page of `ROWS` has thousands. */
const REACH = 100;

/** The elements each style pass went over, in the trace the browser ends with. */
async function restyled(browser: Browser): Promise<number[]> {
  const { traceEvents } = JSON.parse((await browser.stopTracing()).toString()) as {
    traceEvents: { name: string; args?: { elementCount?: number } }[];
  };
  return traceEvents
    .filter(({ name }) => name === "UpdateLayoutTree")
    .map(({ args }) => args?.elementCount ?? 0);
}

test("a row added to a page is styled by itself, and not the page with it, in any motion", async ({
  browser,
  page,
  request,
}) => {
  const action = async (id: string, input: unknown) => {
    const receipt = await (await request.post("/api/action", { data: { id, input } })).json();
    expect(receipt.status, receipt.message).toBe("succeeded");
    return receipt.output;
  };
  await action("node.add", { id: PAGE, text: "A page of rows", parent: ROOT });
  for (let i = 0; i < ROWS; i++)
    await action("node.add", { id: `rr.${i}`, text: `Row ${i}`, parent: PAGE });
  const rows = page.locator('[data-node-row="true"]');
  const editor = (at: number) => rows.nth(at).locator('[contenteditable="true"]');
  // Reduced motion gives everything a short transition, and a rule may reach further through one.
  for (const [round, reducedMotion] of (["no-preference", "reduce"] as const).entries()) {
    await page.emulateMedia({ reducedMotion });
    await page.goto(`/node/${PAGE}`);
    const held = ROWS + round * ADDED;
    await expect(rows).toHaveCount(held);
    // Its rows stand over a backdrop, whose rules reach them all.
    await expect(page.locator(".kb-over-backdrop").last()).toContainText("Row 3");
    await rows.nth(3).locator(".node-content").click();
    await expect(editor(3)).toBeFocused();
    await page.keyboard.press("End");
    // The first row added may leave a mark on the list that the next ones pay for.
    for (let added = 1; added <= ADDED; added++) {
      await browser.startTracing(page, { categories: ["devtools.timeline"] });
      await page.keyboard.press("Enter");
      await expect(rows).toHaveCount(held + added);
      await expect(editor(3 + added)).toBeFocused();
      const counts = await restyled(browser);
      expect(counts.length).toBeGreaterThan(0);
      expect(Math.max(...counts), `${reducedMotion}, row ${added}`).toBeLessThan(REACH);
      await page.keyboard.type(`added ${added}`);
      await expect(editor(3 + added)).toHaveText(`added ${added}`);
    }
    // The page is left once its rows are saved.
    await expect
      .poll(async () => (await action("node.get", { id: PAGE })).node.children.length)
      .toBe(held + ADDED);
  }
});
