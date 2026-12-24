// Deliberately .e2e.ts: Bun's recursive unit-test discovery must not load it.
//
// The graph's 3D renderer, on the backend the machine offers. Apart from the
// other renderers (`render.e2e.ts`) because it needs a GPU: over SwiftShader's
// WebGPU, Chromium's GPU process goes down under the scene kit (`Instance
// dropped in popErrorScope`), so these are `macos` specs (playwright.config.ts).
import type { Page } from "playwright/test";
import { FIXTURE_SIZE } from "./fixture.ts";
import {
  PAGE_READY,
  SETTLE,
  dragNode,
  expectNoGraphErrors,
  openGraph,
  revealed,
  selectRenderer,
  sigmaPagePoint,
} from "./graph-page.ts";
import { expect, test } from "./harness-test.ts";

test.beforeEach(({ page }) => openGraph(page));
test.afterEach(({ page }) => expectNoGraphErrors(page));

type Force3dInspector = {
  inspect(): {
    backend: string;
    nodes: number;
    positions: Array<readonly [number, number, number]>;
    frames: number;
    bloom: boolean;
    particles: number;
    flying: boolean;
    screenOf(id: string): { x: number; y: number } | null;
  };
};
type Force3dHost = HTMLDivElement & { __kbForce3d?: Force3dInspector };

/** The 3D scene's inspection, as plain data (test-render builds only). */
async function scene3d(page: Page) {
  return page.getByTestId("force3d-graph").evaluate((element) => {
    const scene = (element as Force3dHost).__kbForce3d;
    if (!scene) return null;
    const now = scene.inspect();
    return {
      backend: now.backend,
      nodes: now.nodes,
      positions: now.positions,
      frames: now.frames,
      bloom: now.bloom,
      particles: now.particles,
      flying: now.flying,
    };
  });
}

async function screenOf3d(page: Page, id: string) {
  return page
    .getByTestId("force3d-graph")
    .evaluate(
      (element, node) => (element as Force3dHost).__kbForce3d?.inspect().screenOf(node) ?? null,
      id,
    );
}

/**
 * Wait until the 3D layout holds every fixture node and has stopped moving:
 * two samples in a row with the same positions and no camera flight.
 */
async function settled3d(page: Page) {
  let previous = "";
  await expect
    .poll(async () => {
      const scene = await scene3d(page);
      const next = JSON.stringify(scene?.positions ?? []);
      const still =
        scene !== null &&
        scene.nodes === FIXTURE_SIZE &&
        !scene.flying &&
        scene.frames > 0 &&
        next === previous;
      previous = next;
      return still;
    }, SETTLE)
    .toBe(true);
}

test("force3d settles to a non-degenerate volume on the backend this machine offers", async ({
  page,
  gpu,
}) => {
  await selectRenderer(page, "force3d");
  await expect(page.getByTestId("force3d-graph").locator("canvas")).toBeVisible(PAGE_READY);
  await settled3d(page);
  const scene = await scene3d(page);
  // A WebGL2 fall back where WebGPU is on offer is a regression, not a pass.
  expect(scene?.backend).toBe(gpu.backend);
  const positions = scene?.positions ?? [];
  const extent = (axis: 0 | 1 | 2) => {
    const values = positions.map((p) => p[axis]);
    return Math.max(...values) - Math.min(...values);
  };
  expect(Math.max(extent(0), extent(1), extent(2))).toBeGreaterThan(1);
});

test("force3d draws through the scene kit's post chain and flies to a selected node", async ({
  page,
}) => {
  await selectRenderer(page, "force3d");
  await settled3d(page);
  const scene = await scene3d(page);
  expect(scene?.bloom).toBe(true);
  // Nothing in focus: no direction particles.
  expect(scene?.particles).toBe(0);
  const host = page.getByTestId("force3d-graph");
  const box = await host.boundingBox();
  const root = await screenOf3d(page, "render.fixture.root");
  if (!box || !root) throw new Error("no 3D host or root position");
  await page.mouse.click(box.x + root.x, box.y + root.y);
  await expect(page.getByTestId("graph-selection-card")).toContainText("Fixture root");
  // The selection brings its links' particles on and flies the camera to it.
  await expect.poll(() => scene3d(page).then((s) => s?.particles)).toBeGreaterThan(0);
  await expect.poll(() => scene3d(page).then((s) => s?.flying), SETTLE).toBe(false);
  const centred = await screenOf3d(page, "render.fixture.root");
  expect(centred).not.toBeNull();
  expect(Math.abs((centred?.x ?? 0) - box.width / 2)).toBeLessThan(box.width * 0.1);
  expect(Math.abs((centred?.y ?? 0) - box.height / 2)).toBeLessThan(box.height * 0.1);
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect.poll(() => scene3d(page).then((s) => s?.particles)).toBe(0);
});

test("force3d drags a node live: its neighbours follow and the layout settles after", async ({
  page,
}) => {
  await selectRenderer(page, "force3d");
  await settled3d(page);
  const box = await page.getByTestId("force3d-graph").boundingBox();
  if (!box) throw new Error("no 3D host");
  const read = async () => {
    const held = await screenOf3d(page, "render.fixture.root");
    const leaves = await Promise.all(
      Array.from({ length: 28 }, (_, i) => screenOf3d(page, `render.fixture.node.${i + 1}`)),
    );
    const seen = leaves.filter((point) => point !== null);
    if (!held || seen.length === 0) throw new Error("fixture nodes off screen");
    const mean = (axis: "x" | "y") =>
      seen.reduce((sum, point) => sum + point[axis], 0) / seen.length;
    return {
      held: { x: box.x + held.x, y: box.y + held.y },
      leaves: { x: box.x + mean("x"), y: box.y + mean("y") },
    };
  };
  const { held } = await read();
  await dragNode(page, held, { x: 200, y: -120 }, read);
  await settled3d(page);
});

test.describe("dark Retina graph labels", () => {
  test.use({ deviceScaleFactor: 2, colorScheme: "dark" });
  test("hover labels stay high-contrast without a white plate", async ({ page }, testInfo) => {
    await selectRenderer(page, "cluster");
    await sigmaPagePoint(page, "[data-sigma-container]", "render.fixture.root");
    // The hover label is drawn on the hover canvas, not in the DOM: wait for
    // its paint rather than for any text that happens to say "Fixture root".
    const hoverPaint = () =>
      page.locator("canvas.sigma-hovers").evaluate((canvas) => {
        const el = canvas as HTMLCanvasElement;
        const ctx = el.getContext("2d");
        if (!ctx) throw new Error("missing canvas context");
        const rgba = ctx.getImageData(0, 0, el.width, el.height).data;
        let bright = 0;
        let dark = 0;
        for (let i = 0; i < rgba.length; i += 4) {
          if ((rgba[i + 3] ?? 0) < 180) continue;
          const luminance = ((rgba[i] ?? 0) + (rgba[i + 1] ?? 0) + (rgba[i + 2] ?? 0)) / 3;
          if (luminance > 180) bright++;
          if (luminance < 80) dark++;
        }
        return { bright, dark, dpr: el.width / el.getBoundingClientRect().width };
      });
    // Each attempt points at where the root is drawn now, arriving from one
    // pixel off: sigma hovers on a move event, and a move that landed while a
    // hull or label pass was still settling hovered nothing.
    await expect
      .poll(async () => {
        const root = await sigmaPagePoint(page, "[data-sigma-container]", "render.fixture.root");
        await page.mouse.move(root.x + 1, root.y);
        await page.mouse.move(root.x, root.y);
        const paint = await hoverPaint();
        return paint.dpr === 2 && paint.bright > 100 && paint.dark > 100;
      }, SETTLE)
      .toBe(true);
    await page.screenshot({ path: testInfo.outputPath("cluster-dark-retina.png") });
    await selectRenderer(page, "tree");
    await revealed(page);
    await page.screenshot({ path: testInfo.outputPath("tree-dark-retina.png") });
    await selectRenderer(page, "force3d");
    await expect(page.getByTestId("force3d-graph").locator("canvas")).toBeVisible(PAGE_READY);
    await settled3d(page);
    await revealed(page);
    await page.screenshot({ path: testInfo.outputPath("force3d-dark-retina.png") });
  });
});
