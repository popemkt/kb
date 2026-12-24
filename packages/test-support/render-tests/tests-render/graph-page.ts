/**
 * The graph page as the render specs drive it (`render.e2e.ts` for the
 * renderers any machine draws, `render-force3d.e2e.ts` for the one that needs
 * a GPU): opened with its page errors kept, a renderer picked, a sigma drawing
 * settled, a node dragged.
 *
 * Nothing here sleeps. A renderer's internals (`__kbSigma`, `__kbForce3d`)
 * appear only once its chunk has loaded and its first graph is in, so every
 * read of them is a poll, and "the layout has settled" is a poll too: two
 * samples in a row with the same positions.
 */
import type { Page } from "playwright/test";
import { FIXTURE_SIZE } from "./fixture.ts";
import { expect } from "./harness-test.ts";

const runtimeErrors = new WeakMap<Page, string[]>();

/** The graph and renderer chunks load lazily; on a busy machine that takes longer than expect's 5 s. */
export const PAGE_READY = { timeout: 20_000 };
/** A force layout cools over seconds, and under software GL it is slower still. */
export const SETTLE = { timeout: 30_000, intervals: [250, 500] };

/** Opens the graph page, keeping what it throws for {@link expectNoGraphErrors}. */
export async function openGraph(page: Page) {
  const errors: string[] = [];
  runtimeErrors.set(page, errors);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/graph");
  await expect(page.locator("[data-renderer-switch]")).toBeVisible(PAGE_READY);
}

export function expectNoGraphErrors(page: Page) {
  expect(runtimeErrors.get(page) ?? [], "graph runtime errors").toEqual([]);
}

type SigmaInspector = {
  getGraph(): { nodes(): string[]; neighbors(id: string): string[] };
  getNodeDisplayData(id: string): { x: number; y: number; label?: string } | undefined;
  framedGraphToViewport(position: { x: number; y: number }): { x: number; y: number };
  getCamera(): { getState(): { x: number; y: number; ratio: number }; isAnimated(): boolean };
};
export type SigmaHost = HTMLDivElement & { __kbSigma?: SigmaInspector };

export async function selectRenderer(page: Page, renderer: string) {
  await page.locator(`[data-renderer-button="${renderer}"]`).click();
  await expect(page.locator("[data-renderer-switch]")).toHaveAttribute(
    "data-active-renderer",
    renderer,
  );
}

/** Wait until the sigma renderer under `host` holds every fixture node. */
export async function sigmaReady(page: Page, host: string) {
  await expect
    .poll(
      () =>
        page
          .locator(host)
          .evaluate((element) => (element as SigmaHost).__kbSigma?.getGraph().nodes().length ?? 0),
      PAGE_READY,
    )
    .toBe(FIXTURE_SIZE);
}

/**
 * Wait until the sigma renderer at `host` holds every fixture node and its
 * drawing has stopped moving: two samples in a row with every node at the
 * same place on screen, and no camera move under way (a stalled frame can
 * leave a moving camera where it was for one sample).
 */
export async function sigmaSettled(page: Page, host: string) {
  await sigmaReady(page, host);
  let previous = "";
  await expect
    .poll(async () => {
      const next = await page.locator(host).evaluate((element) => {
        const sigma = (element as SigmaHost).__kbSigma;
        if (!sigma || sigma.getCamera().isAnimated()) return "";
        return JSON.stringify(
          sigma
            .getGraph()
            .nodes()
            .map((node) => {
              const display = sigma.getNodeDisplayData(node);
              return display ? sigma.framedGraphToViewport(display) : null;
            }),
        );
      });
      const still = next !== "" && next === previous;
      previous = next;
      return still;
    }, SETTLE)
    .toBe(true);
}

/**
 * A node's page position under the sigma renderer at `host`, once its
 * drawing has settled: a position read mid-layout is somewhere the node no
 * longer is by the time the pointer gets there.
 */
export async function sigmaPagePoint(page: Page, host: string, id: string) {
  await sigmaSettled(page, host);
  return page.locator(host).evaluate((element, node) => {
    const sigma = (element as SigmaHost).__kbSigma;
    const display = sigma?.getNodeDisplayData(node);
    if (!sigma || !display) throw new Error(`${node} is not drawn`);
    const point = sigma.framedGraphToViewport(display);
    const box = element.getBoundingClientRect();
    return { x: box.left + point.x, y: box.top + point.y, camera: sigma.getCamera().getState() };
  }, id);
}
/** Every workspace reveal animation has finished. */
export async function revealed(page: Page) {
  await page.locator(".kb-workspace-reveal").evaluateAll(async (elements) => {
    await Promise.all(
      elements
        .flatMap((el) => el.getAnimations())
        .map((animation) => animation.finished.catch(() => {})),
    );
  });
}

/**
 * A node drag through each force renderer's worker layout (the unit
 * contract, `drag-layout.contract.test.ts`, proves the page-side layouts):
 * the held node follows the pointer, its neighbours come after it, the
 * press is not a click, and after the drop the layout settles again.
 */
export async function dragNode(
  page: Page,
  from: { x: number; y: number },
  by: { x: number; y: number },
  read: () => Promise<{ held: { x: number; y: number }; leaves: { x: number; y: number } }>,
) {
  const before = await read();
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let step = 1; step <= 10; step += 1)
    await page.mouse.move(from.x + (by.x * step) / 10, from.y + (by.y * step) / 10);
  const target = { x: before.held.x + by.x, y: before.held.y + by.y };
  // The held node stands under the pointer while its leaves come after it.
  await expect
    .poll(async () => {
      const now = await read();
      const held = Math.hypot(now.held.x - target.x, now.held.y - target.y);
      const followed =
        Math.hypot(before.leaves.x - target.x, before.leaves.y - target.y) -
        Math.hypot(now.leaves.x - target.x, now.leaves.y - target.y);
      return held < 3 && followed > Math.hypot(by.x, by.y) * 0.2;
    }, SETTLE)
    .toBe(true);
  await page.mouse.up();
  await expect(page.getByTestId("graph-selection-card")).toHaveCount(0);
}
