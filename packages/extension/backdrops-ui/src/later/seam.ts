/**
 * Where two hours meet in a thing. A ring may stand across anything: the
 * deck, the train, a hand on the rail. What it cuts is not cut: near the
 * ring's plane a thing lets go of itself, its boards lift off one another and
 * the rest comes apart in flakes lit at their edges by the hour they are
 * bound for, and it is whole again a step to either side. All of it is read
 * from where the rings stand now, so it follows a ring that is turned.
 */
import { Mesh, MeshBasicNodeMaterial, PlaneGeometry } from "three/webgpu";
import {
  Discard,
  Fn,
  If,
  Loop,
  abs,
  cameraPosition,
  cos,
  exp,
  float,
  floor,
  fract,
  instanceIndex,
  int,
  length,
  max,
  mix,
  positionGeometry,
  positionWorld,
  sign,
  sin,
  smoothstep,
  sqrt,
  step,
  varying,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import { hash } from "../gpu/noise";
import type { Show } from "../open-sky/easel";
import type { OpenSky } from "../open-sky/open-sky";
import { GATE, ringsTo, type F, type Later, type V3 } from "./air";
import { STATION } from "./plan";

/** How far a thing lets go to either side of a ring's plane: so much, and so much more for every metre of its radius. */
const reachOf = (radius: F): F => radius.mul(0.06).add(0.42);

/**
 * How near a point is to where hours meet: 1 in a ring's plane inside it,
 * and, as the second, 1 where the ring's own band goes through.
 */
const meeting = (u: Later, at: V3) =>
  Fn(() => {
    const most = vec2(0, 0).toVar();
    const among = ringsTo(at.z).toVar();
    Loop({ start: int(0), end: among, type: "int", condition: "<" }, ({ i }) => {
      const middle = u.middle.element(i).toVar();
      const way = u.face.element(i).toVar();
      const from = at.sub(middle.xyz).toVar();
      const off = from.dot(way.xyz).toVar();
      const reach = reachOf(middle.w).toVar();
      If(abs(off).lessThan(reach.mul(3)), () => {
        const out = sqrt(max(from.dot(from).sub(off.mul(off)), 0)).toVar();
        const near = exp(off.div(reach).pow(2).negate()).toVar();
        const band = out.sub(middle.w.add(way.w.mul(0.5))).div(way.w.add(0.16));
        most.assign(
          max(
            most,
            vec2(
              near.mul(smoothstep(middle.w.mul(1.03), middle.w.mul(0.97), out)),
              near.mul(exp(band.mul(band).negate())),
            ),
          ),
        );
      });
    });
    return most;
  })();

/** A piece that may let go: where its point goes, `from` its own middle, and how whatever it is turned with is turned. */
export function letGo(u: Later, middle: V3, pivot: V3) {
  const met = meeting(u, middle).toVar();
  const much = max(met.x, met.y).sqrt().toVar();
  const draw = vec3(
    hash(pivot.xz.mul(3.1)),
    hash(pivot.zx.mul(5.3).add(7)),
    hash(pivot.xz.mul(1.7).add(19)),
  ).toVar();
  const drifting = sin(u.time.mul(draw.x.mul(0.6).add(0.5)).add(draw.z.mul(6.3)));
  const lean = draw
    .sub(0.5)
    .mul(much.mul(much))
    .mul(vec3(1.5, 0, 1.9))
    .mul(drifting.mul(0.3).add(1))
    .toVar();
  const turned = (v: V3): V3 => {
    const [cz, sz] = [cos(lean.z), sin(lean.z)];
    const [cx, sx] = [cos(lean.x), sin(lean.x)];
    const w = vec3(v.x.mul(cz).sub(v.y.mul(sz)), v.x.mul(sz).add(v.y.mul(cz)), v.z);
    return vec3(w.x, w.y.mul(cx).sub(w.z.mul(sx)), w.y.mul(sx).add(w.z.mul(cx)));
  };
  return {
    much,
    turned,
    /** How far it has drifted, and how much smaller it is. */
    drift: vec3(
      draw.x.sub(0.5).mul(0.3),
      draw.y.mul(0.8).sub(0.14).add(drifting.mul(0.07)),
      draw.z.sub(0.5).mul(0.3),
    ).mul(much.mul(much)),
    size: much.mul(much).mul(-0.42).add(1),
  };
}

/** How wide a flake is, in metres. */
const FLAKE = 0.13;

/** What becomes of a thing there: it is set in flakes, each of which shrinks away the nearer it is. Whether a point of it is gone, and how bright its edge burns. */
export function flaked(u: Later, at: V3, pixel: F): { readonly gone: F; readonly burning: F } {
  const met = meeting(u, at).toVar();
  const hole = met.x.mul(0.8).add(met.y.mul(1.3)).toVar();
  const q = vec2(at.x.add(at.z.mul(0.62)), at.y.add(at.z.mul(0.38)).sub(u.time.mul(0.03))).div(
    FLAKE,
  );
  const cell = vec2(q.x.add(q.y), q.x.sub(q.y)).mul(Math.SQRT1_2).toVar();
  const draw = hash(floor(cell)).toVar();
  const off = abs(fract(cell).sub(0.5)).toVar();
  const size = float(1.3)
    .sub(hole.mul(draw.mul(0.9).add(1)))
    .mul(0.5);
  const left = size.sub(max(off.x, off.y)).toVar();
  const much = smoothstep(0.1, 0.35, hole).toVar();
  // Farther off than its flakes can be seen, it is only the light of it.
  const told = smoothstep(0.1, 0.045, pixel);
  return {
    gone: step(left, 0).mul(step(0.08, hole)).mul(told),
    burning: smoothstep(0.13, 0.03, left)
      .mul(much)
      .mul(told)
      .add(met.x.mul(met.x).mul(told.oneMinus())),
  };
}

/** The light of a place where hours meet: that of the hour beyond, nearly white. */
export const meetingLight = (sky: OpenSky, hour: F): V3 =>
  mix(sky.day.at("sunlight", hour), vec3(1, 1, 1), 0.45).mul(1.35);

const SPARKS = 110;

/** What rises from the boards where the ring goes through them: sparks, each a flake on its way to the next hour. */
export function sparks(u: Later, sky: OpenSky, show: Show): Mesh {
  const n = float(instanceIndex);
  const draw = (at: number): F => hash(vec2(n.mul(1.37).add(at), at * 3.1 + 1));
  const middle = u.middle.element(GATE);
  const way = u.face.element(GATE);
  const level = vec3(way.z, 0, way.x.negate()).normalize();
  const age = fract(u.time.mul(draw(1).mul(0.1).add(0.07)).add(draw(2))).toVar();
  const along = draw(3).mul(2).sub(1).mul(middle.w.mul(0.86));
  const wander = sin(u.time.mul(0.7).add(draw(4).mul(6.3))).mul(0.12);
  const foot = vec3(middle.x, STATION.deck - 0.2, middle.z)
    .add(level.mul(along))
    .add(way.xyz.mul(draw(5).sub(0.5).mul(0.7).add(wander)));
  const at = foot.add(vec3(0, age.mul(draw(6).mul(1.9).add(0.5)), 0)).toVar();
  const on = step(abs(at.z.sub(STATION.z)), STATION.deep).mul(
    smoothstep(0, 0.12, age).mul(smoothstep(1, 0.45, age)),
  );
  const far = length(at.sub(cameraPosition));
  const size = max(draw(7).mul(0.035).add(0.012), u.pixel.mul(far).mul(0.9)).mul(
    age.mul(-0.5).add(1),
  );
  const towards = cameraPosition.sub(at).normalize().toVar();
  const right = vec3(towards.z, 0, towards.x.negate()).normalize();
  const material = new MeshBasicNodeMaterial({ transparent: true });
  material.fog = false;
  material.depthWrite = false;
  material.positionNode = at.add(
    right
      .mul(positionGeometry.x)
      .add(vec3(0, 1, 0).mul(positionGeometry.y))
      .mul(size)
      .mul(3.2)
      .mul(step(0.01, on)),
  );
  const own = varying(vec3(positionGeometry.xy, on));
  const side = varying(sign(cameraPosition.sub(middle.xyz).dot(way.xyz)));
  material.colorNode = Fn(() => {
    Discard(positionWorld.y.lessThan(0));
    const off = length(own.xy).mul(2).toVar();
    const core = smoothstep(0.34, 0.26, off);
    const halo = exp(off.mul(off).mul(-5)).mul(0.4);
    const hour = u.hour.add(side.mul(u.across.element(GATE).x));
    const ink = mix(meetingLight(sky, hour), vec3(1.2, 1.15, 1), core);
    return vec4(show(ink).rgb, max(core, halo).mul(own.z));
  })();
  const mesh = new Mesh(new PlaneGeometry(1, 1), material);
  mesh.frustumCulled = false;
  mesh.count = SPARKS;
  mesh.renderOrder = 3;
  return mesh;
}
