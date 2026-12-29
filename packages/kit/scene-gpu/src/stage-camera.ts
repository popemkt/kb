import { PerspectiveCamera } from "three/webgpu";
import type { Projection } from "./stage";

/**
 * Keep the stage's projection on the camera. Three can rebuild the matrix
 * independently of a resize, notably on the first WebGPU draw when it
 * switches clip coordinates. Its perspective constructor also calls
 * updateProjectionMatrix before the stage's height has been set.
 */
export class StageCamera extends PerspectiveCamera {
  private frameHeight: number | undefined;

  constructor(projection: Projection = { kind: "perspective", fov: 50 }, near = 0.1, far = 400) {
    super(projection.kind === "perspective" ? projection.fov : 50, 1, near, far);
    if (projection.kind === "orthographic") {
      this.frameHeight = projection.height;
      this.updateProjectionMatrix();
    }
  }

  override copy(source: PerspectiveCamera, recursive?: boolean) {
    this.frameHeight = source instanceof StageCamera ? source.frameHeight : undefined;
    return super.copy(source, recursive);
  }

  override updateProjectionMatrix() {
    if (this.frameHeight === undefined) {
      super.updateProjectionMatrix();
      return;
    }
    const h = this.frameHeight / 2;
    const w = h * this.aspect;
    this.projectionMatrix.makeOrthographic(
      -w,
      w,
      h,
      -h,
      this.near,
      this.far,
      this.coordinateSystem,
      this.reversedDepth,
    );
    this.projectionMatrixInverse.copy(this.projectionMatrix).invert();
  }
}
