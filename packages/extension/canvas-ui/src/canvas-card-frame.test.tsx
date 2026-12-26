/**
 * A canvas card has one corner in every look: its outline's, its shadow's and
 * its picture's are one radius (`readCornerRadii`), and none where the design
 * system cuts its corners square (`--corner-shape`).
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { itemOutline, pictureBox, svgPathData, type CanvasFileNode } from "@kb/canvas";
import { installDomGlobals, type InstalledDom } from "@kb/ui-test-kit";
import { readCornerRadii } from "./canvas-card-face";
import type { CardHold } from "./canvas-card-frame";
import { ImageCard } from "./canvas-image-card";

const card: CanvasFileNode = {
  id: "picture",
  type: "file",
  file: "assets/there.png",
  x: 0,
  y: 0,
  width: 200,
  height: 120,
};
const noop = () => {};
const hold: CardHold = {
  selected: false,
  onSelect: noop,
  onMoveStart: noop,
  onResizeStart: noop,
  onRotateStart: noop,
  onPortDown: noop,
};

let dom: InstalledDom;
beforeEach(() => {
  dom = installDomGlobals();
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(() => dom.restore());

/** The corners an image card is drawn with while the design system `skin` cuts them as `shape`. */
async function cornersIn(skin: string, shape: string) {
  const page = document.documentElement;
  page.setAttribute("data-theme", skin);
  page.style.setProperty("--corner-shape", shape);
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () => root.render(<ImageCard card={card} box={{}} hold={hold} />));
  const frame = host.firstElementChild;
  const corners = {
    frame: frame instanceof HTMLElement ? Number.parseFloat(frame.style.borderRadius) : null,
    picture: Number.parseFloat(host.querySelector("img")?.style.borderRadius ?? ""),
    outline: host.querySelector("[data-outline-path]")?.getAttribute("d"),
    solid: readCornerRadii().radius,
  };
  await act(async () => root.unmount());
  return corners;
}

/** A card's outline, its corners rounded by `radius`. */
const outlined = (radius: number) =>
  svgPathData(itemOutline(card, card.width, card.height, radius));

test.each(["round", "bevel", "scoop"])(
  "a %s look's card is rounded once: outline, shadow, picture and solid",
  async (shape) => {
    const { frame, picture, outline, solid } = await cornersIn(`look.${shape}`, shape);
    expect(solid).toBeGreaterThan(0);
    expect(frame).toBe(solid);
    expect(outline).toBe(outlined(solid));
    expect(picture).toBe(pictureBox(card, solid).radius);
  },
);

test("a square look's card has square corners throughout", async () => {
  expect(await cornersIn("look.square", "square")).toEqual({
    frame: 0,
    picture: 0,
    outline: outlined(0),
    solid: 0,
  });
});
