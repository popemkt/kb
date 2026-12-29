// Deliberately .e2e.ts: Bun's recursive unit-test discovery must not load it.
//
// What a narrow screen shows stays on it: a page never slides sideways, and
// a way out is never past the edge (DESIGN-UI.md → Fields → Where a field row
// is drawn sets its label column; Scope never dead-ends; A modal is one
// component).
import type { Page } from "playwright/test";
import { expect, test } from "./harness-test.ts";
import { ScreenKeyboard } from "./screen-keyboard.ts";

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

/** Have the server's report say it refused an extension, as it says so of one not trusted here. */
async function refuseOne(page: Page): Promise<void> {
  const error = `not trusted on this machine (sha256:${"0123456789abcdef".repeat(4)})`;
  await page.route("**/api/action", async (route) => {
    const call = route.request().postDataJSON() as { id: string };
    if (call.id !== "extension.list") return route.continue();
    const response = await route.fetch();
    const receipt = (await response.json()) as { output: { failures: unknown[] } };
    receipt.output.failures = [{ file: "hello.ts", error }];
    return route.fulfill({ response, json: receipt });
  });
}

// Safari on an iPhone zooms the page to words under 16px as they are edited,
// and stays zoomed. A largest scale stops it there; another phone's browser
// takes one for the pinch's.
for (const { phone, userAgent, scale } of [
  {
    phone: "an iPhone is given a largest scale @webkit",
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
    scale: "maximum-scale=1",
  },
  {
    phone: "an Android phone is given none",
    userAgent:
      "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36",
    scale: undefined,
  },
]) {
  test.describe("the page's own scale", () => {
    test.use({ userAgent });

    test(phone, async ({ page }) => {
      const asked = await page.locator("meta[name=viewport]").getAttribute("content");
      expect(asked?.split(", ").find((part) => part.startsWith("maximum-scale"))).toBe(scale);
    });
  });
}

for (const width of [390, 360]) {
  test.describe(`at ${width}px`, () => {
    test.use({ viewport: { width, height: 844 } });

    test("a dialog is whole above the keyboard on the screen @webkit", async ({ page }) => {
      const keyboard = await ScreenKeyboard.on(page, { width, height: 844 });
      const { id } = await invoke<{ id: string }>(page, "node.add", {
        text: "Plan the trip",
        parent: "render.fixture.root",
      });
      await page.goto(`/node/${id}`);
      await expect(page.locator(`[data-frame-id="${id}"]`).first()).toBeVisible();
      await page.keyboard.press("ControlOrMeta+Shift+c");
      const dialog = page.getByRole("dialog", { name: "Copy as…" });
      await expect(dialog).toBeVisible();
      const box = () => dialog.evaluate((el) => el.getBoundingClientRect().toJSON() as DOMRect);
      expect((await box()).bottom).toBeCloseTo(844, 0);

      const end = await keyboard.open(336);
      await expect.poll(async () => (await box()).bottom).toBeCloseTo(end, 0);
      expect((await box()).top, "its title is on the screen").toBeGreaterThan(0);
      await expect(dialog.getByRole("button", { name: "Copy", exact: true })).toBeInViewport();
    });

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

    for (const [part, told] of [
      ["advanced", "refused-hello.ts"],
      ["extensions", null],
      ["devices", null],
    ] as const)
      test(`Settings, ${part}, never slides sideways, whatever it has to say`, async ({ page }) => {
        await refuseOne(page);
        await page.goto(`/settings/${part}`);
        const settings = page.getByTestId("settings-page");
        await expect(settings).toContainText(/\S/);
        if (told !== null) await expect(settings.getByTestId(told)).toContainText("cdef)");
        await expect(settings.getByRole("button").first()).toBeVisible();
        const wide = await page.evaluate(
          () =>
            [...document.querySelectorAll("*")].filter((el) => {
              const { overflowX } = getComputedStyle(el);
              return el.scrollWidth > el.clientWidth + 1 && /auto|scroll/.test(overflowX);
            }).length,
        );
        expect(wide).toBe(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
        await page.unrouteAll({ behavior: "ignoreErrors" });
      });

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
