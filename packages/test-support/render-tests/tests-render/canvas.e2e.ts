import type { Locator } from "playwright/test";
import { present } from "@kb/model";
import { expect, test } from "./harness-test.ts";

type Box = NonNullable<Awaited<ReturnType<Locator["boundingBox"]>>>;

test("reference cards have usable handles and connection preview follows the cursor through zoom", async ({
  page,
  request,
}, testInfo) => {
  const canvasId = "render.canvas.polish";
  const response = await request.post("/api/action", {
    data: {
      id: "node.add",
      input: {
        id: canvasId,
        text: "Spatial study",
        tags: ["sys.tag.canvas"],
        props: [
          {
            field: "sys.f.canvas",
            value: {
              t: "str",
              v: JSON.stringify({
                nodes: [
                  {
                    id: "reference",
                    type: "kb-node",
                    nodeId: "render.fixture.root",
                    x: 100,
                    y: 140,
                    width: 280,
                    height: 100,
                  },
                  {
                    id: "idea",
                    type: "shape",
                    shape: "rect",
                    label: "A connected idea",
                    x: 520,
                    y: 260,
                    width: 220,
                    height: 120,
                  },
                  {
                    id: "note",
                    type: "text",
                    text: "A canvas for thinking spatially",
                    x: 450,
                    y: 60,
                    width: 260,
                    height: 100,
                  },
                ],
                edges: [],
              }),
            },
          },
        ],
      },
    },
  });
  expect((await response.json()).status).toBe("succeeded");
  await page.goto(`/canvas/${canvasId}`);
  const viewport = page.locator("[data-canvas-viewport]");
  await expect(viewport).toBeVisible();
  const reference = page.locator('[data-card-id="reference"] .group\\/card');
  await expect(reference).toBeVisible();
  await expect(page.getByText("A connected idea", { exact: true })).toBeVisible();
  const rect = present(await reference.boundingBox(), "reference bounds");
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
  const port = reference.getByRole("button", { name: "Connect right" });
  await expect(port).toBeVisible();
  const hit = present(await port.boundingBox(), "port bounds");
  expect(hit.width).toBeGreaterThanOrEqual(24);
  // The outward half of the port must remain clickable, not clipped by the card.
  expect(
    await page.evaluate(
      ({ x, y }) =>
        document.elementFromPoint(x, y)?.closest("[data-port]")?.getAttribute("data-port"),
      { x: hit.x + hit.width - 2, y: hit.y + hit.height / 2 },
    ),
  ).toBe("right");
  await page.mouse.move(hit.x + hit.width / 2, hit.y + hit.height / 2);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -90);
  await page.keyboard.up("Control");
  const zoomedHit = present(await port.boundingBox(), "port bounds");
  await page.mouse.move(zoomedHit.x + zoomedHit.width / 2, zoomedHit.y + zoomedHit.height / 2);
  await page.mouse.down();
  await page.mouse.move(810, 510, { steps: 5 });
  const preview = page.getByTestId("canvas-connection-preview");
  await expect(preview).toBeVisible();
  const end = await preview.evaluate((path) => {
    const curve = path as SVGPathElement;
    const matrix = curve.getScreenCTM();
    if (!matrix) throw new Error("Connection preview has no screen transform");
    const point = curve.getPointAtLength(curve.getTotalLength()).matrixTransform(matrix);
    return { x: point.x, y: point.y };
  });
  expect(end.x).toBeCloseTo(810, 0);
  expect(end.y).toBeCloseTo(510, 0);
  await page.screenshot({ path: testInfo.outputPath("canvas-polish.png") });
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(preview).toHaveCount(0);
});

/** How far down the page the middle of `part` is. */
async function middle(part: Locator, what: string): Promise<number> {
  const box = present(await part.boundingBox(), `${what} is shown`);
  return box.y + box.height / 2;
}

test("a canvas's name is level with what stands beside it, in its header and in the list", async ({
  page,
  request,
}) => {
  const id = "render.canvas.line";
  const response = await request.post("/api/action", {
    data: { id: "node.add", input: { id, text: "One line", tags: ["sys.tag.canvas"] } },
  });
  expect((await response.json()).status).toBe("succeeded");
  const row = page.locator("[data-node-row]").filter({ hasText: "One line" });
  /** How far the name's line is from the mark before it. */
  const offMark = async () =>
    Math.abs(
      (await middle(row.getByText("One line"), "the name")) -
        (await middle(row.locator(".bullet-container"), "its mark")),
    );
  await page.goto(`/canvas/${id}`);
  await expect(row).toBeVisible();
  expect(await offMark()).toBeLessThan(1);
  const name = await middle(row.getByText("One line"), "the name");
  const zoom = await middle(page.getByTitle("Zoom", { exact: true }), "the zoom");
  expect(Math.abs(zoom - name)).toBeLessThan(1);
  await page.goto("/canvas");
  await expect(row).toBeVisible();
  expect(await offMark()).toBeLessThan(1);
});

/** Whether two boxes on the page have no part in common. */
const apart = (a: Box, b: Box) =>
  a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;

async function boxes(parts: Locator): Promise<Box[]> {
  return Promise.all(
    (await parts.all()).map(async (part) => present(await part.boundingBox(), "its box")),
  );
}

test("a canvas opens, and is framed, clear of what stands over it", async ({ page, request }) => {
  const id = "render.canvas.clear";
  // A board five columns wide, more than the stage holds at its own size.
  const nodes = Array.from({ length: 15 }, (_, at) => ({
    id: `card-${at}`,
    type: "text",
    text: `Card ${at}`,
    x: (at % 5) * 300,
    y: Math.floor(at / 5) * 300,
    width: 240,
    height: 200,
  }));
  const response = await request.post("/api/action", {
    data: {
      id: "node.add",
      input: {
        id,
        text: "A wide board",
        tags: ["sys.tag.canvas"],
        props: [
          { field: "sys.f.canvas", value: { t: "str", v: JSON.stringify({ nodes, edges: [] }) } },
        ],
      },
    },
  });
  expect((await response.json()).status).toBe("succeeded");
  await page.goto(`/canvas/${id}`);
  const chrome = page.locator("[data-stage-chrome]");
  const cards = page.locator("[data-card-id] .group\\/card");
  await expect(cards.first()).toBeVisible();
  const tools = present(await page.getByTestId("canvas-toolbar").boundingBox(), "the tools");
  // As it opens, its first card is beside the tools, not under them.
  expect(apart(present(await cards.first().boundingBox(), "the first card"), tools)).toBe(true);
  /** Which of the cards something stands over. */
  const under = async () => {
    const over = await boxes(chrome);
    return (await boxes(cards)).filter((card) => over.some((part) => !apart(card, part)));
  };
  await page.keyboard.press("Shift+1");
  await expect(cards).toHaveCount(nodes.length);
  expect(await under()).toEqual([]);
  // Everything selected, the style panel and the selection toolbar stand over the stage too.
  await page.keyboard.press("ControlOrMeta+a");
  await expect(page.getByTestId("canvas-selection-bar")).toBeVisible();
  await page.keyboard.press("Shift+1");
  await expect.poll(under).toEqual([]);
});
