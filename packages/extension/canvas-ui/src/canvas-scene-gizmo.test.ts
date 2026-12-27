/**
 * The gizmo bridge, on real `TransformControls` and the camera model: a drag
 * on a handle comes back as the canvas-space transform the person saw — the
 * y flip between canvas space and three's world undone, the turn clockwise
 * from the top positive, as the document reads it.
 */
import { describe, expect, test } from "vitest";
import {
  LineBasicMaterial,
  type Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  Scene,
  Vector3,
} from "three/webgpu";
import { rotationOfMatrix, type CanvasNode } from "@kb/canvas";
import {
  PERSPECTIVE_FOV,
  cameraPose,
  presetView,
  type CanvasView,
  type ScreenRect,
} from "./canvas-camera.ts";
import { GizmoLayer } from "./canvas-scene-gizmo";
import type { GizmoChoice } from "./canvas-gizmo";
import { SWEEP_BUDGET_MS } from "./test-support/sweep-budget";

const size = { width: 800, height: 600 };
/** Straight down, through the orthographic lens: the 2D view's look, so screen pixels are units. */
const top: CanvasView = { x: 0, y: 0, z: 0, zoom: 1, yaw: 0, pitch: 0, fov: 0 };
const crate: CanvasNode = {
  id: "c",
  type: "shape",
  shape: "rect",
  x: -50,
  y: -40,
  width: 100,
  height: 80,
  depth: 60,
};

/** What a skin draws the axes and the ink in. */
const look = {
  axes: { x: "rgb(220, 40, 40)", y: "rgb(20, 160, 70)", z: "rgb(10, 140, 180)" },
  ink: "rgb(20, 20, 20)",
};

/** A gizmo on `crate`, its stage camera aimed as the scene aims it for `top`. */
function gizmoOn(choice: GizmoChoice) {
  const scene = new Scene();
  const camera = new PerspectiveCamera();
  const pose = cameraPose(top, size);
  camera.position.set(pose.eye.x, -pose.eye.y, pose.eye.z);
  camera.up.set(pose.up.x, -pose.up.y, pose.up.z);
  camera.lookAt(new Vector3(0, 0, 0));
  camera.updateMatrixWorld();
  const layer = new GizmoLayer(scene, camera, look);
  layer.follow(top, size, true);
  layer.setTarget([crate], choice);
  scene.updateMatrixWorld(true);
  return layer;
}

/** A screen point `r` pixels from the pivot (the stage's centre) at `degrees` clockwise from +x. */
const around = (r: number, degrees: number) => ({
  x: size.width / 2 + r * Math.cos((degrees * Math.PI) / 180),
  y: size.height / 2 + r * Math.sin((degrees * Math.PI) / 180),
});

/** Whether `at` is in `box`, within a pixel. */
const inside = (at: { x: number; y: number }, box: ScreenRect) =>
  at.x >= box.left - 1 && at.x <= box.right + 1 && at.y >= box.top - 1 && at.y <= box.bottom + 1;

/** Every colour `scene`'s shown handles are drawn in, as `#rrggbb`. */
function handleColors(scene: Scene): Set<string> {
  const colors = new Set<string>();
  scene.traverseVisible((object) => {
    const { material } = object as Partial<Mesh>;
    if (material instanceof MeshBasicMaterial || material instanceof LineBasicMaterial) {
      if (material.visible) colors.add(`#${material.color.getHexString()}`);
    }
  });
  return colors;
}

test("the handles are drawn in the axes' own colours, and in a new look's when it changes", () => {
  const scene = new Scene();
  const camera = new PerspectiveCamera();
  const layer = new GizmoLayer(scene, camera, look);
  layer.setTarget([crate], { mode: "move", space: "global" });
  scene.updateMatrixWorld(true);
  const drawn = handleColors(scene);
  for (const ink of ["#dc2828", "#14a046", "#0a8cb4"]) expect(drawn).toContain(ink);
  for (const raw of ["#ff0000", "#00ff00", "#0000ff"]) expect(drawn).not.toContain(raw);
  layer.setLook({ ...look, axes: { ...look.axes, z: "rgb(120, 200, 240)" } });
  scene.updateMatrixWorld(true);
  expect(handleColors(scene)).toContain("#78c8f0");
  expect(handleColors(scene)).not.toContain("#0a8cb4");
});

describe("the gizmo bridge", () => {
  test("dragging the move arrow right moves the selection right, and up the page moves it -y", () => {
    const right = gizmoOn({ mode: "move", space: "global" });
    expect(right.press(top, size, around(60, 0))).toBe(true);
    const across = right.drag(top, size, around(110, 0));
    right.release();
    expect(across?.move.x).toBeCloseTo(50, 1);
    expect(across?.move.y).toBeCloseTo(0, 1);
    // The pivot is the crate's centre, halfway up it.
    expect(across?.pivot).toEqual({ x: 0, y: 0, z: 30 });

    const upward = gizmoOn({ mode: "move", space: "global" });
    // Up the screen is up the page: canvas -y, which is three's +y.
    expect(upward.press(top, size, around(60, 270))).toBe(true);
    const along = upward.drag(top, size, around(100, 270));
    upward.release();
    expect(along?.move.y).toBeCloseTo(-40, 1);
    expect(along?.move.x).toBeCloseTo(0, 1);
  });

  test("turning the ring clockwise on screen turns the selection +z, clockwise from the top", () => {
    const ring = gizmoOn({ mode: "rotate", space: "global" });
    // The ring about z faces the eye from the top: 75 px out (half the handles' 150 px span).
    expect(ring.press(top, size, around(75, 45))).toBe(true);
    const turned = ring.drag(top, size, around(75, 75));
    ring.release();
    expect(turned).not.toBeNull();
    if (turned === null) return;
    const angles = rotationOfMatrix(turned.turn);
    expect(angles.z).toBeCloseTo(30, 0);
    expect(Math.abs(angles.x) + Math.abs(angles.y)).toBeLessThan(0.5);
  });

  test("nothing selected, nothing to take hold of", () => {
    const layer = gizmoOn({ mode: "move", space: "global" });
    layer.setTarget([], { mode: "move", space: "global" });
    expect(layer.press(top, size, around(60, 0))).toBe(false);
  });

  test(
    "its reach holds every point where its picking finds a handle, in either lens and every mode",
    { timeout: SWEEP_BUDGET_MS },
    () => {
      const oblique = { ...presetView(top, "oblique"), fov: PERSPECTIVE_FOV };
      for (const view of [top, oblique]) {
        for (const mode of ["move", "rotate", "scale"] as const) {
          const layer = gizmoAt(view, { mode, space: "global" });
          const reach = layer.reach(view, size);
          expect(reach, mode).not.toBeNull();
          if (reach === null) continue;
          // A box round the handles, never the whole stage.
          expect((reach.right - reach.left) * (reach.bottom - reach.top)).toBeLessThan(
            (size.width * size.height) / 2,
          );
          // A point inside the reach cannot break it, so it is asked only until
          // some handle answers; every point outside it is asked.
          let answered = false;
          for (let x = 0; x <= size.width; x += 6) {
            for (let y = 0; y <= size.height; y += 6) {
              const within = inside({ x, y }, reach);
              if (within && answered) continue;
              if (!layer.hover(view, size, { x, y })) continue;
              answered = true;
              expect(within, `${mode} at ${x},${y}`).toBe(true);
            }
          }
          expect(answered, mode).toBe(true);
        }
      }
      // With nothing selected it shows no handles, and reaches nothing.
      const bare = gizmoAt(top, { mode: "move", space: "global" }, []);
      expect(bare.reach(top, size)).toBeNull();
    },
  );
});

/** A gizmo on `items` under `view`, its stage camera aimed as the scene aims it. */
function gizmoAt(view: CanvasView, choice: GizmoChoice, items: CanvasNode[] = [crate]) {
  const scene = new Scene();
  const camera = new PerspectiveCamera();
  const pose = cameraPose(view, size);
  camera.position.set(pose.eye.x, -pose.eye.y, pose.eye.z);
  camera.up.set(pose.up.x, -pose.up.y, pose.up.z);
  const target = new Vector3(pose.target.x, -pose.target.y, pose.target.z);
  camera.lookAt(target);
  camera.aspect = size.width / size.height;
  if (view.fov > 0) {
    camera.fov = view.fov;
    const distance = camera.position.distanceTo(target);
    camera.near = Math.max(1, distance * 0.02);
    camera.far = distance * 8 + 40_000;
    camera.updateProjectionMatrix();
  }
  camera.updateMatrixWorld();
  const layer = new GizmoLayer(scene, camera, look);
  layer.follow(view, size, view.fov === 0);
  layer.setTarget(items, choice);
  scene.updateMatrixWorld(true);
  return layer;
}
