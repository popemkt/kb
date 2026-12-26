// Deliberately .e2e.ts: Bun's recursive unit-test discovery must not load it.
//
// Quiet actions on a phone (DESIGN-UI.md → Outline layout → A quiet action
// shows and presses together), end to end in a browser that has a finger and
// no hover: no control a person cannot see takes a press; a tap beside a
// value lands on the value; the value's actions show with its focus, each a
// finger wide; and pressing one does what it says. What a finger deletes or
// moves it can take back, there being no ⌘Z.
import type { APIRequestContext, Locator, Page } from "playwright/test";
import { present } from "@kb/model";
import { Fingers } from "./fingers.ts";
import { expect, test } from "./harness-test.ts";

const ROOT = "render.fixture.root";
const MOOD = "render.touch.mood";
const TAG = "render.touch.tag";

test.use({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
  deviceScaleFactor: 1,
});

/** Run kb action `id` over the API, and answer its output. */
async function invoke<T>(request: APIRequestContext, id: string, input: unknown): Promise<T> {
  const response = await request.post("/api/action", { data: { id, input } });
  const receipt = (await response.json()) as { status: string; message?: string; output?: T };
  expect(receipt.status, receipt.message).toBe("succeeded");
  if (receipt.output === undefined) throw new Error(`${id} answered nothing`);
  return receipt.output;
}

/** A tagged row under the root whose text field `mood` holds "calm". */
async function moody(request: APIRequestContext): Promise<string> {
  await invoke(request, "field.define", { name: "mood", id: MOOD });
  await invoke(request, "tag.define", { name: "moody", id: TAG });
  const { id } = await invoke<{ id: string }>(request, "node.add", {
    text: "A row with a mood",
    parent: ROOT,
    tags: [TAG],
    props: [{ field: MOOD, value: { t: "str", v: "calm" } }],
  });
  return id;
}

/** The moods the store holds for `id`. */
async function moodsOf(request: APIRequestContext, id: string): Promise<unknown[]> {
  const { node } = await invoke<{ node: { props: Record<string, { v: unknown }[]> } }>(
    request,
    "node.get",
    { id },
  );
  return (node.props[MOOD] ?? []).map((value) => value.v);
}

/** The controls on the page not to be seen, itself or by all it says, and whether each takes a press. */
const unseen = (page: Page) =>
  page.evaluate(() => {
    // oxlint-disable-next-line unicorn/consistent-function-scoping -- it runs in the page, which has nothing of this file
    const opacityOf = (el: Element) => {
      let opacity = 1;
      for (let at: Element | null = el; at !== null; at = at.parentElement) {
        opacity *= Number(getComputedStyle(at).opacity);
      }
      return opacity;
    };
    /** What draws it: its words and pictures, or the control where it has none of either. */
    // oxlint-disable-next-line unicorn/consistent-function-scoping -- it runs in the page, which has nothing of this file
    const drawnBy = (el: Element) => {
      const says = [...el.querySelectorAll("*")].filter(
        (at) => at.tagName === "svg" || (at.childElementCount === 0 && at.textContent !== ""),
      );
      return says.length === 0 ? [el] : says;
    };
    return [...document.querySelectorAll<HTMLElement>("button, a, [role='button']")].flatMap(
      (el) => {
        if (el.getBoundingClientRect().width === 0) return [];
        if (drawnBy(el).some((at) => opacityOf(at) >= 0.05)) return [];
        const { pointerEvents } = getComputedStyle(el);
        return [{ name: el.getAttribute("aria-label") ?? el.innerText, pointerEvents }];
      },
    );
  });

test("no control a person cannot see takes a tap, on any page", async ({ page, request }) => {
  const row = await moody(request);
  const { id: ontology } = await invoke<{ id: string }>(request, "node.add", {
    text: "Moods",
    tags: ["sys.tag.ontology"],
    props: [{ field: "sys.f.onto.include", value: { t: "ref", v: TAG } }],
  });
  const seen = new Set<string>();
  for (const path of [`/node/${row}`, `/node/${ROOT}`, `/node/${TAG}`, `/o/${ontology}`, "/"]) {
    await page.goto(path);
    await expect(page.locator("[data-main-region]").first()).toContainText(/\S/);
    await expect
      .poll(async () => (await unseen(page)).filter((el) => el.pointerEvents !== "none"), {
        message: path,
      })
      .toEqual([]);
    for (const { name } of await unseen(page)) seen.add(name);
  }
  // The audit saw what it is about: a value's actions, hidden until it is tapped.
  expect([...seen]).toEqual(expect.arrayContaining(["Remove this value", "Add a value"]));
});

test("a tap beside a value lands on the value, and shows its actions a finger wide @webkit", async ({
  page,
  request,
}) => {
  const row = await moody(request);
  await page.goto(`/node/${row}`);
  const stack = page.locator(`[data-field-values="${MOOD}"]`);
  await expect(stack).toContainText("calm");
  const box = present(await stack.boundingBox(), "the field's values");
  const words = present(
    await stack.getByText("calm", { exact: true }).evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const { right, top, height } = range.getBoundingClientRect();
      return { right, y: top + height / 2 };
    }),
    "the value's words",
  );

  // At rest the value has its whole column: no room is kept for actions a finger has not asked for.
  const slot = present(await stack.locator("[data-value-slot]").boundingBox(), "the value");
  expect(slot.width).toBeCloseTo(box.width, 0);

  // Every 10px to the right of the words, up to the field's end, is the value's.
  for (const x of [words.right + 20, box.x + box.width - 30, box.x + box.width - 6]) {
    await page.goto(`/node/${row}`);
    await expect(stack).toContainText("calm");
    await page.touchscreen.tap(x, words.y);
    await expect
      .poll(() =>
        page.evaluate(() => {
          const { activeElement } = document;
          const caret = getSelection()?.focusOffset;
          return `${activeElement?.textContent}@${caret}`;
        }),
      )
      .toBe("calm@4");
    expect(await moodsOf(request, row)).toEqual(["calm"]);
  }

  // While its text is written the actions stand on the line under it, off its words.
  const width = (label: string) =>
    stack.getByLabel(label).evaluate((el) => {
      const { top, height } = el.getBoundingClientRect();
      const mine = (x: number) => el.contains(document.elementFromPoint(x, top + height / 2));
      return Array.from({ length: window.innerWidth }, (_, x) => x).filter(mine).length;
    });
  const remove = present(await stack.getByLabel("Remove this value").boundingBox(), "its remove");
  expect(remove.y).toBeGreaterThan(words.y);
  expect(await width("Remove this value")).toBeGreaterThanOrEqual(43);
  expect(await width("Add a value")).toBeGreaterThanOrEqual(24);
  await page.touchscreen.tap(
    ...(await stack.getByLabel("Remove this value").evaluate((el) => {
      const at = el.getBoundingClientRect();
      return [at.x + at.width / 2, at.y + at.height / 2] as [number, number];
    })),
  );
  await expect.poll(() => moodsOf(request, row)).toEqual([]);
});

test("an ontology's chip is removed by a finger on its ×", async ({ page, request }) => {
  await moody(request);
  const { id: ontology } = await invoke<{ id: string }>(request, "node.add", {
    text: "Moods",
    tags: ["sys.tag.ontology"],
    props: [{ field: "sys.f.onto.include", value: { t: "ref", v: TAG } }],
  });
  await page.goto(`/o/${ontology}`);
  const remove = page.getByRole("button", { name: "Remove include moody" });
  await expect(remove).toBeVisible();
  const takes = await remove.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const mine = (x: number, y: number) => el.contains(document.elementFromPoint(x, y));
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    const reach = Array.from({ length: 61 }, (_, i) => i - 30);
    return {
      width: reach.filter((by) => mine(x + by, y)).length,
      height: reach.filter((by) => mine(x, y + by)).length,
    };
  });
  expect(takes.width).toBeGreaterThanOrEqual(43);
  expect(takes.height).toBeGreaterThanOrEqual(23);
});

/** The props the store holds for `id`, or null when it holds no such node. */
async function propsOf(request: APIRequestContext, id: string): Promise<unknown> {
  const response = await request.post("/api/action", { data: { id: "node.get", input: { id } } });
  const receipt = (await response.json()) as { output?: { node?: { props?: unknown } } };
  return receipt.output?.node?.props ?? null;
}

test("a row deleted by touch says so, and Undo puts it back with its fields", async ({
  page,
  request,
}) => {
  const id = await moody(request);
  const held = await propsOf(request, id);
  // Rows under it, so it can stand mid-screen with room for its menu below.
  for (let i = 0; i < 16; i += 1) {
    await invoke(request, "node.add", { text: `Below ${i}`, parent: ROOT });
  }
  await page.goto(`/node/${ROOT}`);
  const row = page.locator(`[data-node-row="true"][data-node-id="${id}"]`);
  await expect(row).toBeVisible();
  await row.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const bullet = present(await row.locator(".bullet-container").boundingBox(), "the bullet");
  const at = { x: bullet.x + bullet.width / 2, y: bullet.y + bullet.height / 2 };
  const fingers = await Fingers.on(page);
  await fingers.touch(at);
  const menu = page.locator('[data-palette-list="true"]');
  await expect(menu).toBeVisible();
  await fingers.lift();
  // The menu keeps the lift's own click; a tap after it is the person's.
  await page.waitForTimeout(500);
  await menu.getByRole("option", { name: "Delete node" }).tap();
  await expect(row).toHaveCount(0);
  await expect.poll(() => propsOf(request, id)).toBeNull();

  const said = page.locator('[data-kind="info"]');
  await expect(said).toContainText("Deleted A row with a mood");
  await said.getByRole("button", { name: "Undo" }).tap();
  await expect(row).toBeVisible();
  await expect.poll(() => propsOf(request, id)).toEqual(held);
  await expect(said).toHaveCount(0);
});

/** How wide the ground is, along each button's middle, whose press is its own. */
const reach = (buttons: Locator) =>
  buttons.evaluateAll((all) =>
    all.map((el) => {
      const box = el.getBoundingClientRect();
      const y = box.y + box.height / 2;
      const own = Array.from({ length: window.innerWidth }, (_, x) => x).filter((x) =>
        el.contains(document.elementFromPoint(x, y)),
      );
      return own.length;
    }),
  );

test("a small control a finger must hit is a finger wide, and takes no other's press", async ({
  page,
  request,
}) => {
  await invoke(request, "node.add", {
    id: "render.touch.canvas",
    text: "Phone canvas",
    tags: ["sys.tag.canvas"],
  });
  await page.goto("/canvas/render.touch.canvas");
  for (const name of ["All canvases", "New page"]) {
    const button = page.getByRole("button", { name, exact: true });
    await expect(button).toBeVisible();
    for (const width of await reach(button)) expect(width, name).toBeGreaterThanOrEqual(43);
  }

  await invoke(request, "field.define", { name: "Due", id: "render.touch.due" });
  await invoke(request, "node.update", {
    id: "render.touch.due",
    setProps: [{ field: "sys.f.fieldType", value: { t: "ref", v: "sys.ft.date" } }],
  });
  const { id: row } = await invoke<{ id: string }>(request, "node.add", {
    text: "A row with a day",
    parent: ROOT,
    props: [{ field: "render.touch.due", value: { t: "str", v: "2026-11-14" } }],
  });
  await page.goto(`/node/${row}`);
  const due = page.locator('[data-field-values="render.touch.due"]');
  await due.getByText("Nov 14").tap();
  const months = page.getByRole("button", { name: /^(?:Previous|Next) month$/ });
  await expect(months).toHaveCount(2);
  for (const width of await reach(months)) expect(width).toBeGreaterThanOrEqual(43);
  // The calendar covers neither of the date's own.
  const actions = due.getByRole("button", { name: /^(?:Remove this|Add a) value$/ });
  await expect(actions).toHaveCount(2);
  for (const width of await reach(actions)) expect(width).toBeGreaterThanOrEqual(24);
});
