/**
 * Someone, as a shape in space: how far a point is from them, and from which
 * part. A tall slim body in a coat the wind has hold of, a scarf on it, and
 * hair. They face +x and their feet are on y = 0. How they stand, walk or sit
 * is reckoned elsewhere (`posture.ts`); the shape is one shader function
 * (`setLayout`), called wherever a line of sight steps.
 */
import {
  Fn,
  abs,
  atan,
  clamp,
  cos,
  dot,
  float,
  length,
  max,
  min,
  mix,
  pow,
  select,
  sign,
  sin,
  smoothstep,
  sqrt,
  vec2,
  vec3,
} from "three/tsl";
import type { F, V2, V3, V4 } from "./air";
import { HEAD } from "./posture";

/** What a part of them is. */
export const PART = {
  skin: 1,
  hair: 2,
  coat: 3,
  legs: 4,
  shoes: 5,
  scarf: 6,
  case: 7,
  strap: 8,
} as const;

const smin = (a: F, b: F, k: number): F => {
  const h = max(float(k).sub(abs(a.sub(b))), 0).div(k);
  return min(a, b).sub(h.mul(h).mul(k).mul(0.25));
};
const smax = (a: F, b: F, k: number): F => smin(a.negate(), b.negate(), k).negate();

/** A limb from `a` to `b`, `wide.x` thick at one end and `wide.y` at the other. */
const limb = Fn(([p, a, b, wide]: readonly [V3, V3, V3, V2]) => {
  const ba = b.sub(a).toVar();
  const long = dot(ba, ba).toVar();
  const rr = wide.x.sub(wide.y).toVar();
  const a2 = long.sub(rr.mul(rr)).toVar();
  const il = float(1).div(long).toVar();
  const pa = p.sub(a).toVar();
  const y = dot(pa, ba).toVar();
  const z = y.sub(long).toVar();
  const q = pa.mul(long).sub(ba.mul(y)).toVar();
  const x2 = dot(q, q).toVar();
  const y2 = y.mul(y).mul(long).toVar();
  const z2 = z.mul(z).mul(long).toVar();
  const k = sign(rr).mul(rr).mul(rr).mul(x2).toVar();
  const end = sqrt(x2.add(z2)).mul(il).sub(wide.y);
  const start = sqrt(x2.add(y2)).mul(il).sub(wide.x);
  const side = sqrt(x2.mul(a2).mul(il)).add(y.mul(rr)).mul(il).sub(wide.x);
  return select(
    sign(z).mul(a2).mul(z2).greaterThan(k),
    end,
    select(sign(y).mul(a2).mul(y2).lessThan(k), start, side),
  );
}).setLayout({
  name: "laterLimb",
  type: "float",
  inputs: [
    { name: "p", type: "vec3" },
    { name: "a", type: "vec3" },
    { name: "b", type: "vec3" },
    { name: "wide", type: "vec2" },
  ],
});
const limbOf = (p: V3, a: V3, b: V3, from: number, to: number): F => limb(p, a, b, vec2(from, to));

const egg = (p: V3, r: readonly [number, number, number]): F => {
  const half = vec3(...r);
  const k = length(p.div(half)).toVar();
  return k.mul(k.sub(1)).div(max(length(p.div(half.mul(half))), 1e-4));
};

/** How someone holds themselves, as the shader has it from their rows (`almanac.ts`). */
export interface Held {
  /** Each leg's knee and ankle, and each arm's elbow and wrist: how far forward and how high. */
  readonly legs: readonly [V4, V4];
  readonly arms: readonly [V4, V4];
  /** How far each foot is tipped onto its toes, how far the near shoulder is ahead of the other, and how far to one side the hips are. */
  readonly feet: V4;
  /** How far each arm is drawn in. */
  readonly drawn: V2;
  /** How far all of them is ahead of an even pace. */
  readonly surge: F;
  /** How high the hips and the neck are, how far they lean, and how far the legs reach ahead of them. */
  readonly trunk: V4;
  /** Where the middle of the head is, which way it is turned, and how far it is bent. */
  readonly head: V4;
  /** How far they sit, who it is, how much they walk, and the time. */
  readonly who: V4;
  /** Where the middle of what they carry is, and whether they do. */
  readonly load: V4;
}

/** What is carried, by its half sizes. */
const CASE = [0.273, 0.182, 0.091] as const;

/** A point as the head has it: from its middle, its face toward +x. */
export const onHead = (p: V3, head: V4, aside: F): V3 => {
  const u = p.sub(vec3(head.x, head.y, aside)).toVar();
  const [cs, sn] = [cos(head.z), sin(head.z)];
  const level = vec3(u.x.mul(cs).add(u.z.mul(sn)), u.y, u.z.mul(cs).sub(u.x.mul(sn))).toVar();
  // Bent from the neck, not the middle.
  const [cb, sb] = [cos(head.w), sin(head.w)];
  const y = level.y.add(HEAD).toVar();
  return vec3(level.x.mul(cb).sub(y.mul(sb)), level.x.mul(sb).add(y.mul(cb)).sub(HEAD), level.z);
};

/** Take a part in, where it is the nearest yet. */
type Put = (d: F, part: number) => void;

/** Her legs or his, and the shoes on them. */
function legged(
  put: Put,
  {
    p,
    legA,
    legB,
    feet,
    h,
  }: { readonly p: V3; readonly legA: V4; readonly legB: V4; readonly feet: V4; readonly h: F },
) {
  for (const [s, leg, tip] of [
    [1, legA, feet.x],
    [-1, legB, feet.y],
  ] as const) {
    const hip = vec3(0, h, feet.w.add(0.06 * s));
    const knee = vec3(leg.xy, feet.w.mul(0.5).add(0.062 * s)).toVar();
    const ankle = vec3(leg.zw, 0.05 * s).toVar();
    put(min(limbOf(p, hip, knee, 0.078, 0.056), limbOf(p, knee, ankle, 0.056, 0.036)), PART.legs);
    const [cs, sn] = [cos(tip).toVar(), sin(tip).toVar()];
    const on = (x: number, y: number) =>
      ankle.add(vec3(cs.mul(x).add(sn.mul(y)), cs.mul(y).sub(sn.mul(x)), 0));
    put(limbOf(p, on(-0.02, -0.03), on(0.125, -0.043), 0.046, 0.032), PART.shoes);
  }
}

/** The coat, on the wind and over the knees. */
function coat(
  put: Put,
  {
    p,
    leant: upright,
    turned,
    trunk,
    who,
    wind,
  }: {
    readonly p: V3;
    readonly leant: V3;
    /** How far the near shoulder is ahead of the other. */
    readonly turned: F;
    readonly trunk: V4;
    readonly who: V4;
    readonly wind: V2;
  },
) {
  const [sit, him, walk, time] = [who.x, who.y, who.z, who.w];
  const [h, neck] = [trunk.x, trunk.y];
  // The coat: an A from the shoulders, its skirt on the wind and round the legs.
  const hem = mix(mix(h.sub(0.43), h.sub(0.2), him), h.sub(0.05), sit).toVar();
  const below = clamp(neck.sub(p.y).div(neck.sub(hem)), 0, 1).toVar();
  const loose = below.mul(below).mul(sit.mul(-0.7).add(1)).toVar();
  // The hips go against the shoulders, and the coat is wrung a little between them.
  const wrung = turned.mul(below.mul(-1.6).add(1)).toVar();
  const leant = vec3(
    upright.x.sub(upright.z.mul(wrung)),
    upright.y,
    upright.z.add(upright.x.mul(wrung)),
  ).toVar();
  const flap = sin(time.mul(3.1).add(p.y.mul(6)))
    .mul(0.25)
    .add(1)
    .toVar();
  // Skirts are carried by the knee that leads, and hang back from it.
  const led = loose.mul(walk).toVar();
  const blown = wind.mul(loose).mul(flap).mul(0.2).toVar();
  const q = vec3(
    leant.x
      .sub(blown.x)
      .sub(led.mul(trunk.w.sub(0.1)).mul(0.35))
      .div(led.mul(0.24).add(1)),
    leant.y,
    leant.z.sub(blown.y),
  ).toVar();
  const turn = atan(q.z, q.x).toVar();
  const flare = mix(0.135, 0.07, him).mul(sit.mul(-0.35).add(1));
  const round = pow(below, 1.4)
    .mul(flare)
    .add(0.115)
    .add(loose.mul(0.012).mul(sin(turn.mul(5).add(time.mul(1.3)))))
    .toVar();
  // Broad across the shoulders, slim from the side.
  const broad = mix(0.78, 0.95, below);
  const waist = clamp(abs(below.sub(0.5)).mul(2.6).oneMinus(), 0, 1).mul(0.018);
  const body = length(vec2(q.x, q.z.mul(broad)))
    .sub(round.sub(waist))
    .mul(0.72)
    .toVar();
  const slope = max(length(vec2(leant.x, leant.z.mul(0.72))).sub(0.05), 0).mul(0.62);
  body.assign(smax(body, p.y.sub(neck).add(slope), 0.05));
  body.assign(smax(body, hem.sub(p.y).sub(wind.x.mul(q.x).mul(0.12)), 0.015));
  const lap = min(
    limbOf(p, vec3(0, 0.5, 0.05), vec3(0.4, 0.5, 0.075), 0.12, 0.085),
    limbOf(p, vec3(0, 0.5, -0.05), vec3(0.4, 0.5, -0.075), 0.12, 0.085),
  );
  const drape = limbOf(p, vec3(0.37, 0.49, 0), vec3(0.43, 0.32, 0), 0.1, 0.115);
  const seated = smin(lap, mix(drape, lap, him), 0.07);
  // It comes to lie over the knees only as they get there.
  body.assign(smin(body, seated.add(smoothstep(1, 0.72, sit).mul(0.3)), 0.07));
  put(body, PART.coat);
}

/** Their arms, and the hands at the ends of them. */
function armed(
  put: Put,
  {
    p,
    armA,
    armB,
    feet,
    drawn,
    neck,
    lean,
  }: {
    readonly p: V3;
    readonly armA: V4;
    readonly armB: V4;
    readonly feet: V4;
    readonly drawn: V2;
    readonly neck: F;
    readonly lean: F;
  },
) {
  for (const [s, arm, close] of [
    [1, armA, drawn.x],
    [-1, armB, drawn.y],
  ] as const) {
    const shoulder = vec3(
      lean
        .mul(0.42)
        .sub(0.005)
        .add(feet.z.mul(0.135 * s)),
      neck.sub(0.085),
      feet.w.add(0.135 * s),
    );
    const elbow = vec3(arm.xy, feet.w.add(close.mul(-0.015).add(0.178).mul(s))).toVar();
    const wrist = vec3(arm.zw, feet.w.add(close.mul(-0.128).add(0.158).mul(s))).toVar();
    put(
      smin(limbOf(p, shoulder, elbow, 0.058, 0.048), limbOf(p, elbow, wrist, 0.049, 0.046), 0.02),
      PART.coat,
    );
    const hand = wrist.sub(elbow).normalize().mul(0.055);
    put(length(p.sub(wrist).sub(hand)).sub(0.034), PART.skin);
  }
}

/** The neck, and the face on it. */
function neckAndFace(
  put: Put,
  {
    p,
    u,
    feet,
    head,
    neck,
    lean,
  }: {
    readonly p: V3;
    readonly u: V3;
    readonly feet: V4;
    readonly head: V4;
    readonly neck: F;
    readonly lean: F;
  },
) {
  put(
    limbOf(
      p,
      vec3(lean.mul(0.48), neck.sub(0.04), feet.w),
      vec3(head.x, head.y, feet.w),
      0.042,
      0.044,
    ),
    PART.skin,
  );
  // A skull, and a small chin well forward of it.
  const face = smin(
    egg(u.sub(vec3(-0.004, 0.012, 0)), [HEAD * 0.98, HEAD * 0.98, HEAD * 0.88]),
    limbOf(
      u,
      vec3(HEAD * 0.25, -HEAD * 0.2, 0),
      vec3(HEAD * 0.5, -HEAD * 0.82, 0),
      HEAD * 0.6,
      HEAD * 0.2,
    ),
    HEAD * 0.45,
  );
  put(face, PART.skin);
}

/** Their hair, hers long and on the wind. */
function hair(
  put: Put,
  {
    u,
    head,
    him,
    time,
    wind,
  }: { readonly u: V3; readonly head: V4; readonly him: F; readonly time: F; readonly wind: V2 },
) {
  // Hair: a shell cut away from the face, its fringe, and what falls behind.
  const cap = egg(u.sub(vec3(-HEAD * 0.12, HEAD * 0.12, 0)), [
    HEAD * 1.16,
    HEAD * 1.12,
    HEAD * 1.08,
  ]).toVar();
  // Cut back far enough that from the side there is still a face.
  const open = length(u.sub(vec3(HEAD * 1.02, -HEAD * 0.5, 0)).mul(vec3(1, 0.84, 0.8))).sub(
    him.mul(HEAD * 0.1).add(HEAD * 1.06),
  );
  cap.assign(smax(cap, open.negate(), HEAD * 0.12));
  for (const [z, x, y] of [
    [0.55, 0.9, 0.06],
    [0.06, 1.04, 0.2],
    [-0.42, 0.96, 0.02],
  ] as const) {
    cap.assign(
      smin(
        cap,
        limbOf(
          u,
          vec3(HEAD * 0.56, HEAD * 0.78, HEAD * z * 0.5),
          // His is cut short of his eyes.
          vec3(him.mul(-HEAD * 0.1).add(HEAD * x), him.mul(HEAD * 0.42).add(HEAD * y), HEAD * z),
          HEAD * 0.32,
          HEAD * 0.05,
        ),
        HEAD * 0.12,
      ),
    );
  }
  const fall = clamp(u.y.negate().div(0.5), 0, 1).toVar();
  const waving = sin(time.mul(2.6).add(u.y.mul(11)))
    .mul(0.03)
    .mul(fall)
    .toVar();
  const [cs, sn] = [cos(head.z), sin(head.z)];
  const drawn = fall.mul(fall).mul(0.3).toVar();
  const streaming = vec3(
    u.x.sub(wind.x.mul(cs).add(wind.y.mul(sn)).mul(drawn)).sub(waving),
    u.y,
    u.z.sub(wind.y.mul(cs).sub(wind.x.mul(sn)).mul(drawn)).mul(0.74),
  );
  const long = smin(
    limbOf(
      streaming,
      vec3(-HEAD * 0.4, HEAD * 0.15, 0),
      vec3(-HEAD * 0.66, -0.47, 0),
      HEAD * 0.84,
      0.018,
    ),
    limbOf(
      streaming,
      vec3(-HEAD * 0.1, -HEAD * 0.1, HEAD * 0.5),
      vec3(HEAD * 0.1, -0.27, HEAD * 0.66),
      HEAD * 0.3,
      0.01,
    ),
    0.02,
  );
  const tuft = limbOf(
    u,
    vec3(-HEAD * 0.2, HEAD * 0.86, 0),
    vec3(-HEAD * 1.0, HEAD * 1.06, HEAD * 0.15),
    HEAD * 0.42,
    HEAD * 0.06,
  );
  const short = smax(smin(cap, tuft, HEAD * 0.25), u.y.add(HEAD * 0.66).negate(), HEAD * 0.1);
  cap.assign(mix(smin(cap, long, HEAD * 0.22), short, him));
  put(cap, PART.hair);
}

/** The scarf round their neck. */
function scarf(
  put: Put,
  {
    p,
    leant,
    feet,
    neck,
    lean,
    who,
    wind,
  }: {
    readonly p: V3;
    readonly leant: V3;
    readonly feet: V4;
    readonly neck: F;
    readonly lean: F;
    readonly who: V4;
    readonly wind: V2;
  },
) {
  const [sit, him, time] = [who.x, who.y, who.w];
  // The scarf: twice round, and one end on the wind.
  const collar = vec2(lean.mul(0.5).add(0.012), feet.w).toVar();
  const tilt = p.y.sub(neck).sub(0.02).sub(leant.x.mul(0.25)).toVar();
  const wound = length(vec2(length(p.xz.sub(collar)).sub(0.072), tilt.mul(0.82)))
    .sub(mix(0.047, 0.04, him))
    .toVar();
  const ends = mix(1, 0.55, him).mul(sit.mul(-0.25).add(1)).toVar();
  let from: V3 = vec3(
    collar.x.add(wind.x.mul(0.05)),
    neck.add(0.02),
    collar.y.add(wind.y.mul(0.05)).add(0.03),
  ).toVar();
  const tail = float(1e3).toVar();
  // A band, not a rope: flat against the wind.
  const flatly = vec3(1, 0.66, 1);
  for (let i = 0; i < 5; i++) {
    const wave = sin(time.mul(3.4).sub(i * 0.95)).toVar();
    const to = from
      .add(
        vec3(
          wind.x.mul(0.135 - i * 0.012),
          wave.mul(0.012 * i).sub(0.03 + i * 0.014),
          wind.y.mul(0.13).add(wave.mul(0.012 * i)),
        ).mul(ends),
      )
      .toVar();
    // Only joined where they meet: blended, every joint of it would swell.
    tail.assign(
      min(
        tail,
        limbOf(
          p.mul(flatly),
          from.mul(flatly),
          to.mul(flatly),
          0.027 + i * 0.003,
          0.03 + i * 0.003,
        ),
      ),
    );
    from = to;
  }
  wound.assign(smin(wound, tail, 0.03));
  put(wound, PART.scarf);
}

/**
 * How far `p` is from someone who holds themselves so (`Posture`), and which
 * part is nearest. `wind`: where it blows to along the deck in their own axes.
 */
const shape = Fn(
  ([p, legA, legB, armA, armB, feet, drawn, trunk, head, who, wind]: readonly [
    V3,
    V4,
    V4,
    V4,
    V4,
    V4,
    V2,
    V4,
    V4,
    V4,
    V2,
  ]) => {
    const [him, time] = [who.y, who.w];
    const [h, neck, lean] = [trunk.x, trunk.y, trunk.z];
    const near = vec2(1e3, 0).toVar();
    const put: Put = (d, part) => {
      const here = d.toVar();
      near.assign(select(here.lessThan(near.x), vec2(here, part), near));
    };

    legged(put, { p, legA, legB, feet, h });

    // The trunk leans from the hips and sways with them; the head stays over the line they walk.
    const leant = vec3(p.x.sub(max(p.y.sub(h), 0).mul(lean)), p.y, p.z.sub(feet.w)).toVar();

    coat(put, { p, leant, turned: feet.z, trunk, who, wind });
    armed(put, { p, armA, armB, feet, drawn, neck, lean });
    const u = onHead(p, head, feet.w).toVar();
    neckAndFace(put, { p, u, feet, head, neck, lean });
    hair(put, { u, head, him, time, wind });
    scarf(put, { p, leant, feet, neck, lean, who, wind });
    return near;
  },
).setLayout({
  name: "laterFigure",
  type: "vec2",
  inputs: [
    { name: "p", type: "vec3" },
    { name: "legA", type: "vec4" },
    { name: "legB", type: "vec4" },
    { name: "armA", type: "vec4" },
    { name: "armB", type: "vec4" },
    { name: "feet", type: "vec4" },
    { name: "drawn", type: "vec2" },
    { name: "trunk", type: "vec4" },
    { name: "head", type: "vec4" },
    { name: "who", type: "vec4" },
    { name: "wind", type: "vec2" },
  ],
});

/** How far a point is from what they carry, and from which part of it: a case, strapped round, with a hoop to hold. */
const carried = (p: V3, { xyz, w }: V4): V2 => {
  const q = p.sub(xyz).toVar();
  const out = abs(q)
    .sub(vec3(...CASE))
    .toVar();
  const box = length(max(out, vec3(0, 0, 0)))
    .add(min(max(out.x, max(out.y, out.z)), 0))
    .sub(0.008);
  const hoop = length(vec2(length(vec2(q.x, q.y.sub(CASE[1]))).sub(0.085), q.z)).sub(0.015);
  const part = select(abs(q.x).lessThan(0.042).or(hoop.lessThan(box)), PART.strap, PART.case);
  return vec2(min(box, hoop).add(w.oneMinus().mul(1e3)), part);
};

/** Someone who holds themselves so, in that wind: how far a point is from them, and from which part. */
export const figure =
  ({ legs, arms, feet, drawn, trunk, head, who, load }: Held, wind: V2) =>
  (p: V3): V2 => {
    const body = shape(
      p,
      legs[0],
      legs[1],
      arms[0],
      arms[1],
      feet,
      drawn,
      trunk,
      head,
      who,
      wind,
    ).toVar();
    const held = carried(p, load).toVar();
    return select(held.x.lessThan(body.x), held, body);
  };
