import { int, mix, attribute, vec2, vec3, vec4, vertexStage, uniformArray } from "three/tsl";
import type { Light } from "./dye";

/** A held assembly shares one rigid transform, from its eye to the last
 * crossing. Per-frame uploads consist of its joint matrices alone. */
export function binding(u: Light) {
  const matrices = uniformArray<"mat4">(u.matrices, "mat4");
  // A whole knot has an integer address. Between two links of a
  // flexible cord, skin both the centre and its tangent to both frames.
  const index = attribute("joint", "float");
  const left = matrices.element(int(index.floor()));
  const right = matrices.element(int(index.ceil()));
  const weight = index.fract();
  const rest = vec4(attribute("position", "vec3"), 1);
  const axis = vec4(attribute("along", "vec3"), 0);
  const center = mix(left.mul(rest), right.mul(rest), weight).xyz;
  const direction = mix(left.mul(axis), right.mul(axis), weight).xy;
  const normal = vec2(direction.y.negate(), direction.x).div(direction.length().max(0.0001));
  const offset = attribute("yarn", "vec4").x;
  const point = center.xy.mul(u.spread).add(normal.mul(offset)).add(u.hook);
  return {
    position: vec3(point.x, point.y.negate().add(180), center.z.add(attribute("relief", "float"))),
    key: vertexStage(normal.dot(vec2(-0.93, -0.37))),
  };
}
