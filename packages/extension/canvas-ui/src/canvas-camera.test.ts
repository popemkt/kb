import { describe, expect, test } from "vitest";
import { coversFromAbove, type CanvasNode, MAX_PITCH } from "@kb/canvas";

import {
  PERSPECTIVE_FOV,
  heldOrbit,
  lensOf,
  presetOf,
  presetView,
  screenAxes,
  withLens,
  cameraPose,
  clientToCanvas,
  faceOnView,
  fitView,
  hitTest,
  isTopView,
  lerpView,
  openingCorner,
  orbitView,
  paintPlanes,
  panOfView,
  panView,
  poseOfView,
  projectPoint,
  screenToPlane,
  viewOfPan,
  viewOfPose,
  wheelZoomFactor,
  zoomViewAt,
  type CanvasHitItem,
  type CanvasView,
  type ScreenRect,
  type ViewSize,
} from "./canvas-camera.ts";
import { SWEEP_BUDGET_MS } from "./test-support/sweep-budget";

const size = { width: 1200, height: 800 };
const perspective: CanvasView = {
  x: 300,
  y: 200,
  z: 0,
  zoom: 1.3,
  yaw: 0.4,
  pitch: 0.5,
  fov: 40,
};

describe("the 2D view is a CSS translate and scale", () => {
  const pan = { x: 37, y: -120 };
  const zoom = 0.8;
  const view = viewOfPan(pan, zoom, size);

  test("a canvas point lands where the transform draws it", () => {
    const at = projectPoint(view, size, { x: 410, y: 95, z: 0 });
    expect(at?.x).toBeCloseTo(410 * zoom + pan.x, 9);
    expect(at?.y).toBeCloseTo(95 * zoom + pan.y, 9);
  });

  test("depth never moves a point face-on and orthographic", () => {
    const flat = projectPoint(view, size, { x: 410, y: 95, z: 0 });
    const raised = projectPoint(view, size, { x: 410, y: 95, z: 300 });
    expect(raised?.x).toBeCloseTo(flat?.x ?? Number.NaN, 9);
    expect(raised?.y).toBeCloseTo(flat?.y ?? Number.NaN, 9);
  });

  test("the pan and zoom come back out of the view", () => {
    const back = panOfView(view, size);
    expect(back.zoom).toBe(zoom);
    expect(back.pan.x).toBeCloseTo(pan.x, 9);
    expect(back.pan.y).toBeCloseTo(pan.y, 9);
  });

  test("client coordinates enter through the viewport's corner", () => {
    const viewport = { left: 64, top: 40, ...size };
    const at = clientToCanvas({ x: 500, y: 300 }, viewport, pan, zoom);
    expect(at.x).toBeCloseTo((500 - 64 - pan.x) / zoom, 9);
    expect(at.y).toBeCloseTo((300 - 40 - pan.y) / zoom, 9);
  });
});

describe("perspective", () => {
  test("the focus plane keeps the view's zoom at the focus", () => {
    const view = { ...perspective, yaw: 0, pitch: 0 };
    const focus = projectPoint(view, size, { x: view.x, y: view.y, z: 0 });
    const step = projectPoint(view, size, { x: view.x + 10, y: view.y, z: 0 });
    expect(focus?.x).toBeCloseTo(size.width / 2, 9);
    expect((step?.x ?? 0) - (focus?.x ?? 0)).toBeCloseTo(10 * view.zoom, 9);
  });

  test("a nearer point covers more of the screen", () => {
    const view = { ...perspective, yaw: 0, pitch: 0 };
    const spread = (z: number) =>
      (projectPoint(view, size, { x: view.x + 10, y: view.y, z })?.x ?? 0) -
      (projectPoint(view, size, { x: view.x, y: view.y, z })?.x ?? 0);
    expect(spread(200)).toBeGreaterThan(spread(0));
    expect(spread(-200)).toBeLessThan(spread(0));
  });

  test.each([0, 120, -80])("a point on the plane at z=%d unprojects back to itself", (z) => {
    const point = { x: 520, y: 140, z };
    const screen = projectPoint(perspective, size, point);
    expect(screen).not.toBeNull();
    const back = screenToPlane(perspective, size, screen ?? { x: 0, y: 0 }, z);
    expect(back?.x).toBeCloseTo(point.x, 6);
    expect(back?.y).toBeCloseTo(point.y, 6);
  });

  test("a point behind the eye does not project", () => {
    const view = { ...perspective, yaw: 0, pitch: 0 };
    expect(projectPoint(view, size, { x: view.x, y: view.y, z: 1e7 })).toBeNull();
  });
});

/** A plain item over `box`, as the canvas hits it. */
const asItem = (box: CanvasHitItem): CanvasNode => ({
  ...box,
  type: "shape",
  shape: box.shape ?? "rect",
});

describe("hit-testing", () => {
  const low = asItem({ id: "low", x: 0, y: 0, width: 200, height: 100 });
  const high = asItem({ id: "high", x: 100, y: 0, width: 200, height: 100, z: 150 });
  const later = asItem({ id: "later", x: 150, y: 20, width: 40, height: 40 });

  test("face-on, the item painted last wins at one depth", () => {
    const view = viewOfPan({ x: 0, y: 0 }, 1, size);
    expect(hitTest([low, later], view, size, { x: 160, y: 30 })).toBe("later");
    expect(hitTest([later, low], view, size, { x: 160, y: 30 })).toBe("low");
  });

  test("the nearer item wins whatever the paint order", () => {
    const view = viewOfPan({ x: 0, y: 0 }, 1, size);
    expect(hitTest([high, low, later], view, size, { x: 160, y: 30 })).toBe("high");
  });

  test("seen from under the floor, the nearer item is the deeper one", () => {
    // No orbit reaches under the floor, but the model answers for any eye.
    const behind = { ...perspective, x: 150, y: 50, yaw: 0, pitch: Math.PI };
    const at = projectPoint(behind, size, { x: 160, y: 30, z: 0 });
    expect(hitTest([low, high], behind, size, at ?? { x: 0, y: 0 })).toBe("low");
  });

  test("a box is hit on its side as well as its top, nearest first", () => {
    // Level from the front (the eye on the +y side), a raised box hides a flat card behind it.
    const front = { ...perspective, x: 100, y: 0, z: 60, yaw: 0, pitch: Math.PI / 2 };
    const block = asItem({ id: "block", x: 50, y: 100, width: 100, height: 40, depth: 120 });
    const behind = asItem({ id: "behind", x: 0, y: -400, width: 200, height: 10 });
    const at = projectPoint(front, size, { x: 100, y: 140, z: 60 }) ?? { x: 0, y: 0 };
    expect(hitTest([behind, block], front, size, at)).toBe("block");
    expect(hitTest([{ ...block, depth: 0 }], front, size, at)).toBeNull();
  });

  test("paint order breaks ties between equal tops, not equal bases", () => {
    const block = asItem({ id: "block", x: 0, y: 0, width: 10, height: 10, depth: 40 });
    const lid = asItem({ id: "lid", x: 0, y: 0, width: 10, height: 10, z: 40 });
    const [, raised] = paintPlanes([block, lid]);
    expect(raised?.z).toBeGreaterThan(40);
    const [, apart] = paintPlanes([block, { ...lid, z: 41 }]);
    expect(apart?.z).toBe(41);
  });

  test("an empty point hits nothing", () => {
    expect(hitTest([low], perspective, size, { x: 2, y: 2 })).toBeNull();
  });

  test("from the top, a flat shape is hit on its footprint, not its box", () => {
    const view = viewOfPan({ x: 0, y: 0 }, 1, size);
    const disc = asItem({ id: "disc", x: 0, y: 0, width: 100, height: 100 });
    const corner = { x: 6, y: 6 };
    expect(hitTest([disc], view, size, corner)).toBe("disc");
    for (const shape of ["ellipse", "diamond", "sphere", "cone"] as const) {
      expect(hitTest([asItem({ ...disc, shape })], view, size, corner), shape).toBeNull();
      expect(hitTest([asItem({ ...disc, shape })], view, size, { x: 50, y: 50 }), shape).toBe(
        "disc",
      );
    }
  });

  test("level from the front, a cone narrows to its point and a sphere rounds off", () => {
    const front = { ...perspective, x: 50, y: 0, z: 50, yaw: 0, pitch: Math.PI / 2, fov: 0 };
    const solid = asItem({ id: "s", x: 0, y: 0, width: 100, height: 100, depth: 100 });
    const at = (x: number, z: number) => projectPoint(front, size, { x, y: 100, z }) ?? { x, y: z };
    // Near the top, off centre: inside the box, outside the cone and the sphere.
    expect(hitTest([solid], front, size, at(20, 92))).toBe("s");
    expect(hitTest([asItem({ ...solid, shape: "cone" })], front, size, at(20, 92))).toBeNull();
    expect(hitTest([asItem({ ...solid, shape: "sphere" })], front, size, at(8, 92))).toBeNull();
    // Near the base, off centre: a cone is widest there, a sphere is not.
    expect(hitTest([asItem({ ...solid, shape: "cone" })], front, size, at(10, 4))).toBe("s");
    expect(hitTest([asItem({ ...solid, shape: "sphere" })], front, size, at(10, 4))).toBeNull();
    expect(hitTest([asItem({ ...solid, shape: "sphere" })], front, size, at(50, 50))).toBe("s");
  });

  /** The corners of a cube round a sample, and its half-side in the box's unit space. */
  const CUBE_CORNERS = [-1, 1].flatMap((a) =>
    [-1, 1].flatMap((b) => [-1, 1].map((c) => [a, b, c] as const)),
  );
  const NUDGE = 0.03;

  test(
    "every volume is hit exactly where a march along the ray first enters it",
    { timeout: SWEEP_BUDGET_MS },
    () => {
      // An independent statement of each volume, in the box's unit space.
      const inside: Record<string, (u: number, v: number, w: number) => boolean> = {
        rect: (u, v, w) => Math.abs(u) <= 1 && Math.abs(v) <= 1 && w >= 0 && w <= 1,
        ellipse: (u, v, w) => u * u + v * v <= 1 && w >= 0 && w <= 1,
        diamond: (u, v, w) => Math.abs(u) + Math.abs(v) <= 1 && w >= 0 && w <= 1,
        sphere: (u, v, w) => u * u + v * v + (2 * w - 1) ** 2 <= 1,
        cone: (u, v, w) => w >= 0 && w <= 1 && u * u + v * v <= (1 - w) ** 2,
      };
      let seed = 7;
      const rand = () => {
        seed = (seed * 16807) % 2147483647;
        return seed / 2147483647;
      };
      const item = { id: "s", x: -60, y: -40, width: 120, height: 80, depth: 90 };
      const agreed = { hits: 0, misses: 0 };
      for (let i = 0; i < 800; i++) {
        const shape = (["rect", "ellipse", "diamond", "sphere", "cone"] as const)[i % 5] ?? "rect";
        const view: CanvasView = {
          x: 0,
          y: 0,
          z: 45,
          zoom: 1,
          yaw: rand() * Math.PI * 2,
          pitch: rand() * MAX_PITCH,
          fov: rand() < 0.5 ? 0 : PERSPECTIVE_FOV,
        };
        const screen = { x: 600 + (rand() - 0.5) * 200, y: 400 + (rand() - 0.5) * 200 };
        const hit = hitTest([asItem({ ...item, shape })], view, size, screen);
        // March the ray through the box's neighbourhood and note where it is inside.
        const near = screenToPlane(view, size, screen, 200);
        const far = screenToPlane(view, size, screen, -100);
        if (near === null || far === null) continue;
        // Deep: well inside at some sample, all eight corners of a small cube
        // round it inside. Grazing: never deep, but some corner inside once.
        // The first deep sample settles the ray, so the march stops there.
        let deep = false;
        let grazing = false;
        const isInside = inside[shape] ?? (() => false);
        for (let s = 0; s <= 4000 && !deep; s++) {
          const t = s / 4000;
          const u = (near.x + (far.x - near.x) * t - item.x - 60) / 60;
          const v = (near.y + (far.y - near.y) * t - item.y - 40) / 40;
          const w = (near.z + (far.z - near.z) * t) / 90;
          let corners = 0;
          for (const [a, b, c] of CUBE_CORNERS) {
            if (isInside(u + a * NUDGE, v + b * NUDGE, w + c * NUDGE)) corners++;
          }
          deep = corners === CUBE_CORNERS.length;
          grazing ||= corners > 0;
        }
        if (!deep && grazing) continue;
        expect(hit, `${shape} #${i}`).toBe(deep ? "s" : null);
        agreed[deep ? "hits" : "misses"]++;
      }
      expect(agreed.hits).toBeGreaterThan(100);
      expect(agreed.misses).toBeGreaterThan(50);
    },
  );
});

describe("zoom to fit", () => {
  test("frames every item, keeping the orbit", () => {
    const items: CanvasHitItem[] = [
      { id: "a", x: -400, y: 0, width: 200, height: 100 },
      { id: "b", x: 900, y: 600, width: 200, height: 100, z: 80 },
    ];
    const fitted = fitView(items, size, perspective);
    expect(fitted).not.toBeNull();
    if (fitted === null) return;
    expect(fitted.yaw).toBe(perspective.yaw);
    expect(fitted.x).toBe(350);
    expect(fitted.z).toBe(40);
    const face = viewOfPan({ x: 0, y: 0 }, 1, size);
    const flat = fitView(items, size, face);
    for (const corner of [
      { x: -400, y: 0 },
      { x: 1100, y: 700 },
    ]) {
      const at = projectPoint(flat ?? face, size, { ...corner, z: 0 });
      expect(at?.x).toBeGreaterThanOrEqual(39.999);
      expect(at?.x).toBeLessThanOrEqual(size.width - 39.999);
    }
  });

  test("nothing to frame is no view", () => {
    expect(fitView([], size, perspective)).toBeNull();
  });
});

/** A canvas's chrome on a stage of `size`: the tools down its left edge, the view widget in its corner. */
const chromeOf = ({ width, height }: ViewSize): readonly ScreenRect[] => [
  { left: 8, top: height / 2 - 280, right: 50, bottom: height / 2 + 280 },
  { left: width - 124, top: 12, right: width - 12, bottom: 108 },
];
const stageOf = (of: ViewSize, chrome = chromeOf(of)) => ({ ...of, covered: () => chrome });

/** Where `item` stands on the screen, from the top. */
function boxOn(view: CanvasView, of: ViewSize, item: CanvasHitItem): ScreenRect {
  const corner = (x: number, y: number) =>
    projectPoint(view, of, { x, y, z: 0 }) ?? { x: Number.NaN, y: Number.NaN };
  const from = corner(item.x, item.y);
  const to = corner(item.x + item.width, item.y + item.height);
  return { left: from.x, top: from.y, right: to.x, bottom: to.y };
}

/** One item as large as a whole board. */
const boardOf = (width: number, height: number): CanvasHitItem => ({
  id: "board",
  x: -70,
  y: 30,
  width,
  height,
});

const apart = (a: ScreenRect, b: ScreenRect) =>
  a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;

describe("a frame keeps clear of what stands over the stage", () => {
  const top = viewOfPan({ x: 0, y: 0 }, 1, size);

  test("whatever the stage's size and the board's shape, and as large as it can be there", () => {
    for (const of of [size, { width: 1060, height: 683 }, { width: 1380, height: 883 }]) {
      for (const [width, height] of [
        [4000, 1500],
        [3000, 3000],
        [600, 4000],
        [of.width - 80, 90],
      ] as const) {
        const board = boardOf(width, height);
        const stage = stageOf(of);
        const view = fitView([board], stage, top);
        expect(view).not.toBeNull();
        if (view === null) continue;
        const box = boxOn(view, of, board);
        for (const part of stage.covered()) expect(apart(box, part)).toBe(true);
        expect(box.left).toBeGreaterThanOrEqual(39.999);
        expect(box.right).toBeLessThanOrEqual(of.width - 39.999);
        // The room the chrome leaves is most of the stage.
        const alone = fitView([board], of, top);
        expect(view.zoom).toBeGreaterThan((alone?.zoom ?? 1) * 0.75);
      }
    }
  });

  test("a frame that nothing stands over is in the middle, as large as without it", () => {
    const small = boardOf(300, 200);
    expect(fitView([small], stageOf(size), top)).toEqual(fitView([small], size, top));
  });

  test("in 3D it moves over the screen, the orbit kept", () => {
    const board = boardOf(4000, 1500);
    const view = fitView([board], stageOf(size), perspective);
    expect(view).toMatchObject({ yaw: perspective.yaw, pitch: perspective.pitch });
    const middle = projectPoint(view ?? perspective, size, { x: 1930, y: 780, z: 0 });
    // Under the view widget and beside the tools is where it is largest.
    expect(middle?.y).toBeGreaterThan(size.height / 2);
  });

  test("a panel that leaves no room worth it is framed under", () => {
    const board = boardOf(4000, 1500);
    const panel = { left: 200, top: 0, right: 1200, bottom: 800 };
    expect(fitView([board], stageOf(size, [panel]), top)).toEqual(fitView([board], size, top));
  });

  test("a canvas opens with its corner beside the tools, or in the stage's where there are none", () => {
    expect(openingCorner(stageOf(size))).toEqual({ x: 66, y: 40 });
    expect(openingCorner(size)).toEqual({ x: 40, y: 40 });
  });
});

describe("moving the camera", () => {
  test("a pan carries the focus plane with the pointer", () => {
    const panned = panView(perspective, 30, -12);
    const focus = { x: perspective.x, y: perspective.y, z: perspective.z };
    const f0 = projectPoint(perspective, size, focus);
    const f1 = projectPoint(panned, size, focus);
    expect((f1?.x ?? 0) - (f0?.x ?? 0)).toBeCloseTo(30, 6);
    expect((f1?.y ?? 0) - (f0?.y ?? 0)).toBeCloseTo(-12, 6);
  });

  test("zooming about a point keeps the canvas under it", () => {
    const cursor = { x: 900, y: 200 };
    const under = screenToPlane(perspective, size, cursor, perspective.z);
    const zoomed = zoomViewAt(perspective, size, 1.6, cursor);
    expect(zoomed.zoom).toBeCloseTo(perspective.zoom * 1.6, 9);
    const after = projectPoint(zoomed, size, under ?? { x: 0, y: 0, z: 0 });
    expect(after?.x).toBeCloseTo(cursor.x, 3);
    expect(after?.y).toBeCloseTo(cursor.y, 3);
  });

  test("an orbit is a turntable: from the top down to level, never under the floor", () => {
    expect(orbitView(perspective, 0, -10_000).pitch).toBe(MAX_PITCH);
    expect(MAX_PITCH).toBe(Math.PI / 2);
    expect(orbitView(perspective, 0, 10_000).pitch).toBe(0);
    expect(heldOrbit({ ...perspective, pitch: -0.4 }).pitch).toBe(0);
  });

  test("a drag across turns the floor with the hand: its near edge follows", () => {
    const near = { x: perspective.x, y: perspective.y + 200, z: 0 };
    const before = projectPoint(perspective, size, near);
    const after = projectPoint(orbitView(perspective, 40, 0), size, near);
    expect((after?.x ?? 0) - (before?.x ?? 0)).toBeGreaterThan(0);
  });

  test("a drag down tips the view toward the top", () => {
    expect(orbitView(perspective, 0, 30).pitch).toBeLessThan(perspective.pitch);
  });

  test("a lerp turns the short way round and zooms in proportion", () => {
    const a = { ...perspective, yaw: 3, zoom: 1 };
    const b = { ...perspective, yaw: -3, zoom: 4 };
    const mid = lerpView(a, b, 0.5);
    expect(Math.abs(mid.yaw)).toBeGreaterThan(3);
    expect(mid.zoom).toBeCloseTo(2, 9);
    expect(lerpView(a, b, 1).fov).toBe(b.fov);
  });

  test("the pose a renderer aims with has up square to the line of sight", () => {
    const pose = cameraPose(perspective, size);
    const sight = {
      x: pose.target.x - pose.eye.x,
      y: pose.target.y - pose.eye.y,
      z: pose.target.z - pose.eye.z,
    };
    expect(sight.x * pose.up.x + sight.y * pose.up.y + sight.z * pose.up.z).toBeCloseTo(0, 6);
  });

  test("a pose saves the whole view, lens and all, and comes back whole", () => {
    expect(viewOfPose(poseOfView(perspective), 0)).toEqual(perspective);
    const { fov: _lens, ...older } = poseOfView(perspective);
    expect(viewOfPose(older, PERSPECTIVE_FOV).fov).toBe(PERSPECTIVE_FOV);
  });
});

describe("the floor", () => {
  const at = (view: CanvasView, p: { x: number; y: number; z: number }) =>
    projectPoint(view, size, p) ?? { x: Number.NaN, y: Number.NaN, depth: Number.NaN };
  const focus = { x: perspective.x, y: perspective.y, z: 0 };

  test("from the top, x is right, y is down and z points at the eye", () => {
    const axes = screenAxes(presetView(perspective, "top"));
    expect(axes.x.x).toBeCloseTo(1, 9);
    expect(axes.x.y).toBeCloseTo(0, 9);
    expect(axes.y.y).toBeCloseTo(1, 9);
    expect(axes.z.toward).toBeCloseTo(1, 9);
  });

  test("from the front, z is up the screen and the eye stands on the +y side", () => {
    const front = presetView({ ...perspective, fov: 0 }, "front");
    const up = at(front, { ...focus, z: 100 });
    expect(up.y).toBeLessThan(size.height / 2 - 50);
    expect(at(front, { ...focus, x: focus.x + 100 }).x).toBeGreaterThan(size.width / 2);
    expect(screenAxes(front).y.toward).toBeCloseTo(1, 9);
  });

  test.each([
    ["right", "x", 1],
    ["left", "x", -1],
    ["front", "y", 1],
    ["back", "y", -1],
  ] as const)("the %s view's eye stands on the %s axis's %d side", (preset, axis, side) => {
    expect(screenAxes(presetView(perspective, preset))[axis].toward).toBeCloseTo(side, 9);
  });

  test("a preset is recognised, and any other orbit is not", () => {
    expect(presetOf(presetView(perspective, "right"))).toBe("right");
    expect(presetOf({ ...presetView(perspective, "back"), yaw: -Math.PI })).toBe("back");
    expect(presetOf(perspective)).toBeNull();
  });

  test("a lens swap keeps the focus plane's zoom", () => {
    const top = presetView(perspective, "top");
    const ortho = withLens(top, "orthographic");
    expect(lensOf(ortho)).toBe("orthographic");
    expect(lensOf(withLens(ortho, "perspective"))).toBe("perspective");
    const step = (view: CanvasView) =>
      at(view, { ...focus, x: focus.x + 10 }).x - at(view, focus).x;
    expect(step(ortho)).toBeCloseTo(step(top), 6);
  });

  test("a frame from the front measures width and height above the floor", () => {
    const items: CanvasHitItem[] = [
      { id: "low", x: 0, y: 0, width: 400, height: 2000 },
      { id: "high", x: 0, y: 0, width: 400, height: 100, z: 300 },
    ];
    const front = presetView({ ...perspective, fov: 0 }, "front");
    const framed = fitView(items, size, front);
    // 400 wide by 300 high on screen: the 2000 deep footprint is edge-on.
    expect(framed?.zoom).toBeCloseTo(1, 9);
    expect(framed?.z).toBe(150);
  });
});

describe("a frame as a viewpoint", () => {
  const frame: CanvasHitItem = { id: "f", x: 100, y: 50, width: 400, height: 200 };

  test("one on the floor is looked at from the top, squared to the screen along its own x", () => {
    const flat = faceOnView(frame, size, perspective);
    expect(flat?.pitch).toBeCloseTo(0, 9);
    expect(flat?.yaw).toBeCloseTo(0, 9);
    expect([flat?.x, flat?.y]).toEqual([300, 150]);
    expect(flat?.fov).toBe(perspective.fov);
    expect(flat !== null && isTopView(flat)).toBe(true);
    const spun = faceOnView({ ...frame, rotation: { z: 30 } }, size, perspective);
    expect(spun?.yaw).toBeCloseTo(Math.PI / 6, 9);
    expect(spun !== null && isTopView(spun)).toBe(false);
  });

  test("one stood up as a wall is looked at level, from the side its face points to", () => {
    // Turned a quarter about x, its face points to canvas -y: the eye stands behind the canvas.
    const wall = faceOnView({ ...frame, rotation: { x: 90 } }, size, perspective);
    expect(wall?.pitch).toBeCloseTo(MAX_PITCH, 9);
    expect(wall === null ? null : presetOf(wall)).toBe("back");
    // Turned face down, it is looked at from above, never from under the floor.
    const down = faceOnView({ ...frame, rotation: { x: 180 } }, size, perspective);
    expect(down?.pitch).toBeCloseTo(0, 9);
  });

  test("it frames the frame: every corner on screen, inside the padding", () => {
    const view = faceOnView({ ...frame, rotation: { x: 90, z: 20 } }, size, perspective);
    expect(view).not.toBeNull();
    if (view === null) return;
    for (const corner of [
      { x: 100, y: 50 },
      { x: 500, y: 250 },
    ]) {
      const at = projectPoint({ ...view, fov: 0 }, size, { ...corner, z: 0 });
      expect(at?.x).toBeGreaterThanOrEqual(0);
      expect(at?.x).toBeLessThanOrEqual(size.width);
    }
  });
});

describe("billboards", () => {
  const label: CanvasHitItem = {
    id: "label",
    x: 0,
    y: 0,
    width: 200,
    height: 80,
    billboard: true,
    rotation: { x: 60 },
  };
  const front = presetView({ ...perspective, x: 100, y: 40, z: 40, fov: 0 }, "front");

  test("level with the floor, a flat billboard is picked where it stands, not on the floor", () => {
    // Its footprint is edge-on from the front; it stands from its centre line up 80.
    const standing = projectPoint(front, size, { x: 100, y: 40, z: 60 });
    const above = projectPoint(front, size, { x: 100, y: 40, z: 100 });
    expect(standing).not.toBeNull();
    if (standing === null || above === null) return;
    expect(hitTest([asItem(label)], front, size, standing)).toBe("label");
    expect(hitTest([asItem(label)], front, size, above)).toBeNull();
  });

  test("from the top it is its footprint, its turn set aside", () => {
    const top = presetView(perspective, "top");
    const corner = projectPoint(top, size, { x: 195, y: 75, z: 0 });
    expect(corner).not.toBeNull();
    if (corner !== null) expect(hitTest([asItem(label)], top, size, corner)).toBe("label");
    expect(coversFromAbove(label, { x: 195, y: 75 })).toBe(true);
  });

  test("a face that stands faces every view: looking at it face-on keeps the orbit", () => {
    const facing = faceOnView(label, size, perspective);
    expect(facing?.yaw).toBe(perspective.yaw);
    expect(facing?.pitch).toBe(perspective.pitch);
  });
});

describe("wheelZoomFactor", () => {
  test("a gentle trackpad pinch zooms gently, not to the zoom's end", () => {
    // Twenty small deltas, as a pinch of a centimetre or so sends.
    let zoom = 1;
    for (let i = 0; i < 20; i++) zoom *= wheelZoomFactor({ deltaY: -1.5 });
    expect(zoom).toBeGreaterThan(1.3);
    expect(zoom).toBeLessThan(1.4);
  });

  test("a mouse wheel's notch zooms one step at most, either way", () => {
    expect(wheelZoomFactor({ deltaY: -100 })).toBeCloseTo(1.1);
    expect(wheelZoomFactor({ deltaY: 100 })).toBeCloseTo(0.9);
    // A wheel that counts in lines (Firefox) counts each as sixteen pixels.
    expect(wheelZoomFactor({ deltaY: 3, deltaMode: 1 })).toBeCloseTo(0.9);
    expect(wheelZoomFactor({ deltaY: 0.5, deltaMode: 1 })).toBeCloseTo(0.92);
  });
});
