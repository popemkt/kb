// Deliberately .e2e.ts: Bun's recursive unit-test discovery must not load it.
//
// A card is narrow, and what its values say comes first (DESIGN-UI.md →
// Fields): a reference is read by its name, cut short only where the name is
// longer than the line, its tags stand whole on the next line, and a date is
// whole while its actions are hidden. Shown, they stand whole at the end of its
// line, on a card as in a row and in a table's cell, and showing them moves
// nothing; a value that is edited keeps its line, its actions under it.
import type { APIRequestContext, Locator } from "playwright/test";
import { expect, settledBox, test } from "./harness-test.ts";

const ROOT = "render.fixture.root";
const ref = (v: string) => ({ t: "ref", v });
const str = (v: string) => ({ t: "str", v });
/** A text longer than a card's line, by a whole sentence. */
const WHY = "Because we said we would go there at least once before the summer";

async function add(request: APIRequestContext, input: Record<string, unknown>) {
  const response = await request.post("/api/action", { data: { id: "node.add", input } });
  expect((await response.json()).status).toBe("succeeded");
}

/** Two people and the two dated jobs they own, each with options picked, a frame shown as `view`. */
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
    ["cv.why", "reason", "sys.ft.text"],
  ] as const)
    await add(request, {
      id,
      text,
      parent: ROOT,
      props: [field, { field: "sys.f.fieldType", value: ref(type) }],
    });
  // An option field each way: labels, one of them longer than a card's line, and one stage.
  for (const [id, text, props, choices] of [
    ["cv.labels", "labels", [], ["outside", "waiting for somebody"]],
    [
      "cv.stage",
      "stage",
      [{ field: "sys.f.cardinality", value: ref("sys.cardinality.one") }],
      ["planned"],
    ],
  ] as const) {
    await add(request, {
      id,
      text,
      parent: ROOT,
      props: [field, { field: "sys.f.fieldType", value: ref("sys.ft.ref") }, ...props],
    });
    for (const name of choices)
      await add(request, { id: `${id}.${name.slice(0, 7)}`, text: name, parent: id });
  }
  await add(request, {
    id: "cv.view",
    text: "",
    parent: null,
    props: [
      { field: "sys.f.view", value: ref(view) },
      { field: "sys.f.view.group", value: ref("cv.owner") },
      { field: "sys.f.view.display", value: ref("cv.owner") },
      { field: "sys.f.view.display", value: ref("cv.due") },
      { field: "sys.f.view.display", value: ref("cv.labels") },
      { field: "sys.f.view.display", value: ref("cv.stage") },
      { field: "sys.f.view.display", value: ref("cv.why") },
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
        {
          field: "cv.labels",
          value: ref(owner === "cv.short" ? "cv.labels.outside" : "cv.labels.waiting"),
        },
        { field: "cv.stage", value: ref("cv.stage.planned") },
        { field: "cv.why", value: str(WHY) },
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

/**
 * Whether each of a value's actions is whole inside `within` and is what a
 * press on it reaches, on its middle and 9px each way: a target is at least
 * 18px wide and tall, however small it is drawn.
 */
async function inReach(action: Locator, within: Locator) {
  return action.evaluate(
    (button, inside) => {
      const a = button.getBoundingClientRect();
      const [x, y] = [a.left + a.width / 2, a.top + a.height / 2];
      const reach = [
        [x, y],
        [x - 9, y],
        [x + 9, y],
        [x, y - 9],
        [x, y + 9],
      ].map(([px = 0, py = 0]) => {
        const at = document.elementFromPoint(px, py);
        return at !== null && button.contains(at);
      });
      return { past: Math.max(0, a.right - inside.getBoundingClientRect().right), reach };
    },
    await within.elementHandle(),
  );
}

const WHOLE = { past: 0, reach: [true, true, true, true, true] };

for (const [surface, view, box] of [
  ["a row", null, "[data-field-row]"],
  ["a card", "sys.view.outline.board", "[data-field-row]"],
  ["a cell", "sys.view.outline.table", "td"],
] as const)
  test(`a value's remove and add are whole inside ${surface}`, async ({ page, request }) => {
    const path = await cards(request, view ?? "sys.view.outline.board");
    await page.setViewportSize({ width: 1280, height: 844 });
    // A row's fields are on the node's own page.
    for (const job of view === null ? ["cv.short.job", "cv.long.job"] : [null]) {
      await page.goto(job === null ? path : `/node/${job}`);
      const value = (text: string) => page.locator("[data-field-value]", { hasText: text }).first();
      const labels = job === "cv.long.job" ? ["waiting"] : ["outside"];
      for (const text of job === null ? ["2020", "outside", "waiting"] : ["2020", ...labels]) {
        const item = value(text);
        const within = page.locator(box, { has: item }).last();
        // Hidden, the add stands inside too: past the end, it would let the page scroll sideways.
        const hidden = await inReach(item.locator("[data-add-value]"), within);
        expect(hidden.past, `${text} at rest`).toBe(0);
        await item.locator("[data-value-slot]").hover();
        await settledBox(item.locator("[data-add-value]"));
        for (const action of ["[aria-label='Remove this value']", "[data-add-value]"])
          expect(await inReach(item.locator(action), within), `${text} ${action}`).toEqual(WHOLE);
      }
    }
  });

test("an option's remove goes with its chip while the picker is in its place", async ({
  page,
  request,
}) => {
  await cards(request, "sys.view.outline.board");
  await page.goto("/node/cv.short.job");
  const item = page.locator("[data-field-value]", { hasText: "planned" });
  const remove = item.locator("[aria-label='Remove this value']");
  const chip = await settledBox(item.locator("[data-option-chip]"));
  await item.locator("[data-option-chip]").hover();
  await expect(remove).toBeVisible();
  // The blank after the chip is the value's own: a press on it opens the picker.
  await page.mouse.click(chip.x + chip.width + 80, chip.y + chip.height / 2);
  const stage = page.locator('[data-field-values="cv.stage"]');
  await expect(stage.locator("input")).toBeVisible();
  await expect(stage.locator("[aria-label='Remove this value']")).toBeHidden();
});

for (const [surface, view, box] of [
  ["a row", null, "main"],
  ["a card", "sys.view.outline.board", "[data-view-card]"],
  ["a cell", "sys.view.outline.table", "tr"],
] as const)
  test(`pointing at a value moves nothing in ${surface}`, async ({ page, request }) => {
    const path = await cards(request, view ?? "sys.view.outline.board");
    // More labels than a narrow line holds, the last of them the longest.
    await add(request, { id: "cv.labels.far", text: "far away", parent: "cv.labels" });
    await add(request, {
      id: "cv.many",
      text: "A job with every label",
      parent: "cv.frame",
      props: [
        { field: "cv.due", value: str("2020-09-28") },
        { field: "cv.why", value: str(WHY) },
        ...["cv.labels.outside", "cv.labels.far", "cv.labels.waiting"].map((label) => ({
          field: "cv.labels",
          value: ref(label),
        })),
      ],
    });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(view === null ? "/node/cv.many" : path);
    const holder = page.locator(box, {
      has: page.locator("[data-field-value]", { hasText: "far" }),
    });
    /** Every value, chip and field of the job: where in it each is, and how big. */
    const places = () =>
      holder.evaluate((el) => {
        const from = el.getBoundingClientRect();
        return [
          ...el.querySelectorAll("[data-value-slot], [data-option-chip], [data-field-values]"),
        ].map((part) => {
          const { x, y, width, height } = part.getBoundingClientRect();
          return [x - from.x, y - from.y, width, height].map(Math.round).join(" ");
        });
      });
    await expect(holder.locator("[data-option-chip]")).toHaveCount(3);
    await page.mouse.move(2, 2);
    const rest = await places();
    for (const item of await holder.locator("[data-field-value]").all()) {
      await item.hover({ position: { x: 6, y: 8 } });
      expect(await places(), await item.innerText()).toEqual(rest);
    }
  });

test("a text's actions lie over its end with no gap between, and stand under it while it is edited", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(await cards(request, "sys.view.outline.board"));
  const card = page.locator("[data-view-card]").first();
  const item = card.locator("[data-field-value]", { hasText: "Because" });
  const words = item.locator("[data-editable-text]");
  const [remove, plus] = [
    item.locator("[aria-label='Remove this value']"),
    item.locator("[data-add-value]"),
  ];
  const slot = item.locator("[data-value-slot]");
  const rest = await settledBox(words);

  // Laid over the end of the first line: one unbroken ground, and the words keep their width.
  await slot.hover({ position: { x: 6, y: 8 } });
  const [first, second] = [await settledBox(remove), await settledBox(plus)];
  expect(second.x - (first.x + first.width)).toBeLessThanOrEqual(0);
  expect((await settledBox(words)).width).toBe(rest.width);
  await slot.focus();
  expect((await settledBox(words)).width).toBe(rest.width);

  // Edited, the words have the whole line and what is typed is not covered.
  await words.click({ position: { x: 20, y: 8 } });
  await expect(item.locator("[contenteditable=true]")).toBeFocused();
  const edited = await settledBox(words);
  expect(edited.width).toBe(rest.width);
  const under = await settledBox(remove);
  expect(under.y).toBeGreaterThanOrEqual(edited.y + edited.height - 1);

  // The press does not end the edit first and move the button away from the pointer.
  await page.mouse.click(under.x + under.width / 2, under.y + under.height / 2);
  await expect(card.locator("[data-field-value]", { hasText: "Because" })).toHaveCount(0);
  await page.reload();
  await expect(card.locator("[data-field-value]", { hasText: "planned" })).toBeVisible();
  await expect(card.locator("[data-field-value]", { hasText: "Because" })).toHaveCount(0);
});
