// Deliberately .e2e.ts: Bun's recursive unit-test discovery must not load it.
//
// A card is narrow, and what its values say comes first (DESIGN-UI.md →
// Fields): a reference is read by its name, cut short only where the name is
// longer than the line, its tags stand whole on the next line, and a date is
// whole while its actions are hidden.
import type { APIRequestContext, Locator } from "playwright/test";
import { expect, test } from "./harness-test.ts";

const ROOT = "render.fixture.root";
const ref = (v: string) => ({ t: "ref", v });
const str = (v: string) => ({ t: "str", v });

async function add(request: APIRequestContext, input: Record<string, unknown>) {
  const response = await request.post("/api/action", { data: { id: "node.add", input } });
  expect((await response.json()).status).toBe("succeeded");
}

/** Two people and the two dated jobs they own, a frame shown as `view`. */
async function cards(request: APIRequestContext, view: string): Promise<string> {
  const tag = { field: "sys.f.type", value: ref("sys.tag") };
  const field = { field: "sys.f.type", value: ref("sys.field") };
  await add(request, { id: "cv.person", text: "colleague", parent: ROOT, props: [tag] });
  for (const [id, text] of [
    ["cv.short", "Ada"],
    ["cv.long", "Wilhelmina Featherstonehaugh of the northern workshop"],
  ] as const)
    await add(request, {
      id,
      text,
      parent: ROOT,
      props: [{ field: "sys.f.type", value: ref("cv.person") }],
    });
  for (const [id, text, type] of [
    ["cv.owner", "assignee", "sys.ft.ref"],
    ["cv.due", "deadline", "sys.ft.date"],
  ] as const)
    await add(request, {
      id,
      text,
      parent: ROOT,
      props: [field, { field: "sys.f.fieldType", value: ref(type) }],
    });
  await add(request, {
    id: "cv.view",
    text: "",
    parent: null,
    props: [
      { field: "sys.f.view", value: ref(view) },
      { field: "sys.f.view.group", value: ref("cv.owner") },
      { field: "sys.f.view.display", value: ref("cv.owner") },
      { field: "sys.f.view.display", value: ref("cv.due") },
    ],
  });
  await add(request, {
    id: "cv.frame",
    text: "Jobs",
    parent: ROOT,
    props: [{ field: "sys.f.views", value: ref("cv.view") }],
  });
  for (const owner of ["cv.short", "cv.long"])
    await add(request, {
      id: `${owner}.job`,
      text: "A job",
      parent: "cv.frame",
      props: [
        { field: "cv.owner", value: ref(owner) },
        { field: "cv.due", value: str("2020-09-28") },
      ],
    });
  return "/node/cv.frame";
}

/** How much of what an element says is drawn: its box, and the text it was given. */
function room(element: Locator) {
  return element.evaluate((el) => ({ box: el.clientWidth, text: el.scrollWidth }));
}

for (const [view, id] of [
  ["board", "sys.view.outline.board"],
  ["cards", "sys.view.outline.cards"],
] as const)
  for (const width of [1280, 390])
    test(`a ${view} card names what it references, at ${width}px`, async ({ page, request }) => {
      const path = await cards(request, id);
      await page.setViewportSize({ width, height: 844 });
      await page.goto(path);
      const value = (text: string) =>
        page.locator("[data-view-card] [data-ref-value]", { hasText: text });
      const name = value("Ada").getByText("Ada", { exact: true });
      await expect(name).toBeVisible();
      const short = await room(name);
      expect(short.text).toBeLessThanOrEqual(short.box);
      const chip = await value("Ada").getByText("colleague").boundingBox();
      const line = await value("Ada").boundingBox();
      if (chip === null || line === null) throw new Error("the value is not drawn");
      expect(chip.x + chip.width).toBeLessThanOrEqual(line.x + line.width + 1);

      // The value's actions, laid over its end, stand inside the card.
      const named = page.locator("[data-ref-value]", { hasText: "Ada" });
      const card = page.locator("[data-view-card]", { has: named });
      const plus = await card.locator("[data-add-value]").first().boundingBox();
      const frame = await card.boundingBox();
      if (plus === null || frame === null) throw new Error("the card's + is not drawn");
      expect(plus.x + plus.width).toBeLessThanOrEqual(frame.x + frame.width);

      // The long name has the whole line, and only then is it cut.
      const long = value("Wilhelmina").getByText(/^Wilhelmina/u);
      const cut = await room(long);
      const whole = await value("Wilhelmina").evaluate((el) => el.clientWidth);
      expect(cut.text).toBeGreaterThan(cut.box);
      expect(cut.box).toBeGreaterThan(whole - 2);
      expect(cut.box).toBeGreaterThan(80);

      // Nothing covers the end of a date while its actions are hidden.
      const covered = await page
        .locator("[data-view-card] [data-field-value]", { hasText: "2020" })
        .first()
        .locator(".kb-value-actions > *")
        .evaluateAll((els) => els.filter((el) => getComputedStyle(el).opacity !== "0").length);
      expect(covered).toBe(0);
    });
