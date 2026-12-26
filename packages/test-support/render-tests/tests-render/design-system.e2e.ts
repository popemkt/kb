// Deliberately .e2e.ts: Bun's recursive unit-test discovery must not load it.
//
// The design-system switch in a real engine. What each contributed system's
// sheet sets is held to its contract by
// `ui/src/design-system-point.contract.test.tsx`, which reads the CSS as data;
// what only a browser can show is that choosing a system in Settings →
// Appearance paints the whole page with it. The part draws core's design-system
// field with the page's field editor, which lays it out as a gallery: a
// card per option, each holding that system's live sample
// (`data-option-preview`, which carries `data-theme`, so the cascade that
// paints it is that system's sheet). So for every system the gallery offers,
// in light and in dark, the root's computed `--background` and `--primary`
// must equal the ones the chosen card's sample resolves, and no two systems
// may paint the root alike.
import { TEXT_CONTRAST_OPTION_IDS, type TextContrast } from "@kb/appearance";
import { SYSTEM_IDS } from "@kb/model";
import type { Page } from "playwright/test";
import { expect, pressQuiet, test } from "./harness-test.ts";

const TOKENS = ["--background", "--primary"] as const;
const GALLERY = '[data-option-gallery="sys.f.design-system"]';

/**
 * The design-system field's gallery in Settings → Appearance: its cards,
 * once every one has drawn its sample. A card's sample loads in its own
 * lazy boundary, so the cards arrive before their samples, and one drawn
 * sample says nothing of the rest; a list read then holds only the samples
 * drawn so far.
 */
async function cards(page: Page) {
  const gallery = page.locator(GALLERY);
  await expect(gallery).toBeVisible();
  const found = gallery.locator('[role="radio"]');
  await expect(found.first()).toBeVisible();
  await expect(found.filter({ hasNot: page.locator("[data-option-preview]") })).toHaveCount(0);
  return found;
}

/**
 * Read a completed paint. The gallery can commit before the native snapshot
 * invokes the painter; style reads belong after that update, including when
 * the visual transition is skipped. Callback failures remain test failures.
 * Relies on transitionTheme starting synchronously from the graph subscription,
 * before React can show the gallery choice.
 */
async function paint(page: Page) {
  await page.evaluate(() => document.activeViewTransition?.updateCallbackDone);
  return page.evaluate(
    ({ tokens, gallery }) => {
      const read = (el: Element) =>
        tokens.map((token) => getComputedStyle(el).getPropertyValue(token).trim());
      const swatch = document.querySelector(
        `${gallery} [aria-checked="true"] [data-option-preview]`,
      );
      if (swatch === null) throw new Error("the chosen system shows no sample");
      return {
        theme: document.documentElement.getAttribute("data-theme"),
        swatchOf: swatch.getAttribute("data-option-preview"),
        root: read(document.documentElement),
        swatch: read(swatch),
      };
    },
    { tokens: [...TOKENS], gallery: GALLERY },
  );
}

for (const scheme of ["light", "dark"] as const) {
  test(`every design system paints the page it is chosen for (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto("/settings/appearance");
    const ids = await (
      await cards(page)
    ).evaluateAll((rows) =>
      rows.map(
        (row) =>
          row.querySelector("[data-option-preview]")?.getAttribute("data-option-preview") ?? "",
      ),
    );
    expect(ids.length).toBeGreaterThan(1);

    const painted = new Map<string, string>();
    for (const id of ids) {
      const choice = (await cards(page)).filter({
        has: page.locator(`[data-option-preview="${id}"]`),
      });
      await choice.click();
      await expect(choice).toHaveAttribute("aria-checked", "true");
      const now = await paint(page);
      expect([now.theme, now.swatchOf]).toEqual([id, id]);
      expect(
        now.root.every((value) => value !== ""),
        `${id}: tokens resolve`,
      ).toBe(true);
      expect(now.root, `${id}: the root is painted by ${id}'s sheet`).toEqual(now.swatch);
      painted.set(id, now.root.join(" | "));
    }
    // A switch that changed nothing would pass the check above for every id.
    expect(new Set(painted.values()).size, JSON.stringify([...painted])).toBe(ids.length);

    // The choice is core's setting, and the painter's record paints it again
    // before the graph loads: it survives a reload.
    const last = ids.at(-1) ?? "";
    await page.reload();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.getAttribute("data-theme")))
      .toBe(last);
  });
}

for (const scheme of ["light", "dark"] as const) {
  // The list is the browser's own, outside the page: what it is told is read, not what it drew.
  test(`the words of a select's list are read on its own ground (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto("/node/render.fixture.root");
    await pressQuiet(page.locator("[data-view-toolbar-gear]").first());
    await page.locator('[data-view-settings-button="true"]').first().click();
    const option = page.getByTestId("view-settings-popover").locator("select option").first();
    const { ground, contrast } = await option.evaluate((el) => {
      const ink = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
      if (ink === null) throw new Error("no 2d canvas");
      const { backgroundColor, color } = getComputedStyle(el);
      const drawn = (fill: string) => {
        ink.fillStyle = fill;
        ink.fillRect(0, 0, 1, 1);
        const [r = 0, g = 0, b = 0, a = 0] = ink.getImageData(0, 0, 1, 1).data;
        const [lr = 0, lg = 0, lb = 0] = [r, g, b].map((byte) => {
          const c = byte / 255;
          return c <= 0.040_45 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
        return { alpha: a, luminance: 0.2126 * lr + 0.7152 * lg + 0.0722 * lb };
      };
      const under = drawn(backgroundColor);
      const words = drawn(color);
      const [dim = 0, bright = 0] = [under.luminance, words.luminance].toSorted((x, y) => x - y);
      return { ground: under.alpha, contrast: (bright + 0.05) / (dim + 0.05) };
    });
    expect(ground, "the list has a ground of its own").toBe(255);
    expect(contrast).toBeGreaterThanOrEqual(4.5);
  });
}

type PaintControlWindow = Window & { releaseThemePaint?: () => void };

for (const presentation of ["animated", "skipped"] as const) {
  test(`a selected design system is measured after its native snapshot update (${presentation})`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/settings/appearance");
    await cards(page);
    const unchosen = page
      .locator(`${GALLERY} [role="radio"][aria-checked="false"]:has([data-option-preview])`)
      .first();
    const id = await unchosen.locator("[data-option-preview]").getAttribute("data-option-preview");
    const choice = (await cards(page)).filter({
      has: page.locator(`[data-option-preview="${id}"]`),
    });
    const before = await page.evaluate(() => document.documentElement.getAttribute("data-theme"));
    await page.evaluate(() => {
      const native = document.startViewTransition.bind(document);
      const gate = Promise.withResolvers<void>();
      (window as PaintControlWindow).releaseThemePaint = () => gate.resolve();
      document.startViewTransition = (update) => {
        if (typeof update !== "function") return native(update);
        return native(async () => {
          await gate.promise;
          return update();
        });
      };
    });
    await choice.click();
    await expect(choice).toHaveAttribute("aria-checked", "true");
    expect(await page.evaluate(() => document.documentElement.getAttribute("data-theme"))).toBe(
      before,
    );
    if (presentation === "skipped") {
      await page.evaluate(() => document.activeViewTransition?.skipTransition());
    }
    let measured = false;
    const measurement = paint(page).then((value) => {
      measured = true;
      return value;
    });
    await page.evaluate(() => document.documentElement.getAttribute("data-theme"));
    try {
      expect(measured, "a pending snapshot must not be measured as a completed paint").toBe(false);
    } finally {
      await page.evaluate(() => (window as PaintControlWindow).releaseThemePaint?.());
    }
    const after = await measurement;
    expect([after.theme, after.swatchOf]).toEqual([id, id]);
    expect(after.root).toEqual(after.swatch);
  });
}

/** What the four inks paint on the page, as sRGB bytes, loudest first, and the ground they stand on. */
async function inks(page: Page) {
  // The crossfade of a change lies over the page until it ends.
  await page.evaluate(() => document.activeViewTransition?.finished);
  return page.evaluate(() => {
    const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    if (context === null) throw new Error("no 2d canvas");
    const probe = document.body.appendChild(document.createElement("span"));
    const [ground = 0, ...drawn] = [
      "--background",
      "--foreground",
      "--muted-foreground",
      "--faint-foreground",
      "--mark-foreground",
    ].map((token) => {
      probe.style.color = `var(${token})`;
      context.fillStyle = getComputedStyle(probe).color;
      context.fillRect(0, 0, 1, 1);
      // kb's own inks are greys: one channel says how light each is.
      return context.getImageData(0, 0, 1, 1).data[1] ?? 0;
    });
    probe.remove();
    return {
      level: document.documentElement.getAttribute("data-text-contrast"),
      fromGround: drawn.map((ink) => Math.abs(ink - ground)),
    };
  });
}

for (const scheme of ["light", "dark"] as const) {
  // DESIGN-UI.md → Design tokens → Inks → Text contrast.
  test(`text contrast moves the four inks, and follows the device until one is chosen (${scheme})`, async ({
    page,
    request,
  }) => {
    await page.emulateMedia({ colorScheme: scheme, contrast: "no-preference" });
    await page.goto("/node/render.fixture.root");
    const paintedAt = async (level: TextContrast) => {
      await expect.poll(async () => (await inks(page)).level, { timeout: 20_000 }).toBe(level);
      return (await inks(page)).fromGround;
    };
    const shipped = await paintedAt("standard");
    await page.emulateMedia({ contrast: "more" });
    await paintedAt("strong");

    const painted = new Map<TextContrast, number[]>();
    for (const level of ["soft", "standard", "strong"] as const) {
      const value = { t: "ref", v: TEXT_CONTRAST_OPTION_IDS[level] };
      const response = await request.post("/api/action", {
        data: {
          id: "node.update",
          input: {
            id: "sys.extension.core",
            setProps: [{ field: SYSTEM_IDS.textContrastField, value }],
          },
        },
      });
      expect((await response.json()).status).toBe("succeeded");
      painted.set(level, await paintedAt(level));
    }
    expect(painted.get("standard"), "the standard is what ships").toEqual(shipped);
    for (const [quieter, louder] of [
      ["soft", "standard"],
      ["standard", "strong"],
    ] as const) {
      const above = painted.get(louder) ?? [];
      const moved = (painted.get(quieter) ?? []).map((ink, i) => (above[i] ?? 0) - ink);
      expect(
        moved.every((by) => by > 0),
        `every ink is further from the ground at ${louder} than at ${quieter}: ${moved.join(", ")}`,
      ).toBe(true);
    }

    await page.emulateMedia({ forcedColors: "active" });
    const forced = await inks(page);
    expect(new Set(forced.fromGround).size, "whatever the level, the device's one ink").toBe(1);
  });
}
