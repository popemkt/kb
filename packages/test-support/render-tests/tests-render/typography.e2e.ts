// Deliberately .e2e.ts: Bun's recursive unit-test discovery must not load it.
//
// These assertions exist because the unit suite could not make them. It had
// two tests asserting that `tokens.css` *contains* `var(--kb-text)` inside
// `.kb-text`, and both passed for the token's entire life — while the rule was
// `font: var(--kb-text) inherit`, which is invalid CSS (a CSS-wide keyword may
// not be a shorthand component) and was therefore dropped whole. Every row
// silently inherited the 16px body size while field labels hard-coded 14.5px,
// which is the mismatch the owner could see. A source-text assertion cannot
// catch that class of bug; only a real engine computing real styles can.
import type { APIRequestContext, Locator, Page } from "playwright/test";
import { present } from "@kb/model";
import { expect, test } from "./harness-test.ts";

/** --type-body × --kb-text-leading, resolved. */
const TEXT_SIZE = 14.5;
const LINE_BOX = 23.2;

test("the row type scale is applied, not merely declared", async ({ page }) => {
  await page.goto("/");

  const applied = await page.evaluate(() => {
    const probe = document.createElement("span");
    probe.className = "kb-text";
    document.body.appendChild(probe);
    const style = getComputedStyle(probe);
    const out = {
      fontSize: Number.parseFloat(style.fontSize),
      lineHeight: Number.parseFloat(style.lineHeight),
      bodyFontSize: Number.parseFloat(getComputedStyle(document.body).fontSize),
    };
    probe.remove();
    return out;
  });

  expect(applied.fontSize).toBeCloseTo(TEXT_SIZE, 1);
  expect(applied.lineHeight).toBeCloseTo(LINE_BOX, 1);
  // The failure mode was silently inheriting the body size, so pin that too:
  // equality here is what "the token never applied" looked like.
  expect(applied.fontSize).not.toBeCloseTo(applied.bodyFontSize, 1);
});

test("node text and field labels resolve to one metric", async ({ page }) => {
  await page.goto("/");

  const row = page.locator(".node-content .kb-text").first();
  await expect(row).toBeVisible();

  const metrics = await page.evaluate(() => {
    // A FieldRow label is a .kb-text span; render one the same way the outline
    // does so the comparison holds even on a fixture with no props set.
    const probe = document.createElement("span");
    probe.className = "kb-text";
    document.body.appendChild(probe);
    const [node, label] = [document.querySelector(".node-content .kb-text"), probe].map((el) => {
      if (!el) return null;
      const style = getComputedStyle(el);
      return {
        fontSize: Number.parseFloat(style.fontSize),
        lineHeight: Number.parseFloat(style.lineHeight),
      };
    });
    probe.remove();
    return { node: node ?? null, label: label ?? null };
  });

  expect(metrics.node).not.toBeNull();
  const node = present(metrics.node, "node .kb-text metrics");
  const label = present(metrics.label, "label .kb-text metrics");
  expect(node.fontSize).toBeCloseTo(label.fontSize, 1);
  expect(node.lineHeight).toBeCloseTo(label.lineHeight, 1);
});

test("a trailing pill yields only the first line, and fills that line", async ({ page }) => {
  await page.goto("/");

  const geometry = await page.evaluate(() => {
    const host = document.createElement("div");
    host.style.cssText = "position:fixed;left:0;top:0;width:400px;visibility:hidden;z-index:99999";
    host.innerHTML = `
      <div class="relative min-h-6 min-w-0" data-probe-wrap>
        <span class="kb-text-trailing flex items-center gap-1.5" data-probe-float>
          <span class="kb-tag-group flex max-w-full min-w-0 flex-wrap items-center gap-x-1">
            <span class="kb-tag inline-flex items-center gap-1 rounded-sm px-1.5"
                  data-tag-chip="true">#todo</span>
          </span>
        </span>
        <div class="kb-text kb-text-row min-h-6 min-w-0" data-probe-text>Alpha beta
gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho
sigma tau upsilon</div>
      </div>`;
    document.body.appendChild(host);

    const text = host.querySelector("[data-probe-text]");
    if (text === null) throw new Error("missing [data-probe-text]");
    const float = host.querySelector("[data-probe-float]");
    if (float === null) throw new Error("missing [data-probe-float]");
    const chip = host.querySelector("[data-tag-chip]");
    if (chip === null) throw new Error("missing [data-tag-chip]");
    const wrap = host.querySelector("[data-probe-wrap]");
    if (wrap === null) throw new Error("missing [data-probe-wrap]");
    const range = document.createRange();
    range.selectNodeContents(text);
    // Whitespace at a wrap point can produce its own narrow rect; only the
    // laid-out line boxes matter here.
    const lines = [...range.getClientRects()]
      .map((rect) => rect.width)
      .filter((width) => width > 20);

    const out = {
      lines,
      floatWidth: float.getBoundingClientRect().width,
      floatHeight: float.getBoundingClientRect().height,
      chipHeight: chip.getBoundingClientRect().height,
      containerWidth: wrap.getBoundingClientRect().width,
    };
    host.remove();
    return out;
  });

  expect(geometry.lines.length).toBeGreaterThan(1);
  const [first, ...rest] = geometry.lines;
  const later = Math.max(...rest);

  // The whole point of the float: line one gives up the pill's width, and the
  // lines the pill never touches stay full width. A flex sibling — the previous
  // shape — narrows every line equally, so `first === later` is the red state.
  expect(present(first, "first line width")).toBeLessThan(later - 10);
  expect(later).toBeGreaterThan(geometry.containerWidth * 0.9);
  expect(geometry.containerWidth - later).toBeLessThan(geometry.floatWidth);

  // "Almost line height" (Tana): a readable pill, never a superscript, and
  // never so tall that it displaces a second line on its own.
  expect(geometry.chipHeight).toBeGreaterThan(LINE_BOX * 0.6);
  expect(geometry.floatHeight).toBeLessThanOrEqual(LINE_BOX);
});

/** Run kb action `id` over the API: the id of the node it made. */
async function make(request: APIRequestContext, id: string, input: unknown): Promise<string> {
  const response = await request.post("/api/action", { data: { id, input } });
  const said = (await response.json()) as {
    status: string;
    message?: string;
    output?: { id: string };
  };
  expect(said.status, said.message).toBe("succeeded");
  return present(said.output, `what ${id} answered`).id;
}

/** The ink an element's words are drawn in, or those of what stands before it. */
const inkOf = (el: Locator, pseudo?: string) =>
  el.first().evaluate((node, at) => getComputedStyle(node, at).color, pseudo);

/** The four inks as this look paints them, loudest first. */
const inksOf = (page: Page) =>
  page.evaluate(() =>
    ["foreground", "muted-foreground", "faint-foreground", "mark-foreground"].map((ink) => {
      const probe = document.body.appendChild(document.createElement("i"));
      probe.style.color = `var(--${ink})`;
      const { color } = getComputedStyle(probe);
      probe.remove();
      return color;
    }),
  );

test("what is read first is the loudest, and what is not there the quietest", async ({
  page,
  request,
}) => {
  const tag = await make(request, "tag.define", { name: "errand" });
  const field = await make(request, "field.define", { name: "place" });
  const row = await make(request, "node.add", {
    text: "Errand to run",
    parent: "render.fixture.root",
    tags: [tag],
    props: [{ field, value: { t: "str", v: "" } }],
  });
  await make(request, "node.add", { text: "Errand done", parent: row });
  const ontology = await make(request, "node.add", {
    text: "Errands",
    tags: ["sys.tag.ontology"],
    props: [{ field: "sys.f.onto.include", value: { t: "ref", v: tag } }],
  });

  await page.goto(`/node/${row}`);
  const slot = page.locator(`[data-field-values="${field}"] [data-empty-placeholder]`);
  await expect(slot).toBeVisible();
  const [foreground, muted, faint, mark] = await inksOf(page);
  expect(await inkOf(slot, "::before")).toBe(mark);
  // A dash to the eye, the word to a screen reader.
  await expect(page.locator(`[data-field-values="${field}"]`)).toMatchAriaSnapshot("- text: Empty");

  // In a picker the option chosen is louder than the rest, and each louder than its note.
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("errand");
  const others = page.locator('[role="option"][aria-selected="false"]:has([data-picker-note])');
  await expect(others.first()).toBeVisible();
  expect(await inkOf(others)).toBe(muted);
  expect(await inkOf(others.locator("[data-picker-note]"))).toBe(faint);
  const chosen = page.locator('[role="option"][aria-selected="true"]');
  await chosen.locator("[data-picker-note]").first().waitFor();
  expect(await inkOf(chosen.locator("[data-picker-note]"))).toBe(muted);
  expect([muted, faint, mark]).not.toContain(await inkOf(chosen));

  // So it is where the picker is opened in a row being written, which is selected itself.
  await page.goto(`/node/${row}`);
  await page.getByText("Errand done").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" #err");
  const made = page.locator('[data-picker-create][aria-selected="false"]');
  await expect(made).toBeVisible();
  expect(await inkOf(made)).toBe(muted);
  expect(await inkOf(made.locator("svg"))).toBe(faint);

  await page.goto(`/o/${ontology}`);
  const member = page.locator("[data-member-id]");
  await expect(member.first()).toBeVisible();
  expect(await inkOf(member.locator("button").first())).toBe(foreground);
  expect(await inkOf(member.locator("[data-member-provenance]"))).toBe(faint);
});
