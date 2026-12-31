import { expect, test, uncaughtOn } from "./harness-test.ts";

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
        await why.tap();
      } else {
        await why.focus();
        await why.press("Enter");
      }
      await expect(more).toBeVisible();
      await expect(dialog).toContainText("Each row can still be edited.");
      await page.screenshot({ path: info.outputPath("hand.png") });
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
      await expect(dialog).toContainText("the list directly under this row");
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
      await dialog.getByRole("button", { name: "Unlock" }).click();
      await expect(why).toHaveCount(0);
      await expect(value).toHaveCount(0);
      await page.keyboard.press("ControlOrMeta+z");
      await expect(why).toBeAttached();
      expect(errors).toEqual([]);
    });
  });
}
