// Deliberately .e2e.ts: Bun's recursive unit-test discovery must not load it.
//
// What a narrow screen shows stays on it: a page never slides sideways, and
// a way out is never past the edge (DESIGN-UI.md → Fields → Where a field row
// is drawn sets its label column; Scope never dead-ends).
import type { Page } from "playwright/test";
import { expect, test } from "./harness-test.ts";

const TAG = "render.phone.tag";

test.use({ hasTouch: true, isMobile: true, deviceScaleFactor: 1 });

/** Run kb action `id` over the API, and answer its output. */
async function invoke<T>(page: Page, id: string, input: unknown): Promise<T> {
  const response = await page.request.post("/api/action", { data: { id, input } });
  const said = (await response.json()) as { status: string; message?: string; output?: T };
  expect(said.status, said.message).toBe("succeeded");
  if (said.output === undefined) throw new Error(`${id} answered nothing`);
  return said.output;
}

for (const width of [390, 360]) {
  test.describe(`at ${width}px`, () => {
    test.use({ viewport: { width, height: 844 } });

    for (const part of ["general", "appearance"]) {
      test(`Settings, ${part}, stays on the screen, its cards and its names whole`, async ({
        page,
      }) => {
        await page.goto(`/settings/${part}`);
        const settings = page.getByTestId("settings-page");
        await expect(settings.locator("[data-field-row]").first()).toBeVisible();
        const drawn = () =>
          settings.evaluate((el) => {
            const margin = 16;
            const boxes = [...el.querySelectorAll("[data-field-row], [role=radio]")];
            const names = [...el.querySelectorAll("[data-field-name] > span")];
            return {
              rows: boxes.length > 0,
              past: boxes.filter(
                (box) => box.getBoundingClientRect().right > window.innerWidth - margin,
              ).length,
              cut: names
                .filter((name) => name.scrollWidth > name.clientWidth)
                .map((n) => n.textContent),
            };
          });
        if (part === "appearance") await expect(settings.getByRole("radio").first()).toBeVisible();
        await expect.poll(drawn).toEqual({ rows: true, past: 0, cut: [] });
      });
    }

    test("an ontology's bar keeps its views and its Exit on the screen", async ({ page }) => {
      await invoke(page, "tag.define", { name: "moody", id: TAG });
      const { id } = await invoke<{ id: string }>(page, "node.add", {
        text: "An ontology with a name longer than a phone is wide",
        tags: ["sys.tag.ontology"],
        props: [{ field: "sys.f.onto.include", value: { t: "ref", v: TAG } }],
      });
      await page.goto(`/o/${id}`);
      const bar = page.locator("[data-ontology-scope-bar]");
      await expect(bar.getByRole("button", { name: "Exit" })).toBeVisible();
      const buttons = await bar.getByRole("button").evaluateAll((all) =>
        all.map((el) => {
          const { left, right, top, bottom } = el.getBoundingClientRect();
          return { left, right, lines: bottom - top };
        }),
      );
      for (const [at, { left, right, lines }] of buttons.entries()) {
        expect(left).toBeGreaterThanOrEqual(buttons[at - 1]?.right ?? 0);
        expect(right).toBeLessThanOrEqual(width);
        expect(lines, "on one line").toBeLessThan(28);
      }
    });
  });
}
