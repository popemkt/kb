// Deliberately .e2e.ts: Bun's recursive unit-test discovery must not load it.
//
// A field's form (DESIGN.md → Data model → field display; DESIGN-UI.md →
// Field values → a field's form): an inline form draws the field's values
// on the node's own line, after its text and before its tag chips,
// read-only at rest, and a press opens the field's normal editor as a row
// among the rows. On a narrow pane the values cut short and wrap, and
// nothing overflows. Screenshots of the row at desktop and 390px, and of
// the field's settings page, are written beside the run.
import { FIELD_TYPE_OPTION_IDS } from "@kb/model";
import type { APIRequestContext, Locator, Page } from "playwright/test";
import { expect, test } from "./harness-test.ts";

const ROOT = "render.fixture.root";

const ref = (v: string) => ({ t: "ref", v });

/** Where `locator` is drawn; a test fails when it is not drawn at all. */
async function box(locator: Locator) {
  const rect = await locator.boundingBox();
  expect(rect).not.toBeNull();
  return rect ?? { x: 0, y: 0, width: 0, height: 0 };
}

/** Wait out the page's enter transition, so a screenshot shows it settled. */
const settled = (page: Page) =>
  page.waitForFunction(() =>
    document.getAnimations().every((animation) => animation.playState !== "running"),
  );

/**
 * An expense node `<p>.n.dinner` ("Dinner") with three inline fields —
 * amount (text), payer (ref to "Me"), stay (date) — and one hidden field,
 * note, which stays a chip whatever its form.
 */
async function seedExpense(request: APIRequestContext, p: string) {
  const action = async (id: string, input: Record<string, unknown>) => {
    const response = await request.post("/api/action", { data: { id, input } });
    const receipt = await response.json();
    expect(receipt.status, JSON.stringify(receipt)).toBe("succeeded");
  };
  const field = async (
    name: string,
    type: string,
    props: Array<{ field: string; value: unknown }> = [],
  ) =>
    action("node.add", {
      id: `${p}.f.${name}`,
      text: name,
      parent: ROOT,
      props: [
        { field: "sys.f.type", value: ref("sys.field") },
        { field: "sys.f.fieldType", value: ref(type) },
        { field: "sys.f.form", value: ref("sys.form.inline") },
        { field: "sys.f.cardinality", value: ref("sys.cardinality.one") },
        ...props,
      ],
    });
  await field("amount", FIELD_TYPE_OPTION_IDS.text);
  await field("payer", FIELD_TYPE_OPTION_IDS.ref);
  await field("stay", FIELD_TYPE_OPTION_IDS.date);
  await action("node.add", {
    id: `${p}.f.note`,
    text: "note",
    parent: ROOT,
    props: [
      { field: "sys.f.type", value: ref("sys.field") },
      { field: "sys.f.fieldType", value: ref(FIELD_TYPE_OPTION_IDS.text) },
      { field: "sys.f.show", value: ref("sys.show.hidden") },
    ],
  });
  await action("node.add", {
    id: `${p}.t.expense`,
    text: "expense",
    parent: ROOT,
    props: [
      { field: "sys.f.type", value: ref("sys.tag") },
      ...[`${p}.f.amount`, `${p}.f.payer`, `${p}.f.stay`, `${p}.f.note`].map((v) => ({
        field: "sys.f.fields",
        value: ref(v),
      })),
    ],
  });
  await action("node.add", {
    id: `${p}.n.me`,
    text: "Me",
    parent: ROOT,
    props: [],
  });
  // The page the dinner row stands in: its parent's page, where the row is
  // an ordinary outline row with its own line.
  await action("node.add", {
    id: `${p}.trip`,
    text: "Trip",
    parent: ROOT,
    props: [],
  });
  const today = new Date();
  const stay = [
    today.getFullYear(),
    `${today.getMonth() + 1}`.padStart(2, "0"),
    `${today.getDate()}`.padStart(2, "0"),
  ].join("-");
  await action("node.add", {
    id: `${p}.n.dinner`,
    text: "Dinner",
    parent: `${p}.trip`,
    props: [
      { field: "sys.f.type", value: ref(`${p}.t.expense`) },
      { field: `${p}.f.amount`, value: { t: "str", v: "€360.00" } },
      { field: `${p}.f.payer`, value: ref(`${p}.n.me`) },
      { field: `${p}.f.stay`, value: { t: "str", v: stay } },
      { field: `${p}.f.note`, value: { t: "str", v: "window seat" } },
    ],
  });
}

test("inline form: the values on the node's line, a press opening the field's editor", async ({
  page,
  request,
}, testInfo) => {
  await seedExpense(request, "il1");
  await page.goto(`/node/il1.trip`);
  const row = page.locator('[data-node-row][data-node-id="il1.n.dinner"]').first();
  await expect(row).toBeVisible();
  const line = row.locator("[data-inline-fields]").first();
  await expect(line).toBeVisible();
  const inline = (field: string) => row.locator(`[data-inline-value="${field}"]`);
  await expect(inline("il1.f.amount")).toHaveText("€360.00");
  await expect(inline("il1.f.payer")).toHaveText("Me");
  await expect(inline("il1.f.stay")).toHaveText("Today");

  // After the text, before the tag chips: the text reads first, the values
  // follow it in the text's flow, and the chips (a float) sit on the line's
  // right edge, past the values.
  const textBox = await box(row.locator(".kb-md-view").first());
  const amountBox = await box(inline("il1.f.amount"));
  const chipsBox = await box(row.locator("[data-node-trailing]").first());
  expect(amountBox.x).toBeGreaterThanOrEqual(textBox.x);
  expect(amountBox.x + amountBox.width).toBeLessThanOrEqual(chipsBox.x + 0.5);

  await settled(page);
  await row.screenshot({ path: testInfo.outputPath("inline-fields-desktop.png") });

  // A press opens the field's normal editor: the row opens (the values stood
  // on its line while it was closed) and the field is a row among the rows,
  // the keyboard on its value; the line's value gives way to it.
  await inline("il1.f.amount").click();
  const fields = page.locator(`[data-fields-for="il1.n.dinner"]`).first();
  await expect(fields).toBeVisible();
  const value = fields.locator(`[data-field-values="il1.f.amount"] [data-value-slot]`).first();
  await expect(value).toBeFocused();
  await expect(row.locator(`[data-inline-value="il1.f.amount"]`)).toHaveCount(0);
  // The section still draws no row for the other inline fields, and the
  // hidden field stays a chip whatever its show.
  await expect(fields.locator('[data-field-values="il1.f.payer"]')).toHaveCount(0);
  await expect(fields.locator('[data-field-chip="il1.f.note"]')).toHaveText("note");
  // Enter opens the caret editor at the value's end; typing edits as on any value.
  await page.keyboard.press("Enter");
  await page.keyboard.type(" + tip");
  await page.keyboard.press("Enter");
  await expect
    .poll(async () => {
      const response = await request.post("/api/action", {
        data: { id: "node.get", input: { id: "il1.n.dinner" } },
      });
      return JSON.stringify(await response.json());
    })
    .toContain("€360.00 + tip");
  await page.keyboard.press("Escape");
  await expect(row).toBeFocused();
});

test("at 390px the inline values cut short and wrap inside the pane, and nothing overflows", async ({
  page,
  request,
}, testInfo) => {
  await seedExpense(request, "il2");
  await page.setViewportSize({ width: 390, height: 760 });
  await page.goto(`/node/il2.trip`);
  const row = page.locator('[data-node-row][data-node-id="il2.n.dinner"]').first();
  await expect(row).toBeVisible();
  const line = row.locator("[data-inline-fields]").first();
  await expect(line).toBeVisible();
  const right = await line.evaluate((el) => el.getBoundingClientRect().right);
  expect(right).toBeLessThanOrEqual(390.5);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await settled(page);
  await row.screenshot({ path: testInfo.outputPath("inline-fields-390.png") });
});

test("the field's settings page draws form beside show, one option set each", async ({
  page,
  request,
}, testInfo) => {
  await seedExpense(request, "il3");
  await page.goto(`/node/il3.f.amount`);
  const fields = page.locator(`[data-fields-for="il3.f.amount"]`).first();
  await expect(fields).toBeVisible();
  await expect(fields.getByText("show", { exact: true }).first()).toBeVisible();
  await expect(fields.getByText("form", { exact: true }).first()).toBeVisible();
  // The form row draws the picked option; its picker lists all three.
  const formRow = fields.locator("[data-field-row]").filter({ hasText: "form" }).first();
  await expect(formRow).toContainText("on the line");
  await formRow.locator("[data-value-slot]").focus();
  await page.keyboard.press("Enter");
  const picker = page.locator("[data-picker-list]").first();
  await expect(picker).toBeVisible();
  for (const label of ["label and value", "value only", "on the line"]) {
    await expect(picker).toContainText(label);
  }
  await settled(page);
  await fields.screenshot({ path: testInfo.outputPath("field-settings-form.png") });
});
