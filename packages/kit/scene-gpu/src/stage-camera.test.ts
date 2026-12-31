import { describe, expect, it } from "vitest";
import { Vector3, WebGLCoordinateSystem, WebGPUCoordinateSystem } from "three/webgpu";
import { StageCamera } from "./stage-camera";

describe("stage projection through renderer and size changes", () => {
  it.each([1, 360])("keeps the same span and focus at every depth for height %i", (height) => {
    const camera = new StageCamera({ kind: "orthographic", height }, 0.1, 400).clone();
    for (const aspect of [3, 1, 6]) {
      camera.aspect = aspect;
      camera.updateProjectionMatrix();
      for (const system of [WebGPUCoordinateSystem, WebGLCoordinateSystem] as const) {
        camera.coordinateSystem = system;
        camera.updateProjectionMatrix();
        for (const depth of [3, 4, 190]) {
          const corner = new Vector3((height * aspect) / 2, height / 2, -depth);
          const image = corner.clone().project(camera);
          expect(image.x).toBeCloseTo(1, 8);
          expect(image.y).toBeCloseTo(1, 8);
          expect(image.unproject(camera).distanceTo(corner)).toBeLessThan(1e-8);
        }
      }
    }
  });

  it("keeps perspective zoom and field of view for a perspective stage", () => {
    const camera = new StageCamera({ kind: "perspective", fov: 90 }, 0.1, 400);
    camera.zoom = 2;
    camera.updateProjectionMatrix();
    expect(new Vector3(0, 1, -2).project(camera).y).toBeCloseTo(1);
    expect(new Vector3(0, 1, -4).project(camera).y).toBeCloseTo(0.5);
  });
});
