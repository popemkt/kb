// Deliberately .e2e.ts: Bun's recursive unit-test discovery must not load it.
//
// A page at rest (DESIGN-UI.md → Page-head backdrops → A page at rest): 30
// seconds after anything last happened on the page, its moving backdrop
// holds its picture and asks for no frame, and goes on from it at the next
// move of the pointer or change of the page, the same canvas. A picture a
// sheet moves rests the same way, and so does the shown theme's ground. The
// page's clock is Playwright's, so no test waits 30 seconds.
//
// A backdrop drawn on a GPU context moves where a graphics card draws it and
// stands still where the processor does (Drawn by the processor, there); which
// of the two this machine has is its own word (`gpu.card`).
import { SYSTEM_IDS } from "@kb/model";
import { backdropOptionId, designSystemOptionId } from "@kb/appearance";
import type { APIRequestContext, Page } from "playwright/test";
import { expect, test } from "./harness-test.ts";

const CORE = "sys.extension.core";
const ROOT = "render.fixture.root";
const FRAME = ".kb-header-backdrop-space .kb-header-backdrop";
const REST_MS = 30_000;

const ref = (v: string) => ({ t: "ref", v });

async function action(request: APIRequestContext, id: string, input: Record<string, unknown>) {
  const response = await request.post("/api/action", { data: { id, input } });
  const receipt = await response.json();
  expect(receipt.status, JSON.stringify(receipt)).toBe("succeeded");
}

/** Core shows `backdrop`, on the design system `system`. */
async function choose(request: APIRequestContext, backdrop: string, system: string) {
  await action(request, "node.update", {
    id: CORE,
    setProps: [
      { field: SYSTEM_IDS.backdropField, value: ref(backdropOptionId(backdrop)) },
      { field: SYSTEM_IDS.designSystemField, value: ref(designSystemOptionId(system)) },
    ],
  });
}

/** Counts the frames the page's scripts ask for. */
function countFrames() {
  const asked = { frames: 0 };
  Object.assign(window, { kbAsked: asked });
  const ask = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (run) => {
    asked.frames += 1;
    return ask(run);
  };
}

/** The frames asked for while the page's clock runs a second. */
async function framesASecond(page: Page): Promise<number> {
  const count = () =>
    page.evaluate(() => (window as unknown as { kbAsked: { frames: number } }).kbAsked.frames);
  const before = await count();
  await page.clock.runFor(1000);
  return (await count()) - before;
}

/**
 * The loops the sheets run behind the page, in its head and in the theme's
 * ground: what each is, whether it plays, and where it is (ms), once a change
 * of that has been taken. A page still arriving may let one go meanwhile, so
 * they are looked up again then.
 */
const loops = (page: Page) =>
  page.evaluate(async (frame) => {
    const behind = () =>
      document.getAnimations().filter(({ effect }) => {
        const target = effect instanceof KeyframeEffect ? effect.target : null;
        const art = target?.closest(`${frame}, [data-theme-art]`) ?? null;
        return effect?.getTiming().iterations === Infinity && art !== null;
      });
    await Promise.allSettled(behind().map(({ ready }) => ready));
    return behind().map((loop) => ({
      name: loop instanceof CSSAnimation ? loop.animationName : "",
      state: loop.playState,
      at: Number(loop.currentTime),
    }));
  }, FRAME);

test("a backdrop rests 30 s after the page was last touched, and goes on at a move", async ({
  page,
  request,
}) => {
  await choose(request, "backdrops.sky", "yorha.theme");
  await page.clock.install();
  await page.addInitScript(countFrames);
  await page.goto("/");
  const canvas = page.locator(`${FRAME} canvas`);
  await expect(canvas).toHaveAttribute("data-scene-state", "playing");
  await canvas.evaluate((element) => Object.assign(window, { kbCanvas: element }));
  expect(await framesASecond(page)).toBeGreaterThan(20);

  await page.clock.fastForward(REST_MS);
  await expect(canvas).toHaveAttribute("data-scene-state", "paused");
  expect(await framesASecond(page)).toBe(0);

  await page.mouse.move(600, 500);
  await expect(canvas).toHaveAttribute("data-scene-state", "playing");
  expect(await framesASecond(page)).toBeGreaterThan(20);

  // What happens on the page is seen, whoever does it: a change made elsewhere.
  await page.clock.fastForward(REST_MS);
  await expect(canvas).toHaveAttribute("data-scene-state", "paused");
  await action(request, "node.add", { text: "Added elsewhere", parent: ROOT });
  await expect(canvas).toHaveAttribute("data-scene-state", "playing");
  expect(
    await canvas.evaluate(
      (element) => (window as unknown as { kbCanvas: Element }).kbCanvas === element,
    ),
  ).toBe(true);
});

/** A backdrop of each way one comes to a GPU context: the runtime's, the GPU host's and a mount of its own. */
const ON_A_GPU = [
  ["backdrops.unicorn", "yorha.theme"],
  ["backdrops.lens", "yorha.theme"],
  ["yorha.arena", "yorha.theme"],
] as const;

for (const [backdrop, system] of ON_A_GPU) {
  test(`${backdrop} moves where a graphics card draws it, and stands still where the processor does`, async ({
    page,
    request,
    gpu,
  }) => {
    await choose(request, backdrop, system);
    await page.clock.install();
    await page.addInitScript(countFrames);
    await page.goto("/");
    // A shader compiled on the processor takes longer than expect's 5 s.
    await expect(
      page.locator(`[data-backdrop="${backdrop}"] [data-scene-state="ready"]`),
    ).toBeAttached({ timeout: 30_000 });
    // The page's own arrival asks for a few frames; what a backdrop asks for goes on.
    await framesASecond(page);
    /** Whether it moves: a loop asks for every frame, and a still for none. */
    const moves = async () => {
      const asked = await framesASecond(page);
      expect(asked === 0 || asked > 20, `${asked} frames asked for in a second`).toBe(true);
      return asked > 0;
    };
    expect(await moves()).toBe(gpu.card);
    await page.mouse.move(600, 500);
    expect(await moves()).toBe(gpu.card);
  });
}

/** The backdrops a sheet moves, each on the theme it belongs to. */
const SHEETS = [
  ["yorha.bunker", "yorha.theme"],
  ["transistor.cloudbank", "transistor.theme"],
  ["transistor.ovc", "transistor.theme"],
  ["zzz.broadcast", "zzz.theme"],
  ["zzz.hollow", "zzz.theme"],
] as const;

for (const [backdrop, system] of SHEETS) {
  test(`the loops of ${backdrop} and its theme rest with the page, where they are`, async ({
    page,
    request,
  }) => {
    await choose(request, backdrop, system);
    await page.clock.install();
    await page.goto("/");
    // The loading dots loop too. Start the rest clock with both pieces of art in place.
    for (const art of [
      `[data-backdrop="${backdrop}"]`,
      `[data-theme-art="${system}"][data-plane="ground"]`,
    ]) {
      await expect(page.locator(`${art} > :not([data-deferred-pending])`)).toBeAttached();
    }
    const playing = async () =>
      (await loops(page)).filter(({ state }) => state === "running").map(({ name }) => name);
    await expect.poll(async () => (await playing()).length).toBeGreaterThan(0);

    const names = (await loops(page)).map(({ name }) => name);
    await page.clock.fastForward(REST_MS);
    await expect.poll(playing).toEqual([]);
    const held = await loops(page);
    expect(held.map(({ name }) => name)).toEqual(names);
    // Real time passes, which is what a sheet's loop runs by.
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(done)));
    expect(await loops(page)).toEqual(held);

    await page.mouse.move(600, 500);
    await expect.poll(async () => (await playing()).length).toBeGreaterThan(0);
    const after = await loops(page);
    expect(after.map(({ name }) => name)).toEqual(names);
    for (const [at, loop] of after.entries()) {
      // On from where it was, never from its start.
      expect(loop.at, loop.name).toBeGreaterThanOrEqual(held[at]?.at ?? Infinity);
    }
  });
}
