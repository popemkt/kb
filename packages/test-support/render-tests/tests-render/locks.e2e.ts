import type { APIRequestContext } from "playwright/test";
import { expect, test, uncaughtOn } from "./harness-test.ts";

const right = (element: Element) => element.getBoundingClientRect().right;
const ref = (field: string, v: string) => ({ field, value: { t: "ref", v } });
const actions =
  (request: APIRequestContext, origin: string) =>
  async (id: string, input: Record<string, unknown>) => {
    const response = await request.post("/api/action", {
      data: { id, input },
      headers: { Origin: origin },
    });
    const result = await response.json();
    expect(result.status, result.message).toBe("succeeded");
    return result.output;
  };
for (const phone of [false, true]) {
  test.describe(phone ? "Touch" : "Keyboard", () => {
    test.use(
      phone ? { viewport: { width: 390, height: 844 }, hasTouch: true, colorScheme: "dark" } : {},
    );
    test("Lock from a reference follows its note, returns focus and leaves the reference free @webkit", async ({
      page,
      request,
      harness,
    }) => {
      const call = actions(request, harness.url);
      await call("node.add", { id: "box", text: "Trip" });
      await call("node.add", { id: "note", text: "Buy tickets", parent: "box" });
      for (const id of ["here", "there"])
        await call("node.add", {
          id,
          text: "",
          parent: "box",
          props: [ref("sys.f.ref.target", "note")],
        });
      await page.goto("/node/box");
      const row = (id: string) =>
        page.locator('[data-node-row][data-node-id="' + id + '"]').first();
      const why = row("here").getByRole("button", { name: "Why this row is locked" });
      await row("here").getByText("Buy tickets").click();
      await page.keyboard.press("ControlOrMeta+k");
      await page.getByRole("option", { name: "Lock", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Locked by hand." });
      await expect(dialog).toContainText("Locks the note itself, everywhere it shows");
      await expect(dialog).not.toContainText("place");
      await expect(why).toHaveAttribute("aria-expanded", "true");
      await page.keyboard.press("Escape");
      await expect(why).toBeFocused();
      expect((await call("node.get", { id: "here" })).node.props["sys.f.lock"]).toBeUndefined();
      await page.reload();
      for (const id of ["here", "there", "note"])
        await expect(row(id).locator('[data-lock-for="note"]')).toBeAttached();
      await row("here").getByText("Buy tickets").click();
      await page.keyboard.type("!");
      expect((await call("node.get", { id: "note" })).node.text).toBe("Buy tickets");
      if (!(await dialog.isVisible())) await why.press("Enter");
      await dialog.getByRole("button", { name: "Unlock" }).click();
      await expect(page.locator("[data-lock-for=note]")).toHaveCount(0);
      await expect
        .poll(async () => (await call("node.get", { id: "note" })).node.props["sys.f.lock"])
        .toBeUndefined();
    });

    test("locking elsewhere while the caret is active exposes the padlock @webkit", async ({
      page,
      request,
      harness,
    }) => {
      const call = actions(request, harness.url);
      await call("node.add", { id: "box", text: "Plan" });
      await call("node.add", { id: "note", text: "Walk", parent: "box" });
      await page.goto("/node/box");
      const row = page.locator('[data-node-row][data-node-id="note"]').first();
      await row.getByText("Walk").click();
      await expect(row.getByRole("textbox")).toBeFocused();
      await call("node.lock", { id: "note", parts: ["node", "fields", "values"] });
      await expect(row.getByRole("textbox")).toHaveCount(0);
      await expect(row.locator("[data-lock-for=note]")).toBeAttached();
    });

    test("row, field and title open the same protection details", async ({
      page,
      request,
      harness,
    }, info) => {
      const errors = uncaughtOn(page);
      const call = actions(request, harness.url);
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

test("a deleted target keeps its reason on the row and title", async ({
  page,
  request,
  harness,
}) => {
  const call = actions(request, harness.url);
  await call("node.add", { id: "box", text: "Plan" });
  await call("node.add", { id: "note", text: "Walk" });
  await call("node.add", {
    id: "here",
    parent: "box",
    text: "",
    props: [ref("sys.f.ref.target", "note")],
  });
  await call("node.delete", { id: "note" });
  const why = page.getByRole("button", { name: "What this points at was deleted" });
  for (const id of ["box", "here"]) {
    await page.goto("/node/" + id);
    await expect(why.first()).toBeAttached();
    await why.first().press("Enter");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("What this points at was deleted");
    await page.keyboard.press("Escape");
  }
});
