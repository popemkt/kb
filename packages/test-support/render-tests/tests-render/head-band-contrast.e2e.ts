// Deliberately .e2e.ts: Bun's recursive unit-test discovery must not load it.
//
// The words over a backdrop read (DESIGN-UI.md → Page-head backdrops →
// "The words over a backdrop read"). For every contributed backdrop at its
// strongest, under each head (`shadow`, `fade`), on the outline's home and
// on the page of a node a long path down, in light and in dark, the head is
// photographed in four looks: as drawn with its ink all but transparent
// (its ground, the halo or the fade included), with black ink and with
// white ink and no shadow (where its glyphs are), and with the band hidden
// (the backdrop alone). Then:
// - each crumb's ink, mixed at its alpha over the ground at its glyphs,
//   keeps AA contrast, and so does every word after the head's space the
//   backdrop reaches: a title, a tag, a field's name, a row. Those wear the
//   one halo under either head, so they are read under `shadow` alone;
// - the band mixes no more of the page's ground into the backdrop just
//   around the rows than far from them at the same height: no backing;
// - the backdrop alone has almost no sharp edge at the crumbs' glyphs: its
//   art leaves the crumb row clear.
// And under one backdrop, what is no plain word: a chip and a piece of code
// are a ground of their own, and an icon and a link's mark have an edge.
//
// It reads a head 1280px wide; nothing reads a phone's. GAP [[01MAQNCQ391T86NPFM1PX4FC30]]
//
// The longest file in the render suite, and so in every Validate run:
// todo [[01M9K0M5BF78P546ANFTVP8C50]] is making it cheaper.
import { BACKDROP_HEAD_OPTION_IDS, BACKDROP_STRENGTH_OPTION_IDS } from "@kb/appearance";
import { fieldTypeValue, SYSTEM_IDS } from "@kb/model";
import { bundledSeed } from "@kb/bundled";
import type { APIRequestContext, Page } from "playwright/test";
import { expect, test } from "./harness-test.ts";
import { backdropOptions } from "./backdrop-options.ts";

const CORE = "sys.extension.core";
/** The page a long path leads to, whose crumbs fill the row; its first crumbs stand where a short path's do. */
const DEEP = "render.head.deep";
const FIELD = "render.head.field";
const PAGES = [
  { name: "home", path: "/" },
  { name: "deep", path: `/node/${DEEP}` },
] as const;
const SCHEMES = ["light", "dark"] as const;
const FRAME = ".kb-header-backdrop-space .kb-header-backdrop";
/** WCAG 2's AA for text of the breadcrumbs' size. */
const AA = 4.5;
/** How far a glyph's halo reaches, in pixels: the band may change the backdrop that close to its ink. */
const HALO = 12;
/** How far around the rows a backing would show, in pixels. */
const REACH = 32;
/** The most more of the page's ground the band may mix in around its rows than far from them (0–1). */
const BACKING = 0.15;
/**
 * The largest share of the pixels at the crumbs' glyphs that may sit on a
 * sharp edge of the art (0–1): a star or a grain passes, a label or an
 * outline under the letters does not.
 */
const CLEAR = 0.1;
/** The least a backdrop pixel differs from the page's ground (sRGB luma) for the veil over it to be read. */
const SIGNAL = 24;
/** The least step between two neighbouring pixels (sRGB luma) that is an edge: a stroke of art, not a gradient's grain. */
const EDGE = 48;
/** How near a glyph, in pixels, the art lies under the ink. */
const NEAR = 2;
/**
 * How long a frame may take to settle, in ms: to leave `loading`, and to show
 * a look and hold it. Far above what an idle machine needs and spent only
 * while the frame has not settled, so a loaded macOS runner (the harness for
 * the next test boots beside this one) does not fail it, and a frame that
 * never settles still does. Playwright's 5 s default is shorter than a
 * screenshot pair takes there (run 43987386291). With no GPU, the Wolf
 * medallion's first frame holds the next screenshot back for 19 s on four
 * CPUs, and for more than 20 on a slower runner (run 52015393767).
 */
const SETTLE = 60_000;

const ref = (v: string) => ({ t: "ref", v });

async function action(request: APIRequestContext, id: string, input: Record<string, unknown>) {
  const response = await request.post("/api/action", { data: { id, input } });
  const receipt = await response.json();
  expect(receipt.status, JSON.stringify(receipt)).toBe("succeeded");
}

/** The deep page under the fixture's root: a tag, a field, code, a link and rows, so every kind of word a head shows stands on it. */
async function plantDeepPage(request: APIRequestContext) {
  await action(request, "node.add", {
    id: FIELD,
    text: "Best hour",
    tags: ["sys.field"],
    props: [{ field: "sys.f.fieldType", value: fieldTypeValue("text") }],
  });
  const path = ["Raised beds along the south wall", "Compost and leaf mould", "Beans in rotation"];
  let parent = "render.fixture.root";
  for (const [level, text] of path.entries()) {
    const id = `render.head.${level}`;
    await action(request, "node.add", { id, text, parent });
    parent = id;
  }
  await action(request, "node.add", {
    id: DEEP,
    text: "Where the light falls in the evening",
    parent,
    tags: ["render.fixture.tag"],
    props: [{ field: FIELD, value: { t: "str", v: "Six in the evening" } }],
  });
  for (const [row, text] of [
    "Measure the `shade` at six",
    "Move the [bench](https://example.com)",
  ].entries())
    await action(request, "node.add", { id: `${DEEP}.${row}`, text, parent: DEEP });
}

/** Switches the scheme as another tab would, through the prefs' storage event. */
async function setScheme(page: Page, scheme: (typeof SCHEMES)[number]) {
  await page.evaluate((theme) => {
    const key = "kb-prefs";
    const next = JSON.stringify({ ...JSON.parse(localStorage.getItem(key) ?? "{}"), theme });
    localStorage.setItem(key, next);
    window.dispatchEvent(new StorageEvent("storage", { key, newValue: next }));
  }, scheme);
  await expect
    .poll(() => page.evaluate(() => document.documentElement.classList.contains("dark")))
    .toBe(scheme === "dark");
}

/** A run of text on the page. */
interface Word {
  readonly text: string;
  /** Its colour in sRGB 0–255, and its alpha 0–1: the ink as the page mixes it over the ground. */
  readonly color: readonly number[];
  readonly alpha: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** What the crumb row holds, and what follows the head's space: all that stands over the backdrop. */
const CRUMBS = "nav.breadcrumbs";
const AFTER = ".kb-page-head-space + .kb-over-backdrop";

/** Each run of text `within` shows above `foot`: its words, its ink as painted, and its box. */
function wordsShown({ within, foot }: { within: string; foot: number }): Word[] {
  const paint = document.createElement("canvas");
  paint.width = 1;
  paint.height = 1;
  const pen = paint.getContext("2d", { willReadFrequently: true });
  const rgba = (css: string): number[] => {
    if (pen === null) return [0, 0, 0, 255];
    pen.clearRect(0, 0, 1, 1);
    pen.fillStyle = css;
    pen.fillRect(0, 0, 1, 1);
    return Array.from(pen.getImageData(0, 0, 1, 1).data);
  };
  const words: Word[] = [];
  for (const root of document.querySelectorAll(within)) {
    const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) {
      const { currentNode } = texts;
      const element = currentNode.parentElement;
      const text = (currentNode.textContent ?? "").trim();
      if (text === "" || element === null || !element.checkVisibility()) continue;
      const range = document.createRange();
      range.selectNodeContents(currentNode);
      const { x, y, width, height } = range.getBoundingClientRect();
      const [r = 0, g = 0, b = 0, a = 255] = rgba(getComputedStyle(element).color);
      let alpha = a / 255;
      for (let at: Element | null = element; at !== null; at = at.parentElement)
        alpha *= Number(getComputedStyle(at).opacity);
      if (alpha === 0 || width === 0 || y + height > foot) continue;
      words.push({ text: text.slice(0, 40), color: [r, g, b], alpha, x, y, width, height });
    }
  }
  return words;
}

/** A shot's pixels: RGBA, row by row. */
interface Pixels {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
}

/** A box on the page, in CSS pixels. */
interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** The head in its four looks, over one clip at the page's top left. */
interface Band {
  /** The crumbs, and the words after the head's space where the backdrop reaches them. */
  readonly words: readonly Word[];
  /** The crumb row: the breadcrumbs' own box. */
  readonly row: Box;
  /** The page's ground in sRGB 0–255: what a scrim, a halo or a fade mixes in. */
  readonly page: readonly number[];
  /** As drawn, its ink all but transparent: the ground, the halo or the fade included. */
  readonly ground: Pixels;
  /** Its ink black, then white, with no shadow: where its glyphs are. */
  readonly black: Pixels;
  readonly white: Pixels;
  /** The band hidden: the backdrop alone. */
  readonly bare: Pixels;
}

/** Each PNG (base64) as its pixels, RGBA in base64, decoded by the page's canvas. */
async function decodedInPage(
  pngs: readonly string[],
): Promise<{ width: number; height: number; rgba: string }[]> {
  return Promise.all(
    pngs.map(async (png) => {
      const image = new Image();
      image.src = `data:image/png;base64,${png}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const pen = canvas.getContext("2d", { willReadFrequently: true });
      if (pen === null) throw new Error("no 2d context");
      pen.drawImage(image, 0, 0);
      const bytes = pen.getImageData(0, 0, image.width, image.height).data;
      let text = "";
      for (let i = 0; i < bytes.length; i += 0x80_00)
        text += String.fromCharCode(...bytes.subarray(i, i + 0x80_00));
      return { width: image.width, height: image.height, rgba: btoa(text) };
    }),
  );
}

/** An sRGB channel value 0–255 as linear light (WCAG 2). */
function linear(value: number): number {
  const c = value / 255;
  return c <= 0.040_45 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** The relative luminance of an sRGB colour, 0–1 (WCAG 2). */
function luminance(r: number, g: number, b: number): number {
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

/** The luma of pixel `p` of `shot`, sRGB 0–255. */
function luma(shot: Pixels, p: number): number {
  const i = p * 4;
  return (
    0.299 * (shot.rgba[i] ?? 0) + 0.587 * (shot.rgba[i + 1] ?? 0) + 0.114 * (shot.rgba[i + 2] ?? 0)
  );
}

/** `box`'s pixels inside `shot`, as index ranges. */
function cellsOf(
  shot: Pixels,
  box: Box,
): { left: number; top: number; right: number; bottom: number } {
  return {
    left: Math.max(0, Math.round(box.x)),
    top: Math.max(0, Math.round(box.y)),
    right: Math.min(shot.width - 1, Math.round(box.x + box.width)),
    bottom: Math.min(shot.height - 1, Math.round(box.y + box.height)),
  };
}

/** The pixels ink covers at least half of: where black and white ink differ most. */
function glyphsOf({ black, white }: Band): Uint8Array {
  const glyph = new Uint8Array(white.width * white.height);
  for (let p = 0; p < glyph.length; p += 1)
    glyph[p] = luma(white, p) - luma(black, p) >= 128 ? 1 : 0;
  return glyph;
}

/** Each pixel's distance to the nearest glyph pixel (a two-pass city-block chamfer). */
function distanceTo(glyph: Uint8Array, width: number): Float32Array {
  const far = glyph.length;
  const distance = Float32Array.from(glyph, (on) => (on === 1 ? 0 : far));
  const height = glyph.length / width;
  const relax = (p: number, q: number) => {
    distance[p] = Math.min(distance[p] ?? far, (distance[q] ?? far) + 1);
  };
  for (let p = 0; p < distance.length; p += 1) {
    if (p % width > 0) relax(p, p - 1);
    if (p >= width) relax(p, p - width);
  }
  for (let p = distance.length - 1; p >= 0; p -= 1) {
    if (p % width < width - 1) relax(p, p + 1);
    if (p < (height - 1) * width) relax(p, p + width);
  }
  return distance;
}

/** The contrast between `word`'s ink, mixed at its alpha over `ground` (sRGB 0–255), and that ground. */
function contrastOn({ color, alpha }: Word, ground: ArrayLike<number>): number {
  const [r = 0, g = 0, b = 0] = [ground[0], ground[1], ground[2]];
  const [ir = 0, ig = 0, ib = 0] = color;
  const mix = (ink: number, under: number) => alpha * ink + (1 - alpha) * under;
  const under = luminance(r, g, b);
  const ink = luminance(mix(ir, r), mix(ig, g), mix(ib, b));
  return (Math.max(ink, under) + 0.05) / (Math.min(ink, under) + 0.05);
}

/** The least contrast between `word`'s ink and the ground at its glyphs. */
function inkContrast(band: Band, glyph: Uint8Array, word: Word): number {
  const { ground } = band;
  const { left, top, right, bottom } = cellsOf(ground, word);
  let least = Number.POSITIVE_INFINITY;
  for (let y = top; y < bottom; y += 1)
    for (let x = left; x < right; x += 1) {
      const p = y * ground.width + x;
      if (glyph[p] !== 1) continue;
      least = Math.min(least, contrastOn(word, ground.rgba.subarray(p * 4, p * 4 + 3)));
    }
  return Math.round(least * 100) / 100;
}

/**
 * How much more of the page's ground (0–1) the band mixes into the backdrop
 * just around the row, beyond its glyphs' halo, than far from it at the same
 * height: ground = bare + veil · (page − bare), read where the backdrop
 * differs enough from the page to tell. A row that fills the width leaves
 * nothing far to compare with, and reads 0.
 */
function backingOf(band: Band, distance: Float32Array): number {
  const { ground, bare, row } = band;
  const [pr = 0, pg = 0, pb = 0] = band.page;
  const pageLuma = 0.299 * pr + 0.587 * pg + 0.114 * pb;
  const near = { sum: 0, count: 0 };
  const far = { sum: 0, count: 0 };
  const { top, bottom } = cellsOf(bare, row);
  const nearFrom = row.x - REACH;
  const nearTo = row.x + row.width + REACH;
  for (let y = top; y < bottom; y += 1)
    for (let x = 0; x < bare.width; x += 1) {
      const p = y * bare.width + x;
      const from = luma(bare, p) - pageLuma;
      const beside = x >= nearFrom && x < nearTo;
      if (
        Math.abs(from) < SIGNAL ||
        (beside && (distance[p] ?? 0) < HALO) ||
        (!beside && x < nearTo + REACH)
      )
        continue;
      const side = beside ? near : far;
      side.sum += Math.min(1, Math.max(0, (luma(bare, p) - luma(ground, p)) / from));
      side.count += 1;
    }
  if (near.count === 0 || far.count === 0) return 0;
  return Math.round((near.sum / near.count - far.sum / far.count) * 100) / 100;
}

/** The share of the row's pixels within `NEAR` of a glyph that sit on a sharp edge of the backdrop's art. */
function clutterOf(band: Band, distance: Float32Array): number {
  const { bare, row } = band;
  const { left, top, right, bottom } = cellsOf(bare, row);
  let edges = 0;
  let cells = 0;
  for (let y = top; y < bottom; y += 1)
    for (let x = left; x < right; x += 1) {
      const p = y * bare.width + x;
      if ((distance[p] ?? Number.POSITIVE_INFINITY) > NEAR) continue;
      const here = luma(bare, p);
      const step = Math.max(
        Math.abs(here - luma(bare, p + 1)),
        Math.abs(here - luma(bare, p + bare.width)),
      );
      cells += 1;
      if (step >= EDGE) edges += 1;
    }
  return Math.round((edges / Math.max(1, cells)) * 10_000) / 10_000;
}

/** Rules every look holds still under: a word's colour transition would photograph between two colours. */
const still = (rules: string) =>
  `:is(${CRUMBS}, ${AFTER}), :is(${CRUMBS}, ${AFTER}) * { transition: none !important; ${rules} }`;
/** Ink of one colour and no shadow: where the glyphs are. */
const inked = (color: string) =>
  still(`color: ${color} !important; text-shadow: none !important; filter: none !important;`);
const LOOK_ID = "kb-head-band-look";

/** The grey of a look's marker pixel, at the clip's top left, one per look. */
const MARKS = [16, 80, 144, 208] as const;

/** The grey at the top left pixel of a PNG (base64), decoded by the page's canvas. */
async function markIn(png: string): Promise<number> {
  const image = new Image();
  image.src = `data:image/png;base64,${png}`;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const pen = canvas.getContext("2d", { willReadFrequently: true });
  if (pen === null) return -1;
  pen.drawImage(image, 0, 0);
  return pen.getImageData(0, 0, 1, 1).data[0] ?? -1;
}

/**
 * The clip photographed under `css`, once it holds still. The look also
 * paints a marker pixel of grey `mark` at the clip's top left, outside
 * every measured row. A shot counts once it holds that grey and is the same
 * as the shot before it: a layer can still show the look before (its tiles
 * are drawn apart from the frame that carries the marker), so a shot is
 * asked again until the whole frame has moved and settled.
 */
async function shotUnder(page: Page, clip: Box, css: string, mark: number): Promise<string> {
  const marker = `body::after { content: ""; position: fixed; left: 0; top: 0; width: 2px; height: 2px; z-index: 2147483647; background: rgb(${mark} ${mark} ${mark}); }`;
  await page.evaluate(
    ({ id, rules }) => {
      const style = document.createElement("style");
      style.id = id;
      style.textContent = rules;
      document.head.append(style);
    },
    { id: LOOK_ID, rules: `${css}\n${marker}` },
  );
  let png = "";
  await expect
    .poll(
      async () => {
        const last = png;
        png = (await page.screenshot({ clip })).toString("base64");
        return png === last && Math.abs((await page.evaluate(markIn, png)) - mark) <= 2;
      },
      {
        message: `the look marked ${mark} never held still`,
        intervals: [50, 100, 250],
        timeout: SETTLE,
      },
    )
    .toBe(true);
  await page.evaluate((id) => document.getElementById(id)?.remove(), LOOK_ID);
  return png;
}

/** The page's ground, `--background`, in sRGB 0–255. */
function pageGround(): number[] {
  const pen = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (pen === null) return [0, 0, 0];
  pen.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--background");
  pen.fillRect(0, 0, 1, 1);
  return Array.from(pen.getImageData(0, 0, 1, 1).data.slice(0, 3));
}

/** The head on this page as drawn now, in its four looks: the crumb row, and with `after` the words after its space too. */
async function bandOf(page: Page, after: boolean): Promise<Band> {
  const row = await page.locator(CRUMBS).evaluate((nav) => {
    const { x, y, width, height } = nav.getBoundingClientRect();
    return { x, y, width, height };
  });
  const foot = await page.locator(FRAME).evaluate((frame) => {
    return Math.min(window.innerHeight, frame.getBoundingClientRect().bottom);
  });
  const crumbs = await page.evaluate(wordsShown, { within: CRUMBS, foot: 900 });
  expect(crumbs.length, "no breadcrumbs").toBeGreaterThan(0);
  const below = after ? await page.evaluate(wordsShown, { within: AFTER, foot }) : [];
  const words = [...crumbs, ...below];
  const clipTo = (shown: readonly Word[]) => ({
    x: 0,
    y: 0,
    width: 1280,
    height: Math.max(row.y + row.height, ...shown.map(({ y, height }) => y + height)) + 8,
  });
  const clip = clipTo(words);
  const pngs = [
    // The ink is all but transparent, and the halo, which takes nothing from the ink, stays.
    await shotUnder(page, clip, still("color: rgb(128 128 128 / 0.005) !important;"), MARKS[0]),
    await shotUnder(page, clip, inked("#000"), MARKS[1]),
    await shotUnder(page, clip, inked("#fff"), MARKS[2]),
    // The backdrop alone is read at the row only.
    await shotUnder(
      page,
      clipTo(crumbs),
      "[data-head-band] { visibility: hidden !important; }",
      MARKS[3],
    ),
  ];
  const [ground, black, white, bare] = (await page.evaluate(decodedInPage, pngs)).map(
    ({ width, height, rgba }) => ({
      width,
      height,
      rgba: new Uint8Array(Buffer.from(rgba, "base64")),
    }),
  );
  if (ground === undefined || black === undefined || white === undefined || bare === undefined)
    throw new Error("a shot did not decode");
  return { words, row, page: await page.evaluate(pageGround), ground, black, white, bare };
}

/** What the head on this page breaks as drawn now, one line each. */
async function unreadable(page: Page, label: string, after: boolean): Promise<string[]> {
  const band = await bandOf(page, after);
  const glyph = glyphsOf(band);
  const distance = distanceTo(glyph, band.ground.width);
  const failures = band.words
    // An ink too faint for the plain page is no backdrop's doing.
    .filter((word) => contrastOn(word, band.page) >= AA)
    .map((word) => ({ text: word.text, ratio: inkContrast(band, glyph, word) }))
    .filter(({ ratio }) => ratio < AA)
    .map(({ text, ratio }) => `${label}: "${text}" at ${ratio}:1`);
  const backing = backingOf(band, distance);
  if (backing > BACKING)
    failures.push(
      `${label}: a backing behind the breadcrumbs (${backing} more than far from them)`,
    );
  const clutter = clutterOf(band, distance);
  if (clutter > CLEAR)
    failures.push(
      `${label}: the backdrop's art crosses the breadcrumbs (${clutter} of their glyphs on an edge)`,
    );
  return failures;
}

const heads =
  bundledSeed("2026-01-01T00:00:00.000Z").find((node) => node.id === SYSTEM_IDS.backdropHeadField)
    ?.children ?? [];
expect(heads).toHaveLength(2);
// GAP [[01MAT8R4293275MJ59BDN8YV38]] With no GPU, a WebGPU backdrop is missing
// from the screenshots, and its words are read over the page's plain ground.
for (const head of heads) {
  for (const option of backdropOptions) {
    test(`head band ${head} ${option}: the words keep AA contrast over the backdrop`, async ({
      browser,
      request,
      harness,
    }) => {
      test.setTimeout(300_000);
      await plantDeepPage(request);
      await action(request, "node.update", {
        id: CORE,
        setProps: [
          { field: SYSTEM_IDS.backdropHeadField, value: ref(head) },
          { field: SYSTEM_IDS.backdropField, value: ref(option) },
          {
            field: SYSTEM_IDS.backdropStrengthField,
            value: ref(BACKDROP_STRENGTH_OPTION_IDS.vivid),
          },
        ],
      });
      // One still frame a load (Reduced motion), so the band is photographed as it stays.
      const context = await browser.newContext({
        viewport: { width: 1280, height: 900 },
        reducedMotion: "reduce",
      });
      const page = await context.newPage();
      const failures: string[] = [];
      try {
        for (const { name, path } of PAGES) {
          await page.goto(`${harness.url}${path}?backdrop-seed=1`);
          await expect(page.locator(FRAME), `${option} ${name}: no backdrop`).toBeAttached();
          for (const scheme of SCHEMES) {
            await setScheme(page, scheme);
            await expect(page.locator(`${FRAME} [data-scene-state="loading"]`)).toHaveCount(0, {
              timeout: SETTLE,
            });
            await page.waitForFunction(() =>
              document.getAnimations().every((animation) => animation.playState !== "running"),
            );
            failures.push(
              ...(await unreadable(
                page,
                `${option} ${name} ${scheme}`,
                head === BACKDROP_HEAD_OPTION_IDS.shadow,
              )),
            );
          }
        }
      } finally {
        await context.close();
      }
      expect(failures, "words under AA contrast").toEqual([]);
    });
  }
}

test("a chip and code stand on the page's ground and wear no halo; an icon and a link wear one", async ({
  page,
  request,
}) => {
  await plantDeepPage(request);
  const [backdrop] = backdropOptions;
  if (backdrop === undefined) throw new Error("no backdrop is contributed");
  await action(request, "node.update", {
    id: CORE,
    setProps: [{ field: SYSTEM_IDS.backdropField, value: ref(backdrop) }],
  });
  await page.goto(`/node/${DEEP}`);
  await expect(page.locator(FRAME)).toBeAttached();
  /** What an element wears; its ground is the most opaque from it out to the `box` around it. */
  const worn = (selector: string, box = selector) =>
    page
      .locator(selector)
      .first()
      .evaluate((el, out) => {
        const { textShadow, stroke, paintOrder, backgroundImage } = getComputedStyle(el);
        const pen = document.createElement("canvas").getContext("2d");
        if (pen === null) throw new Error("no 2d context");
        const alpha = (color: string) => {
          pen.clearRect(0, 0, 1, 1);
          pen.fillStyle = color;
          pen.fillRect(0, 0, 1, 1);
          return pen.getImageData(0, 0, 1, 1).data[3];
        };
        const around = getComputedStyle(document.body).backgroundColor;
        let ground = 0;
        for (let at: Element | null = el; at !== null; at = at.parentElement) {
          ground = Math.max(ground, alpha(getComputedStyle(at).backgroundColor) ?? 0);
          if (at.matches(out)) break;
        }
        return {
          shadow: textShadow !== "none",
          ground,
          spot: backgroundImage.includes(around),
          edge: paintOrder.startsWith("stroke") && stroke === around,
        };
      }, box);
  for (const own of ["main [data-tag-chip]", "main .kb-md-code"])
    expect(await worn(own), own).toMatchObject({ shadow: false, ground: 255 });
  // A control in one, whose text shadow is no inheritance, has none either.
  expect(await worn("main [data-tag-chip] button")).toMatchObject({ shadow: false });
  expect(await worn("main [data-tag-chip] svg")).toMatchObject({ edge: false });
  expect(await worn(`${CRUMBS} svg`)).toMatchObject({ edge: true });
  expect(await worn("main .kb-md-link")).toMatchObject({ shadow: true, spot: true });
  expect(await worn("main .kb-text-row")).toMatchObject({ shadow: true });

  /** The page's own rows as the view `kind`. */
  const showAs = async (kind: string) => {
    const view = `render.head.${kind}`;
    await action(request, "node.add", {
      id: view,
      text: "",
      parent: null,
      props: [{ field: "sys.f.view", value: ref(kind) }],
    });
    await action(request, "node.update", {
      id: DEEP,
      unsetProps: [{ field: "sys.f.views" }],
      setProps: [{ field: "sys.f.views", value: ref(view) }],
    });
    await page.reload();
    await expect(page.locator(FRAME)).toBeAttached();
  };

  // As a table they stand on the table's ground, and wear none.
  await showAs("sys.view.outline.table");
  await expect(page.locator("main [data-table-view] .kb-md-link")).toBeVisible();
  expect(await worn("main [data-table-view] .kb-text-row")).toMatchObject({ shadow: false });
  expect(await worn("main [data-table-view] .kb-md-link")).toMatchObject({
    shadow: false,
    spot: false,
  });

  // As a calendar, so do its days, the rows of no day, and the layout chosen. The layouts beside it wear one.
  await showAs("sys.view.collections.calendar");
  const calendar = "main [data-calendar-view]";
  await expect(page.locator(`${calendar} [data-calendar-chip] .kb-md-link`)).toBeVisible();
  for (const own of ["[data-calendar-day]", "[data-calendar-chip] .kb-text-row"])
    expect(await worn(`${calendar} ${own}`, calendar), own).toMatchObject({
      shadow: false,
      ground: 255,
    });
  expect(await worn(`${calendar} [aria-label="Span"] [aria-pressed="true"]`)).toMatchObject({
    shadow: false,
    ground: 255,
  });
  expect(await worn(`${calendar} [aria-label="Span"] [aria-pressed="false"]`)).toMatchObject({
    shadow: true,
  });
});
