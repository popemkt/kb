import { expect, test, uncaughtOn } from "./harness-test.ts";

const right = (element: Element) => element.getBoundingClientRect().right;
const ref = (field: string, v: string) => ({ field, value: { t: "ref", v } });
for (const phone of [false, true]) {
  test.describe(phone ? "Touch" : "Keyboard", () => {
    test.use(
      phone ? { viewport: { width: 390, height: 844 }, hasTouch: true, colorScheme: "dark" } : {},
    );
    test("row, field and title open the same protection details", async ({
      page,
      request,
      harness,
    }, info) => {
      const errors = uncaughtOn(page);
      const call = async (id: string, input: Record<string, unknown>) => {
        const response = await request.post("/api/action", {
          data: { id, input },
          headers: { Origin: harness.url },
        });
        const result = await response.json();
        expect(result.status, result.message).toBe("succeeded");
        return result.output;
      };
      await call("node.add", {
        id: "fare",
        text: "Amount",
        props: [ref("sys.f.type", "sys.field"), ref("sys.f.fieldType", "sys.ft.text")],
      });
      await call("node.add", { id: "trip", text: "Da Nang, March" });
      await call("node.add", {
        id: "bill",
        text: "Dinner by the river",
        parent: "trip",
        props: [{ field: "fare", value: { t: "str", v: "640,000 ₫" } }],
      });
      await call("node.add", { id: "note", text: "Find the receipt", parent: "bill" });
      await call("node.lock", { id: "bill", parts: ["node", "fields", "values"] });
      await page.goto("/node/trip");
      const row = page.locator('[data-node-row][data-node-id="bill"]').first();
      const why = page.getByRole("button", { name: "Why this row is locked" }).first();
      const dialog = page.getByRole("dialog", { name: "Locked by hand." });
      const more = dialog.getByRole("button", { name: "Also lock the list under it" });
      await expect(why).toBeAttached();
      await expect(why).not.toHaveAttribute("title");
      if (phone) {
        await row.getByText("Dinner by the river").tap();
        expect.soft(await why.evaluate(right)).toBeLessThanOrEqual(await row.evaluate(right));
        await why.tap();
      } else {
        await why.focus();
        await why.press("Enter");
      }
      await expect(more).toBeVisible();
      await expect(why).toHaveAttribute("aria-expanded", "true");
      await expect(why.locator("..")).toHaveCSS("opacity", "1");
      if (!phone) {
        await expect(dialog).not.toHaveAttribute("aria-modal", "true");
        const button = await why.boundingBox();
        const panel = await dialog.boundingBox();
        if (!button || !panel) throw new Error("Missing anchor or panel");
        expect(Math.abs(panel.y - button.y - button.height)).toBeLessThan(10);
        expect(panel.x).toBeLessThanOrEqual(button.x + button.width);
        expect(panel.x + panel.width).toBeGreaterThanOrEqual(button.x);
      }
      await expect(dialog.locator(":focus")).toHaveCount(1);
      await expect(dialog).toContainText(
        "Protected: its text, tags and place, its fields and their values.",
      );
      await expect(dialog).toContainText("Each row can still be edited.");
      await page.screenshot({ path: info.outputPath("hand.png"), animations: "disabled" });
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(why).toBeFocused();
      await expect(why).not.toHaveAttribute("aria-expanded", "true");
      await why.press("Enter");
      await more.click();
      await expect(dialog).toBeHidden();
      await page.goto("/node/bill");
      await expect(why).toBeAttached();
      if (phone) {
        await page.locator("[data-zoom-title-readonly]").first().tap();
        await why.tap({ timeout: 2300 });
      } else {
        await why.focus();
        await why.press("Space");
      }
      await expect(dialog).toContainText(
        "its fields, their values and the list directly under it.",
      );
      await expect(more).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      const field = page.locator('[data-field-row][data-field="fare"]').first();
      const value = field.getByRole("button", { name: "Why this value is locked" });
      await expect(value).toBeAttached();
      if (phone) {
        await field.getByText("640,000 ₫").tap();
        await value.tap({ timeout: 2300 });
      } else {
        await field.hover();
        await page.screenshot({ path: info.outputPath("field.png") });
        await value.focus();
        await value.press("Enter");
      }
      await expect(dialog).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(value).toBeFocused();
      await value.press("Enter");
      await dialog.getByRole("button", { name: "Unlock" }).click();
      await expect(why).toHaveCount(0);
      await expect(value).toHaveCount(0);
      await page.keyboard.press("ControlOrMeta+z");
      await expect(why).toBeAttached();
      expect(errors).toEqual([]);
    });
  });
}

test("a protected box, its keys and its list agree until Unlock", async ({
  page,
  request,
  harness,
}) => {
  const call = async (id: string, input: Record<string, unknown>) => {
    const response = await request.post("/api/action", {
      data: { id, input },
      headers: { Origin: harness.url },
    });
    const receipt = await response.json();
    expect(receipt.status, receipt.message).toBe("succeeded");
    return receipt.output;
  };
  await call("node.add", {
    id: "done",
    text: "Done",
    props: [ref("sys.f.type", "sys.field"), ref("sys.f.fieldType", "sys.ft.checkbox")],
  });
  await call("node.add", {
    id: "task",
    text: "Task",
    props: [
      ref("sys.f.type", "sys.tag"),
      ref("sys.f.fields", "done"),
      ref("sys.f.tag.check", "done"),
    ],
  });
  await call("node.add", { id: "plan", text: "Weekend" });
  await call("node.add", {
    id: "walk",
    text: "Go for a walk",
    parent: "plan",
    props: [ref("sys.f.type", "task")],
  });
  await call("node.add", { id: "boots", text: "Get the boots", parent: "walk" });
  await call("node.lock", { id: "walk", parts: ["node", "fields", "values", "children"] });
  await page.goto("/node/plan");
  const row = page.locator('[data-node-row][data-node-id="walk"]').first();
  const box = row.locator("[data-row-check]");
  await expect(box).toBeDisabled();
  const dialog = page.getByRole("dialog", { name: "Locked by hand." });
  for (const key of ["Enter", "ControlOrMeta+Enter", "Backspace"]) {
    await row.getByText("Go for a walk").click();
    await page.keyboard.press(key);
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(box).toHaveAttribute("aria-checked", "false");
  }
  await row.getByText("Go for a walk").click();
  await page.keyboard.press("ControlOrMeta+k");
  const menu = page.getByRole("dialog", { name: "Node commands" });
  await expect(menu.getByRole("option", { name: "Copy node ID" })).toBeVisible();
  await expect(menu.getByRole("option", { name: "Check", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.goto("/node/walk");
  await expect(page.locator("[data-zoom-title-readonly]")).toBeVisible();
  await expect(page.getByRole("button", { name: "New node", exact: true })).toHaveCount(0);
  await page.getByText("Get the boots", { exact: true }).first().click();
  await page.keyboard.press("Enter");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Unlock" }).click();
  await expect(page.locator("[data-zoom-title]")).toBeVisible();
  await expect(page.getByRole("button", { name: "New node", exact: true })).toBeAttached();
  await expect
    .poll(async () => (await call("node.get", { id: "walk" })).node.props["sys.f.lock"])
    .toBeUndefined();
  await page.goto("/node/plan");
  await expect(box).toBeEnabled();
  await box.click();
  await expect(box).toHaveAttribute("aria-checked", "true");
});
