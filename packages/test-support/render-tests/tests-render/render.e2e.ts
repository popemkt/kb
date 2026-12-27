// Deliberately .e2e.ts: Bun's recursive unit-test discovery must not load it.
//
// The graph's renderers that draw in 2D canvas and WebGL, which a machine
// without a GPU draws too. `render-force3d.e2e.ts` holds the one that needs a
// GPU; what both share, and why nothing sleeps, is in `graph-page.ts`.
import type { Page } from "playwright/test";
import { viewOptionId } from "@kb/model";
import { FIXTURE_SIZE } from "./fixture.ts";
import {
  PAGE_READY,
  SETTLE,
  dragNode,
  expectNoGraphErrors,
  openGraph,
  selectRenderer,
  sigmaPagePoint,
  sigmaReady,
  sigmaSettled,
  type SigmaHost,
} from "./graph-page.ts";
import { expect, settledBox, test } from "./harness-test.ts";

test.beforeEach(({ page }) => openGraph(page));
test.afterEach(({ page }) => expectNoGraphErrors(page));

/**
 * Where to press node `id` under the sigma at `host`: its settled page point,
 * once the pointer stands there and sigma's own picking has a node under it
 * (`enterNode` turns the cursor to a pointer). A graph placed again after it
 * settled has moved the node from under the pointer, and the point is read
 * again; the pointer comes in from the host's corner each time, so every
 * attempt is a fresh move.
 */
async function pointOnNode(page: Page, host: string, id: string) {
  const found: { at: Awaited<ReturnType<typeof sigmaPagePoint>> | null } = { at: null };
  await expect
    .poll(async () => {
      const at = await sigmaPagePoint(page, host, id);
      const corner = await page.locator(host).boundingBox();
      if (corner) await page.mouse.move(corner.x + 1, corner.y + 1);
      await page.mouse.move(at.x, at.y);
      const over = await page.locator(host).evaluate(
        (element) =>
          new Promise<boolean>((resolve) => {
            const until = performance.now() + 1000;
            const look = () => {
              if (element.style.cursor === "pointer") resolve(true);
              else if (performance.now() > until) resolve(false);
              else requestAnimationFrame(look);
            };
            look();
          }),
      );
      if (over) found.at = at;
      return over;
    }, SETTLE)
    .toBe(true);
  if (found.at === null) throw new Error(`the pointer never stood on ${id}`);
  return found.at;
}

/** How far the members of the sigma at `host` spread on screen, as they stand now. */
async function memberExtent(page: Page, host: string) {
  return page.locator(host).evaluate((element) => {
    const sigma = (element as SigmaHost).__kbSigma;
    if (!sigma) return { width: 0, height: 0 };
    const points = sigma
      .getGraph()
      .nodes()
      .map((id) => sigma.getNodeDisplayData(id))
      .filter((point): point is { x: number; y: number } => !!point)
      .map((point) => sigma.framedGraphToViewport(point));
    return {
      width:
        Math.max(...points.map((point) => point.x)) - Math.min(...points.map((point) => point.x)),
      height:
        Math.max(...points.map((point) => point.y)) - Math.min(...points.map((point) => point.y)),
    };
  });
}

async function sigmaViewportCoverage(page: Page, host: string) {
  return page.locator(host).evaluate((element) => {
    const sigma = (element as SigmaHost).__kbSigma;
    if (!sigma) return { total: 0, inBounds: 0 };
    const rect = element.getBoundingClientRect();
    let inBounds = 0;
    const ids = sigma.getGraph().nodes();
    for (const id of ids) {
      const display = sigma.getNodeDisplayData(id);
      if (!display) continue;
      const point = sigma.framedGraphToViewport(display);
      if (point.x >= 0 && point.x <= rect.width && point.y >= 0 && point.y <= rect.height) {
        inBounds += 1;
      }
    }
    return { total: ids.length, inBounds };
  });
}

async function alphaBoundingBox(page: Page, selector: string) {
  return page.locator(selector).evaluate((canvas) => {
    const element = canvas as HTMLCanvasElement;
    const context = element.getContext("2d", { willReadFrequently: true });
    if (!context) return { pixels: 0, width: 0, height: 0 };
    const data = context.getImageData(0, 0, element.width, element.height).data;
    let minX = element.width;
    let minY = element.height;
    let maxX = -1;
    let maxY = -1;
    let pixels = 0;
    for (let y = 0; y < element.height; y += 1) {
      for (let x = 0; x < element.width; x += 1) {
        if (data[(y * element.width + x) * 4 + 3] === 0) continue;
        pixels += 1;
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
      }
    }
    return maxX < 0
      ? { pixels: 0, width: 0, height: 0 }
      : { pixels, width: maxX - minX + 1, height: maxY - minY + 1 };
  });
}

test("force2d paints labels and frames settled nodes", async ({ page }) => {
  await selectRenderer(page, "force2d");
  await expect(page.locator("canvas.sigma-labels")).toBeVisible(PAGE_READY);
  await expect
    .poll(() => sigmaViewportCoverage(page, "[data-sigma-container]"), PAGE_READY)
    .toEqual({ total: FIXTURE_SIZE, inBounds: FIXTURE_SIZE });
  await expect
    .poll(() => alphaBoundingBox(page, "canvas.sigma-labels").then((box) => box.pixels))
    .toBeGreaterThan(0);
});

test("force2d draws its links in the perspective's link style, switched in place", async ({
  page,
}) => {
  await selectRenderer(page, "force2d");
  await sigmaReady(page, "[data-sigma-container]");
  const shapes = () =>
    page.locator("[data-sigma-container]").evaluate((element) => {
      const sigma = (element as SigmaHost).__kbSigma as unknown as {
        getGraph(): { edges(): string[] };
        getEdgeDisplayData(id: string): { type?: string } | undefined;
      };
      return [
        ...new Set(
          sigma
            .getGraph()
            .edges()
            .map((e) => sigma.getEdgeDisplayData(e)?.type),
        ),
      ];
    });
  await expect.poll(shapes, PAGE_READY).toEqual(["straight"]);
  const panel = page.getByTestId("graph-settings-panel");
  await page.getByTestId("graph-settings-toggle").click();
  await panel.getByRole("button", { name: "Curved", exact: true }).click();
  await expect.poll(shapes, PAGE_READY).toEqual(["curved"]);
  await panel.getByRole("button", { name: "Flow", exact: true }).click();
  await expect(panel).toContainText("Drawn still here");
  await expect.poll(shapes, PAGE_READY).toEqual(["curved"]);
  await panel.getByRole("button", { name: "Straight", exact: true }).click();
  await expect.poll(shapes, PAGE_READY).toEqual(["straight"]);
});

test("force2d labels each link with its relation once the perspective turns link labels on @webkit", async ({
  page,
}) => {
  await selectRenderer(page, "force2d");
  await sigmaReady(page, "[data-sigma-container]");
  const labels = () =>
    page.locator("[data-sigma-container]").evaluate((element) => {
      const sigma = (element as SigmaHost).__kbSigma as unknown as {
        getGraph(): { edges(): string[]; getEdgeAttribute(id: string, name: string): unknown };
        getSetting(name: string): unknown;
      };
      const graph = sigma.getGraph();
      return {
        drawn: sigma.getSetting("renderEdgeLabels"),
        labels: [
          ...new Set(
            graph.edges().map((e) => {
              const label = graph.getEdgeAttribute(e, "label");
              return typeof label === "string" ? label : "";
            }),
          ),
        ].toSorted(),
      };
    });
  await expect.poll(labels, PAGE_READY).toEqual({ drawn: false, labels: [""] });
  const panel = page.getByTestId("graph-settings-panel");
  await page.getByTestId("graph-settings-toggle").click();
  // The box shows the perspective's setting, which a click writes through the
  // local write path: it turns once that write lands, a task after the click,
  // so the spec clicks and then waits for it (`check()` would demand the turn
  // within the click itself).
  const toggle = panel.getByLabel("Label links");
  await toggle.click();
  await expect(toggle).toBeChecked();
  // The fixture's links are mentions and containment, each read by its verb.
  await expect.poll(labels, PAGE_READY).toEqual({ drawn: true, labels: ["contains", "mentions"] });
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await expect.poll(labels, PAGE_READY).toEqual({ drawn: false, labels: [""] });
});

test("force2d traces from the selection to a shift-clicked node and lights the paths in place", async ({
  page,
}) => {
  await selectRenderer(page, "force2d");
  const host = "[data-sigma-container]";
  const first = await sigmaPagePoint(page, host, "render.fixture.node.1");
  const second = await sigmaPagePoint(page, host, "render.fixture.node.2");
  // Both clicks inside sigma's double-click window: a second click on another
  // node is that click (here a trace), never a double-click that opens it.
  await page.mouse.click(first.x, first.y);
  await page.keyboard.down("Shift");
  await page.mouse.click(second.x, second.y);
  await page.keyboard.up("Shift");
  // Two leaves meet at the root, one hop each way: a mention, read back.
  const card = page.getByTestId("graph-trace-card");
  await expect(card).toContainText("Path 1 · 2 hops", PAGE_READY);
  await expect(card).toContainText("mentions");
  // Off the paths every node recedes: its label is not drawn.
  await expect
    .poll(() =>
      page.locator(host).evaluate((element) => {
        const sigma = (element as SigmaHost).__kbSigma;
        return sigma?.getNodeDisplayData("render.fixture.node.3")?.label ?? null;
      }),
    )
    .toBe("");
  await page.keyboard.press("Escape");
  await expect(card).toBeHidden();
});

test("cluster paints labels and a hull spanning its members", async ({ page }) => {
  await selectRenderer(page, "cluster");
  const host = "[data-testid='cluster-graph'] > div";
  await expect(page.locator(`${host} canvas.sigma-labels`)).toBeVisible(PAGE_READY);
  await expect
    .poll(() => sigmaViewportCoverage(page, host), PAGE_READY)
    .toEqual({
      total: FIXTURE_SIZE,
      inBounds: FIXTURE_SIZE,
    });
  await expect
    .poll(() => alphaBoundingBox(page, `${host} canvas.sigma-labels`).then((box) => box.pixels))
    .toBeGreaterThan(0);

  // The hulls are drawn after sigma draws the frame its members stand in, so
  // each sample sets the hull drawn against the members as they stand then,
  // never against a spread read before the graph was last placed.
  await sigmaSettled(page, host);
  await expect
    .poll(async () => {
      const members = await memberExtent(page, host);
      const hull = await alphaBoundingBox(page, "[data-testid='cluster-graph'] > canvas");
      return hull.width >= members.width * 0.6 && hull.height >= members.height * 0.6;
    }, SETTLE)
    .toBe(true);
});

test("tree fits every full label on first load and after resize", async ({ page }) => {
  await selectRenderer(page, "tree");
  const host = page.getByTestId("tree-graph");
  await expect(host.locator("[data-node-id]")).toHaveCount(FIXTURE_SIZE, PAGE_READY);
  const allLabelsFit = () =>
    host.evaluate((element) => {
      const frame = element.getBoundingClientRect();
      return [...element.querySelectorAll("[data-node-id] > text")].every((text) => {
        const box = text.getBoundingClientRect();
        return (
          box.left >= frame.left &&
          box.right <= frame.right &&
          box.top >= frame.top &&
          box.bottom <= frame.bottom
        );
      });
    });
  await expect.poll(allLabelsFit).toBe(true);
  await page.setViewportSize({ width: 760, height: 600 });
  await expect.poll(allLabelsFit).toBe(true);
  await page.getByRole("button", { name: "Collapse all", exact: true }).click();
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await page.getByPlaceholder("Search nodes…", { exact: true }).fill("Fixture node 28");
  await page.getByPlaceholder("Search nodes…", { exact: true }).press("Enter");
  await expect(host.locator('[data-node-id="render.fixture.node.28"]')).toBeVisible();
  await host.locator('[data-node-id="render.fixture.node.28"] > text').click();
  await expect(page.getByTestId("graph-selection-card")).toContainText("Fixture node 28");
});

test("cluster selects in place, keeps camera still, and composes zero search with selection", async ({
  page,
}) => {
  await selectRenderer(page, "cluster");
  const host = page.locator("[data-sigma-container]");
  await expect(host.locator("canvas.sigma-labels")).toBeVisible(PAGE_READY);
  const root = await pointOnNode(page, "[data-sigma-container]", "render.fixture.root");
  await page.mouse.click(root.x, root.y);
  await expect(page.getByTestId("graph-selection-card")).toContainText("Fixture root");
  await expect(page).toHaveURL(/\/graph\//);
  expect(
    await host.evaluate((element) => (element as SigmaHost).__kbSigma?.getCamera().getState()),
  ).toEqual(root.camera);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const input = page.getByPlaceholder("Search nodes…", { exact: true });
  await input.fill("no node has this label");
  await expect(page.getByText("No match", { exact: true })).toBeVisible();
  await expect
    .poll(() =>
      host.evaluate((element) => {
        const sigma = (element as SigmaHost).__kbSigma;
        if (!sigma) return false;
        const graph = sigma.getGraph();
        const selected = "render.fixture.root";
        const beside = new Set(graph.neighbors(selected));
        // The selection stays named, and its neighbours may be; nothing else is.
        return graph.nodes().every((id) => {
          const named = (sigma.getNodeDisplayData(id)?.label ?? "") !== "";
          return id === selected ? named : !named || beside.has(id);
        });
      }),
    )
    .toBe(true);
  await input.press("Escape");
  await expect(page.getByTestId("graph-selection-card")).toBeVisible();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: "lens 1", exact: true }).click();
  await expect
    .poll(() =>
      host.evaluate(
        (element) =>
          (element as SigmaHost).__kbSigma?.getNodeDisplayData("lens.all-mentions")?.label,
      ),
    )
    .toBe("");
});
test("force2d drags a node live: its neighbours follow and the layout settles after", async ({
  page,
}) => {
  await selectRenderer(page, "force2d");
  const host = "[data-sigma-container]";
  const root = await sigmaPagePoint(page, host, "render.fixture.root");
  const read = () =>
    page.locator(host).evaluate((element) => {
      const sigma = (element as SigmaHost).__kbSigma;
      const at = (id: string) => {
        const display = sigma?.getNodeDisplayData(id);
        if (!sigma || !display) throw new Error(`${id} is not drawn`);
        const point = sigma.framedGraphToViewport(display);
        const box = element.getBoundingClientRect();
        return { x: box.left + point.x, y: box.top + point.y };
      };
      const leaves = sigma?.getGraph().neighbors("render.fixture.root").map(at) ?? [];
      const mean = (axis: "x" | "y") =>
        leaves.reduce((sum, point) => sum + point[axis], 0) / leaves.length;
      return { held: at("render.fixture.root"), leaves: { x: mean("x"), y: mean("y") } };
    });
  await dragNode(page, root, { x: 220, y: 140 }, read);
  // After the drop the layout cools and stops: the positions come to rest.
  await sigmaPagePoint(page, host, "render.fixture.root");
});

/** What a close-up reads of sigma beyond the inspector: a node's size, and the camera it sets. */
type SigmaCloseUp = {
  getNodeDisplayData(id: string): { x: number; y: number; size: number } | undefined;
  framedGraphToViewport(position: { x: number; y: number }): { x: number; y: number };
  getCamera(): { setState(state: { x: number; y: number; ratio: number }): void };
  scaleSize(size: number, ratio: number): number;
};

/** How far apart two colours are: their widest channel difference. */
const colorDistance = (a: number[], b: number[]) =>
  Math.max(...a.map((v, k) => Math.abs(v - (b[k] ?? 0))));

/**
 * How many pixels of `column` (RGBA, top to bottom) differ from the one
 * before: where the colour is changing. A sharp edge changes in about a
 * pixel; a soft one over as many pixels as it is blurred across.
 */
function changingPixels(column: number[]): number {
  const at = (i: number) => column.slice(i * 4, i * 4 + 3);
  let changing = 0;
  for (let i = 1; i < column.length / 4; i++)
    if (colorDistance(at(i), at(i - 1)) > 2) changing += 1;
  return changing;
}

test("force2d draws the bullet theme sharp however near the camera is", async ({ page }) => {
  await selectRenderer(page, "force2d");
  const host = "[data-sigma-container]";
  await sigmaPagePoint(page, host, "render.fixture.root");
  await page.getByTestId("graph-settings-toggle").click();
  await page
    .getByTestId("graph-settings-panel")
    .getByRole("button", { name: "Bullet", exact: true })
    .click();
  await page.getByTestId("graph-settings-toggle").click();
  await page.mouse.move(0, 0);
  const half = 240;
  // One column of pixels down through the root, a collapsed parent, the
  // camera near enough that its halo runs past both ends of the column (so
  // no link shows in it) and its dot is a couple of hundred pixels across:
  // far past the resolution any painted bullet had. The camera is set again
  // on every attempt, so a graph drawn again under the new theme is framed
  // too.
  const disc = 300;
  const column = async () => {
    const centre = await page.locator(host).evaluate((element, radius) => {
      const sigma = (element as HTMLDivElement & { __kbSigma?: SigmaCloseUp }).__kbSigma;
      const display = sigma?.getNodeDisplayData("render.fixture.root");
      if (!sigma || !display) throw new Error("the root is not drawn");
      const ratio = sigma.scaleSize(display.size, 1) / radius;
      sigma.getCamera().setState({ x: display.x, y: display.y, ratio });
      const point = sigma.framedGraphToViewport(display);
      const box = element.getBoundingClientRect();
      return { x: Math.round(box.left + point.x), y: Math.round(box.top + point.y) };
    }, disc);
    const shot = await page.screenshot({
      clip: { x: centre.x, y: centre.y - half, width: 1, height: half * 2 },
    });
    return page.evaluate(async (png) => {
      const image = new Image();
      image.src = `data:image/png;base64,${png}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext("2d");
      context?.drawImage(image, 0, 0);
      return [...(context?.getImageData(0, 0, image.width, image.height).data ?? [])];
    }, shot.toString("base64"));
  };
  let pixels: number[] = [];
  // The bullet is drawn once its dot stands apart from its halo at the ends,
  // and settled once the column crosses the dot's two edges with each
  // changing over about a pixel, as a vector's does. A bullet painted at a
  // fixed resolution never settles; one caught mid-transition to the theme
  // does, so the poll waits the transition out rather than grading its frame.
  // A frame whose root the layout still has outside the page cannot be
  // clipped; it is not graded either, and the next one is.
  await expect
    .poll(async () => {
      pixels = await column().catch((): number[] => []);
      const distinct = colorDistance(pixels.slice(half * 4, half * 4 + 3), pixels.slice(0, 3)) > 40;
      return distinct ? changingPixels(pixels) : Number.POSITIVE_INFINITY;
    }, PAGE_READY)
    .toBeLessThanOrEqual(4);
});

test("an open search has the top row of a phone's frame to itself", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await sigmaReady(page, "[data-sigma-container]");
  // The legend stands folded beside the toolbar, and neither covers the other.
  const legend = await settledBox(page.getByRole("button", { name: "Expand legend", exact: true }));
  const toolbar = page.getByTestId("graph-toolbar");
  expect(legend.x + legend.width).toBeLessThanOrEqual((await settledBox(toolbar)).x);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const input = page.getByRole("textbox", { name: "Search nodes", exact: true });
  await input.fill("Fixture node");
  await input.press("Enter");
  await expect(page.getByTestId("graph-selection-card")).toBeVisible();
  for (const width of [390, 420]) {
    await page.setViewportSize({ width, height: 844 });
    const frame = await settledBox(page.getByTestId("graph-stage"));
    const row = await settledBox(toolbar);
    expect(row.x).toBeCloseTo(frame.x + 12, 0);
    expect(row.x + row.width).toBeCloseTo(frame.x + frame.width - 12, 0);
    const box = await settledBox(input);
    expect(box.x).toBeGreaterThanOrEqual(row.x);
    expect(box.x + box.width).toBeLessThanOrEqual(row.x + row.width);
    // Nothing stands over the box, from one end to the other.
    const uncovered = await input.evaluate((element) => {
      const { left, right, top, height } = element.getBoundingClientRect();
      return [left + 2, (left + right) / 2, right - 2].every(
        (x) => document.elementFromPoint(x, top + height / 2) === element,
      );
    });
    expect(uncovered).toBe(true);
  }
});

test("a renderer replacement survives reload on the first attempt", async ({ page }) => {
  // Reload once the server has the replacement, not merely the optimistic
  // replica: a reload inside that window loses the write by design.
  const saved = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/action") &&
      (response.request().postData() ?? "").includes(viewOptionId("graph.cluster")),
  );
  await selectRenderer(page, "cluster");
  await saved;
  await page.reload();
  await expect(page.locator("[data-renderer-switch]")).toHaveAttribute(
    "data-active-renderer",
    "cluster",
    PAGE_READY,
  );
});
