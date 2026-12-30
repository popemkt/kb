import { expect, test } from "./harness-test.ts";

const pageExtension = `
import { Effect, definePlugin } from "kb-ext-sdk";
import { declaration } from "./probe.ts";
export { declaration };
const point = "outline.row-part";
function Chart({row, place, locked}) {
  if (row.id === "broken") throw new Error("chart refused this row");
  return <div data-chart={row.id} data-place={place} data-locked={String(locked)}
    style={{ height: 108, width: 750 }}>Chart</div>;
}
export default definePlugin({
  name: declaration.name, uses: [point],
  apply: (ctx) => Effect.gen(function* () {
    const parts = yield* ctx.point(point);
    yield* ctx.contribute(parts, { id: "chart", value: {
      label: "Chart", places: ["after", "under", "below"], Component: Chart
    }});
    yield* ctx.contribute(parts, { id: "note", value: {
      label: "Note", places: ["right"], text: ({row}) => "Note " + row.id
    }});
    yield* ctx.contribute(parts, { id: "act", value: {
      label: "Star this", places: ["end"], when: "point", icon: "star",
      action: ({row}) => document.body.dataset.starred = row.id
    }});
    yield* ctx.contribute(parts, { id: "below", value: {
      label: "Details", places: ["below"], when: "point", text: ({row}) => "Details " + row.id
    }});
    yield* ctx.contribute(parts, { id: "invalid", value: {
      label: "Invalid", places: ["words"], text: "unreachable"
    }});
  })
});`;

test.use({ harnessOptions: { pageExtension } });

test("an installed drawing waits for its row and follows the editor from Atlas", async ({
  page,
  request,
  harness,
}) => {
  await page.setViewportSize({ width: 1280, height: 500 });
  const write = async (id: string, input: Record<string, unknown>) => {
    const receipt = await (
      await request.post("/api/action", {
        headers: { Origin: harness.url },
        data: { id, input },
      })
    ).json();
    expect(receipt.status, receipt.message).toBe("succeeded");
  };
  await write("node.add", { id: "charts", text: "Charts" });
  for (const id of ["top", "broken", ...Array.from({ length: 28 }, (_, i) => "gap" + i), "last"])
    await write("node.add", { id, text: "Item " + id, parent: "charts" });
  await write("node.lock", { id: "top", parts: ["node"] });
  await page.goto("/node/charts");
  const row = (id: string) => page.locator('[data-node-row][data-node-id="' + id + '"]');
  const chart = (id: string) => page.locator('[data-chart="' + id + '"]');
  await expect(chart("top")).toHaveAttribute("data-locked", "true");
  await expect(chart("top")).toHaveAttribute("data-place", "after");
  await expect(row("top")).toContainText("Note top");
  await expect(row("top")).not.toContainText("unreachable");
  const box = await chart("top").evaluate((e) => e.parentElement?.getBoundingClientRect());
  expect(box?.height).toBeGreaterThan(20);
  expect(box?.height).toBeLessThanOrEqual(24);
  expect(box?.width).toBeLessThanOrEqual(160);
  await expect(chart("broken")).toHaveCount(0);
  await expect(row("broken")).toContainText("Item broken");
  await expect(row("broken")).toContainText("Note broken");
  await expect(row("last")).toBeAttached();
  await expect(chart("last")).toHaveCount(0);
  const star = row("last").getByRole("button", { name: "Star this" });
  await expect(star).toHaveCount(0);
  await row("last").scrollIntoViewIfNeeded();
  await expect(chart("last")).toHaveAttribute("data-locked", "false");
  await expect(page.getByText("Details last", { exact: true })).toHaveCount(0);
  // On pointing, Below opens inside this row. It leaves no empty line at rest.
  const extraHeight = () =>
    row("last").evaluate(
      (el) => (el.closest("[data-row-line]")?.clientHeight ?? -1) - el.clientHeight,
    );
  await expect.poll(extraHeight).toBe(0);
  await row("last").hover();
  await expect(page.getByText("Details last", { exact: true })).toBeVisible();
  await expect.poll(extraHeight).toBeGreaterThan(0);
  await page.mouse.move(0, 0);
  await expect.poll(extraHeight).toBe(0);
  await row("last").hover();
  await star.click();
  await expect(page.locator("body")).toHaveAttribute("data-starred", "last");
  await page.goto("/atlas/at/outline.row-part");
  const card = page.locator('[data-atlas-point="outline.row-part"]');
  await expect(card).toContainText("Outline rows");
  await card.getByRole("button", { name: "Arrange", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Row layout" });
  await expect(dialog).toBeVisible();
  const pick = (name: string) => dialog.getByRole("button", { name, exact: true });
  await expect(pick("Invalid")).toHaveCount(0);
  await pick("Chart").click();
  await pick("Under").click();
  await expect(dialog.locator('[data-row-destination="under"]')).toContainText("Chart");
  await pick("Done").click();
  await expect(dialog).toHaveCount(0);
  await page.goto("/node/charts");
  await expect(chart("top")).toHaveAttribute("data-place", "under");
  expect(
    await chart("top").evaluate((el) => el.parentElement?.clientHeight),
  ).toBeGreaterThanOrEqual(108);
});
