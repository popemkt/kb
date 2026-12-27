/**
 * The one `test` every render spec imports: Playwright's, plus a fresh
 * fixture store per test (`harness`) that `baseURL` points at, so
 * `page.goto("/graph")` always lands on a store no earlier test has written
 * to, and the GPU facts a spec may depend on (`gpu`). Each worker's
 * harnesses come from its pool (`harnessPool`), which starts the next one
 * while a test runs.
 */
import {
  test as base,
  expect,
  type BrowserContext,
  type Locator,
  type Page,
} from "playwright/test";
import { focusAsSafariDoes } from "./apple-focus.ts";
import { HarnessPool, type HarnessOptions } from "./harness-server.ts";

export { expect };

type Box = NonNullable<Awaited<ReturnType<Locator["boundingBox"]>>>;

/**
 * An element's box once it has stopped moving: two samples in a row that
 * agree. Waiting on the animations alone races the click that starts them —
 * a motion React has not committed yet has no animation to wait on.
 */
export async function settledBox(locator: Locator): Promise<Box> {
  const last: { box: Box | null; key: string } = { box: null, key: "" };
  await expect
    .poll(
      async () => {
        const box = await locator.boundingBox();
        const key = JSON.stringify(box);
        const still = box !== null && key === last.key;
        last.box = box;
        last.key = key;
        return still;
      },
      // A page may still be drawing its cards on a busy machine.
      { intervals: [100, 250], timeout: 15_000 },
    )
    .toBe(true);
  if (last.box === null) throw new Error("the element has no box");
  return last.box;
}

/** Whether two boxes on the page have no part in common. */
export const apart = (a: Box, b: Box): boolean =>
  a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;

async function boxes(parts: Locator): Promise<Box[]> {
  const found = await Promise.all((await parts.all()).map((part) => part.boundingBox()));
  return found.filter((box) => box !== null);
}

/** The boxes of the `parts` that one of `over` stands on: a canvas's cards or a graph's tiles, and the stage's chrome. */
export async function standUnder(parts: Locator, over: Locator): Promise<Box[]> {
  const covers = await boxes(over);
  return (await boxes(parts)).filter((part) => covers.some((cover) => !apart(part, cover)));
}

/**
 * Press an action its box shows only once it is pointed at (`Reveal`), as a
 * mouse does: over it first, which shows it, then down.
 */
export async function pressQuiet(action: Locator): Promise<void> {
  await action.hover({ force: true });
  await action.click();
}

/**
 * What WebKit reports beside what the page throws: a request a page being
 * left had under way, and a resize told a frame later. Neither is a fault of
 * the page's.
 */
const NO_FAULT =
  /due to access control checks\.$|^ResizeObserver loop completed with undelivered notifications\.$/;

/** What `page` throws and nothing catches, from now on, as it comes. */
export function uncaughtOn(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", ({ message }) => {
    if (!NO_FAULT.test(message)) errors.push(message);
  });
  return errors;
}

/** The text the clipboard gives another page a person pastes in. Read there: no page reads it unasked in WebKit. */
export async function clipboardText(context: BrowserContext): Promise<string> {
  const elsewhere = await context.newPage();
  await elsewhere.setContent("<textarea></textarea>");
  const box = elsewhere.locator("textarea");
  await box.press("ControlOrMeta+v");
  const text = await box.inputValue();
  await elsewhere.close();
  return text;
}

export interface GpuFacts {
  /** Chromium handed out a WebGPU adapter on this machine. */
  readonly webgpu: boolean;
  /**
   * That adapter is a graphics card's, by its own word. Without one the
   * processor draws the page, as on GitHub's Linux runners.
   */
  readonly card: boolean;
  /**
   * The backend the scene kit must report here, spelled the way the UI
   * reports it (`SceneBackend` in `ui/src/scene/backend.ts`, which a
   * test-support package cannot import). With an adapter it is WebGPU, so a
   * silent fall back to WebGL2 is red, not a pass.
   */
  readonly backend: "WebGPU" | "WebGL2";
}

/**
 * Where a test's time goes, printed one line per test when
 * `KB_RENDER_TIMING=1` (docs/ci.md → Render timing): how long it waited for its
 * harness, how long that harness took to boot (it booted while an earlier
 * test ran, so the boot is not the wait), the first `page.goto`, and the rest
 * of the test.
 */
interface TestTiming {
  harnessWaitMs: number;
  harnessBootMs: number;
  gotoMs: number;
}

export const test = base.extend<
  {
    harness: { url: string };
    timing: TestTiming;
    reportTiming: void;
    gpu: GpuFacts;
    /** What the harness installs beside the fixture store; a spec sets it with `test.use`. */
    harnessOptions: HarnessOptions;
  },
  { harnessPool: HarnessPool }
>({
  harnessOptions: [{}, { option: true }],
  harnessPool: [
    // oxlint-disable-next-line no-empty-pattern -- Playwright reads a fixture's dependencies from this pattern; the pool has none
    async ({}, provide) => {
      const pool = new HarnessPool();
      try {
        await provide(pool);
      } finally {
        await pool.close();
      }
    },
    { scope: "worker" },
  ],
  // oxlint-disable-next-line no-empty-pattern -- Playwright reads a fixture's dependencies from this pattern; the timing has none
  timing: async ({}, provide) => {
    await provide({ harnessWaitMs: 0, harnessBootMs: 0, gotoMs: 0 });
  },
  harness: async ({ harnessOptions, harnessPool, timing }, provide) => {
    const asked = performance.now();
    const harness = await harnessPool.take(harnessOptions);
    timing.harnessWaitMs = Math.round(performance.now() - asked);
    timing.harnessBootMs = harness.bootMs;
    try {
      await provide({ url: harness.url });
    } finally {
      await harness.stop();
    }
  },
  baseURL: async ({ harness }, provide) => {
    await provide(harness.url);
  },
  extraHTTPHeaders: async ({ harness }, provide) => {
    // Carry the page's own origin so fixture setup calls (`request.post("/api/action")`,
    // e.g. `extension.switch`) arrive on the page's person wire rather than unapproved HTTP_WIRE.
    await provide({ origin: new URL(harness.url).origin });
  },
  // A test's tab is the page: it opens once at the harness's URL.
  page: async ({ page, browserName, harness, timing }, provide) => {
    // On a Mac, Playwright's WebKit gives a press the focus Safari gives it.
    if (browserName === "webkit" && process.platform !== "darwin") {
      await focusAsSafariDoes(page.context());
    }
    const asked = performance.now();
    await page.goto(harness.url);
    timing.gotoMs = Math.round(performance.now() - asked);
    await provide(page);
  },
  reportTiming: [
    async ({ timing }, provide, testInfo) => {
      await provide();
      if (process.env["KB_RENDER_TIMING"] !== "1") return;
      const rest = testInfo.duration - timing.harnessWaitMs - timing.gotoMs;
      console.log(
        `[timing] ${testInfo.file.split("/").pop()} › ${testInfo.title.slice(0, 70)} ` +
          `wait=${timing.harnessWaitMs} boot=${timing.harnessBootMs} goto=${timing.gotoMs} test=${rest}`,
      );
    },
    { auto: true },
  ],
  gpu: async ({ context, harness }, provide) => {
    // `navigator.gpu` exists only in a secure context; the harness origin
    // (127.0.0.1) is one, about:blank is not.
    const probe = await context.newPage();
    await probe.goto(`${harness.url}/api/graph`);
    const { webgpu, card } = await probe.evaluate(async () => {
      // Typed as always present; a browser without WebGPU has no `gpu` at all.
      const adapter = (await (navigator as { gpu?: GPU }).gpu?.requestAdapter()) ?? null;
      return { webgpu: adapter !== null, card: adapter?.info.isFallbackAdapter === false };
    });
    await probe.close();
    await provide({ webgpu, card, backend: webgpu ? "WebGPU" : "WebGL2" });
  },
});

/** Give `control` the focus as the keyboard does, its ring with it, whatever was pressed before. */
export const focusByKeys = (control: Locator): Promise<void> =>
  control.evaluate((el) => el.focus({ focusVisible: true }));

/**
 * What takes a part of the ring `control` wears when the keyboard gives it the
 * focus: a box that cuts what stands outside it, the window's edge, or the
 * neighbour drawn after it.
 */
export async function ringLostOn(control: Locator): Promise<string[]> {
  await settledBox(control);
  await focusByKeys(control);
  return control.evaluate((el) => {
    const { outlineStyle, outlineWidth, outlineOffset } = getComputedStyle(el);
    if (outlineStyle !== "solid") return ["no ring"];
    const out = Number.parseFloat(outlineWidth) + Number.parseFloat(outlineOffset);
    const box = el.getBoundingClientRect();
    const ring = {
      left: box.left - out,
      top: box.top - out,
      right: box.right + out,
      bottom: box.bottom + out,
    };
    const holds = (left: number, top: number, right: number, bottom: number) =>
      ring.left >= left - 0.5 &&
      ring.top >= top - 0.5 &&
      ring.right <= right + 0.5 &&
      ring.bottom <= bottom + 0.5;
    const lost = holds(0, 0, innerWidth, innerHeight) ? [] : ["the window"];
    for (let at = el.parentElement; at !== null; at = at.parentElement) {
      if (getComputedStyle(at).overflow === "visible") continue;
      const cut = at.getBoundingClientRect();
      const [left, top] = [cut.left + at.clientLeft, cut.top + at.clientTop];
      if (!holds(left, top, left + at.clientWidth, top + at.clientHeight)) lost.push(at.className);
    }
    const next = el.nextElementSibling?.getBoundingClientRect();
    if (next && next.left < ring.right - 0.5 && next.top < ring.bottom - 0.5)
      if (next.bottom > ring.top + 0.5 && next.right > ring.left + 0.5) lost.push("its neighbour");
    return lost;
  });
}
