import { putIn } from "./arrange-page.ts";
import { expect, test } from "./harness-test.ts";

const pageExtension = `
import { Effect, definePlugin } from "kb-ext-sdk";
import { declaration } from "./probe.ts";
export { declaration };
const point = "outline.row-part";
function Chart({row, place, locked}) {
  if (row.id === "broken") throw new Error("chart refused this row");
  return <div data-chart={row.id} data-place={place} data-locked={String(locked)}
    style={{ height: 108, width: 750 }}>Chart<span data-cover="" style={{position:"absolute",inset:0,zIndex:4}}/></div>;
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
      action: async ({row}) => {
        if (row.id === "gap1") throw new Error("star refused");
        document.body.dataset.starred = row.id;
      }
    }});
    yield* ctx.contribute(parts, { id: "below", value: {
      label: "Details", places: ["below"], when: "point", text: ({row}) => "Details " + row.id
    }});
    for (const name of ["A","B","C","Failed","Empty","Hidden"]) {
      yield* ctx.contribute(parts, { id:"part"+name, value: {
        label:"Draw "+name, places:["end"], kind:name==="B"?"button":undefined, Component: ({row}) => {
          if (name==="Empty") return <span />;
          if (name==="Hidden") return <span hidden>wait</span>;
          if (name==="Failed") throw new Error("this part failed");
          return row.id==="gap0" ? <span>{"Visible "+name}</span> : null;
        }
      }});
    }
    for (const name of ["First","Next"]) {
      yield* ctx.contribute(parts, { id:"extra"+name, value: {
        label:name, places:["end"], when:"point",
        text: ({row}) => row.id==="gap1" ? name : null
      }});
    }
    yield* ctx.contribute(parts,{ id:"internal", value:{
      label:"Internal",places:["before"],draw:()=> "unreachable",atRest:()=>true
    }});
    yield* ctx.contribute(parts, { id:"noLabel", value: {
      get label(){throw new Error("missing translations")}, places:["after"], text:"unreachable"
    }});
    yield* ctx.contribute(parts, { id:"noPlaces", value: {
      label:"Bad places", get places(){throw new Error("missing places")}, text:"unreachable"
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
  const bounds = await chart("top").evaluate((e) => e.parentElement?.getBoundingClientRect());
  expect(bounds?.height).toBeGreaterThan(20);
  expect(bounds?.height).toBeLessThanOrEqual(24);
  expect(bounds?.width).toBeLessThanOrEqual(160);
  await expect(chart("broken")).toHaveCount(0);
  await expect(row("broken")).toContainText("Item broken");
  await expect(row("broken")).toContainText("Note broken");
  await expect(row("last")).toBeAttached();
  await expect(chart("last")).toHaveCount(0);
  await row("top").hover();
  await expect(row("top").getByRole("button", { name: "Star this" })).toHaveCount(0);
  await expect(row("top").getByRole("button", { name: /\d+ more/ })).toHaveCount(0);
  await row("gap0").getByRole("button", { name: "2 more" }).click();
  const more = page.getByRole("dialog", { name: "2 more" });
  await expect(more).toContainText("Visible C");
  await expect(more).not.toContainText("Draw Failed");
  await page.keyboard.press("Escape");
  // Moving focus from More must not retract Details between pointerdown
  // and pointerup on the following row.
  const failing = row("gap1");
  await failing.hover();
  await expect(failing.getByRole("button", { name: "1 more" })).toBeVisible();
  await expect(failing.getByText("Next", { exact: true })).toHaveCount(0);
  const top = () => failing.evaluate((el) => el.getBoundingClientRect().top);
  const before = await top();
  await failing.getByRole("button", { name: "Star this" }).click();
  await expect(failing.getByText("Next", { exact: true })).toBeVisible();
  await expect(failing.getByRole("button", { name: /more/ })).toHaveCount(0);
  expect(await top()).toBe(before);
  const star = row("last").getByRole("button", { name: "Star this" });
  await expect(star).toHaveCount(0);
  await row("last").scrollIntoViewIfNeeded();
  await expect(chart("last")).toHaveAttribute("data-locked", "false");
  const details = page.getByText("Details last", { exact: true });
  await expect(details).toBeVisible();
  const extraHeight = () =>
    row("last").evaluate(
      (el) => (el.closest("[data-row-line]")?.clientHeight ?? -1) - el.clientHeight,
    );
  const height = await extraHeight();
  expect(height).toBeGreaterThan(0);
  await row("last").hover();
  expect(await extraHeight()).toBe(height);
  await page.mouse.move(0, 0);
  await expect(details).toBeVisible();
  expect(await extraHeight()).toBe(height);
  await row("last").hover();
  await star.click();
  await expect(page.locator("body")).toHaveAttribute("data-starred", "last");
  await page.goto("/atlas/at/outline.row-part");
  const card = page.locator('[data-atlas-point="outline.row-part"]');
  await expect(card).toContainText("Outline rows");
  await card.getByRole("button", { name: "Arrange", exact: true }).click();
  const dialog = page.getByRole("region", { name: "Row layout" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "With slots" }).click();
  const pick = (name: string) => dialog.getByRole("button", { name, exact: true });
  for (const name of ["Invalid", "Internal", "Bad places"]) await expect(pick(name)).toHaveCount(0);
  await pick("Details").click();
  await expect(pick("On pointing")).toHaveCount(0);
  await pick("Star this").click();
  await pick("Take off the row").click();
  await pick("Chart").click();
  await putIn(dialog, "Under");
  await expect(dialog.locator('[data-row-destination="under"]')).toContainText("Chart");
  await pick("Done").click();
  await expect(dialog).toHaveCount(0);
  await page.goto("/node/charts");
  await expect(chart("top")).toHaveAttribute("data-place", "under");
  expect(
    await chart("top").evaluate((el) => el.parentElement?.clientHeight),
  ).toBeGreaterThanOrEqual(108);
  const hitTargets = async () => {
    for (const selector of [".bullet-container", ".kb-text-row"]) {
      const hit = await row("top")
        .locator(selector)
        .first()
        .evaluate((el) => {
          const box = el.getBoundingClientRect();
          const target = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
          return el.contains(target);
        });
      expect(hit, selector).toBe(true);
    }
  };
  await hitTargets();
  await row("broken").hover();
  await expect(row("broken").getByRole("button", { name: "Star this" })).toHaveCount(0);
  await row("top").locator(".bullet-container").click({ button: "right" });
  await expect(page.getByText("Copy as…", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Star this", { exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await row("broken").locator(".bullet-container").click({ button: "right" });
  await page.getByText("Star this", { exact: true }).first().click();
  await expect(page.locator("body")).toHaveAttribute("data-starred", "broken");
  const menuItem = page.getByText("Copy as…", { exact: true }).first();
  await expect(menuItem).toBeHidden();
  await row("gap1").locator(".bullet-container").click({ button: "right" });
  await page.getByText("Star this", { exact: true }).first().click();
  await expect(menuItem).toBeHidden();
  await expect(page.getByText("Could not run Star this", { exact: true }).first()).toBeVisible();
  await page.goto("/atlas/at/outline.row-part");
  await card.getByRole("button", { name: "Arrange", exact: true }).click();
  await pick("With slots").click();
  await pick("Chart").click();
  await putIn(dialog, "Below");
  await pick("Done").click();
  await page.goto("/node/charts");
  await expect(chart("top")).toHaveAttribute("data-place", "below");
  await hitTargets();
});

test("an installed action, text or drawing has one place in the dock even if nothing draws", async ({
  page,
}) => {
  await page.goto("/atlas/at/outline.row-part");
  await page
    .locator('[data-atlas-point="outline.row-part"]')
    .getByRole("button", { name: "Arrange", exact: true })
    .click();
  const editor = page.getByRole("region", { name: "Row layout" });
  await editor.getByRole("button", { name: "With slots" }).click();
  const dock = editor.getByRole("region", { name: "Not on the row" });
  const pick = (name: string) => editor.getByRole("button", { name, exact: true });
  for (const name of ["Note", "Draw Empty", "Star this", "Draw B"]) {
    await pick(name).click();
    await pick("Take off the row").click();
    await expect(dock.getByRole("button", { name, exact: true })).toBeVisible();
  }
  await dock.getByRole("searchbox").fill("probe");
  await pick("Filter by Buttons").click();
  await expect(dock.locator("[data-row-part]")).toHaveCount(2);
  await expect(dock).toContainText("Star this");
  await expect(dock).toContainText("Draw B");
  await pick("Filter by Info").click();
  await expect(dock.locator("[data-row-part]")).toHaveCount(2);
  await expect(dock).toContainText("Note");
  await expect(dock).toContainText("Draw Empty");
  await pick("Filter by All").click();
  await expect(dock.locator("[data-row-part]")).toHaveCount(4);
  await dock.getByRole("searchbox").fill("Star this");
  await expect(dock.locator("[data-row-part]")).toHaveCount(1);
  await pick("Star this").dragTo(editor.locator('[data-row-destination="end"]'));
  await expect(dock.locator("[data-row-part]")).toHaveCount(0);
  await expect(editor.locator('[data-row-destination="end"]')).toContainText("Star this");
});

const ref = (field: string, v: string) => ({ field, value: { t: "ref", v } });

test("a slot with fields and a row without them keep the same order after reload @webkit", async ({
  page,
  request,
}) => {
  const add = async (id: string, props: unknown[] = []) => {
    const data = { id: "node.add", input: { id, text: id, position: 0, props } };
    const receipt = await (await request.post("/api/action", { data })).json();
    expect(receipt.status, receipt.message).toBe("succeeded");
  };
  await add("extras.field", [
    ref("sys.f.type", "sys.field"),
    ref("sys.f.fieldType", "sys.ft.text"),
  ]);
  await add("extras.tag", [ref("sys.f.type", "sys.tag"), ref("sys.f.fields", "extras.field")]);
  await add("gap0");
  await page.goto("/");
  const row = page.locator('[data-node-row][data-node-id="gap0"]').first();
  await expect(row).toBeVisible();
  const open = async () => {
    await page.keyboard.press("ControlOrMeta+k");
    await page.getByRole("combobox", { name: "Search and open" }).fill("row layout");
    await page.getByRole("option", { name: /Arrange rows/ }).click();
    await page.getByRole("button", { name: "With slots" }).click();
  };
  await open();
  const end = page.locator('[data-row-destination="end"]');
  await end.getByRole("button", { name: "End options" }).click();
  await page.getByRole("button", { name: "Show all", exact: true }).click();
  await page.keyboard.press("Escape");
  const parts = end.getByRole("button", { name: /^Draw [ABC]$/ });
  await expect(parts).toHaveText(["Draw A", "Draw B", "Draw C"]);
  await parts.first().dragTo(parts.last(), { targetPosition: { x: 1, y: 6 } });
  const expected = ["Draw B", "Draw A", "Draw C"];
  await expect(parts).toHaveText(expected);
  const rendered = row.getByText(/^Visible [ABC]$/);
  await expect(rendered).toHaveText(["Visible B", "Visible A", "Visible C"]);
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.reload();
  await expect(rendered).toHaveText(["Visible B", "Visible A", "Visible C"]);
  await open();
  await expect(parts).toHaveText(expected);
});
