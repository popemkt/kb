/**
 * Someone, as a shape in space: how far a point is from them, and from which
 * part. A tall slim body in a coat the wind has hold of, a scarf on it, and
 * hair. They face +x and their feet are on y = 0. How they stand, walk or sit
 * is worked out once (`posture`); the shape is one shader function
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
  fract,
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
  vec4,
} from "three/tsl";
import { TAU } from "../scene/math";
import type { F, V2, V3, V4 } from "./air";

/** What a part of them is. */
export const PART = { skin: 1, hair: 2, coat: 3, legs: 4, shoes: 5, scarf: 6 } as const;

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

const HEAD = 0.13;

/** How high their hips are as they stand, and sitting; and from there to the neck. */
const HIPS = { her: 0.86, him: 0.93, sat: 0.47 } as const;
const TRUNK = { her: 0.5, him: 0.52 } as const;
/** An ankle over the ground, with its foot flat on it. */
const ANKLE = 0.075;
/** How much of a stride a foot is down for. */
const DOWN = 0.62;

/** So far along a limb that hangs `angle` forward of straight down. */
const hung = (angle: F, by: number) => vec2(sin(angle), cos(angle).negate()).mul(by);

/** What someone is doing. */
export interface Doing {
  /** Where in their stride they are (a turn is two steps), and how far a whole one goes, in their own metres. */
  readonly step: F;
  readonly stride: F;
  readonly sit: F;
  /** 0 her, 1 him. */
  readonly him: F;
  /** Which way their head is turned from their body, toward the left. */
  readonly gaze: F;
  readonly time: F;
}

/** How they hold themselves, as `figure` takes it. */
export interface Posture {
  /** Each leg's knee and ankle, and each arm's elbow and wrist: how far forward and how high. */
  readonly legs: readonly [V4, V4];
  readonly arms: readonly [V4, V4];
  /** How far each foot is tipped onto its toes; how far the arms are drawn in; how far to one side the hips are. */
  readonly feet: V4;
  /** How high the hips and the neck are, how far they lean, and how far the legs reach ahead of them and behind. */
  readonly trunk: V4;
  /** Where the middle of the head is, which way it is turned, and how far it is bent. */
  readonly head: V4;
  /** How far they sit, who it is, how much they walk, and the time. */
  readonly who: V4;
}

/**
 * How someone holds themselves. A foot that is down stays where it is put,
 * comes off the ground over its ball and swings past the other; the knees go
 * where hip and ankle put them. The hips ride up over the standing leg and
 * lean to it, and each arm goes with the other side's leg, a little late.
 */
export function posture({ step: turn, stride, sit, him, gaze, time }: Doing): Posture {
  const walk = clamp(stride, 0, 1).toVar();
  const reach = stride.mul(DOWN / 2).toVar();
  const settling = sit.mul(sit.oneMinus()).mul(4).toVar();
  const breath = sin(time.mul(1.7).add(him.mul(2))).mul(0.5);
  const upright = mix(float(HIPS.her), HIPS.him, him).toVar();
  const hips = mix(
    upright.sub(walk.mul(0.03)).add(
      cos(turn.sub(0.31 * TAU).mul(2))
        .mul(walk)
        .mul(0.017),
    ),
    HIPS.sat,
    sit,
  ).toVar();
  const long = upright.sub(ANKLE).div(2).add(0.002);
  const lean = settling.mul(0.42).add(walk.mul(0.05)).sub(sit.mul(0.04)).toVar();
  const neck = hips
    .add(mix(TRUNK.her, TRUNK.him, him))
    .add(breath.mul(0.005))
    .toVar();
  const swayed = cos(turn.sub(0.31 * TAU))
    .mul(walk)
    .mul(0.02);

  const legOf = (ahead: number) => {
    const c = fract(turn.div(TAU).add(ahead)).toVar();
    const swung = clamp(c.sub(DOWN).div(1 - DOWN), 0, 1).toVar();
    // Down heel first, flat, then up onto the ball; through the air it comes level again.
    const tip = mix(
      smoothstep(0.34, DOWN, c)
        .mul(0.95)
        .sub(smoothstep(0.09, 0, c).mul(0.3)),
      float(-0.3),
      smoothstep(0, 0.85, swung),
    )
      .mul(walk)
      .toVar();
    const over = max(tip, 0).toVar();
    const down = reach.sub(stride.mul(min(c, DOWN))).toVar();
    // What tipping it over its ball does to the ankle.
    const ball = { x: 0.11, y: ANKLE } as const;
    const [cs, sn] = [cos(over).toVar(), sin(over).toVar()];
    const x = mix(down, reach, swung.mul(swung).mul(swung.mul(-2).add(3)))
      .add(float(ball.x).sub(cs.mul(ball.x)).add(sn.mul(ball.y)))
      .add(0.02);
    const y = sn
      .mul(ball.x)
      .add(cs.mul(ball.y))
      .add(sin(swung.mul(Math.PI)).mul(swung.mul(-0.55).add(1)).mul(walk).mul(0.075));
    const sat = ahead * 0.14 - 0.03;
    const idle = sin(time.mul(0.8))
      .mul(0.5)
      .add(0.5)
      .mul(him.oneMinus())
      .mul(ahead * 0.06);
    const ankle = mix(vec2(x, y), vec2(idle.add(0.5 - sat), ANKLE), sit).toVar();
    const from = vec2(0, hips);
    const away = ankle.sub(from).toVar();
    const far = length(away).max(0.05).toVar();
    const bent = sqrt(max(long.mul(long).sub(far.mul(far).mul(0.25)), 0));
    const knee = from.add(away.mul(0.5)).add(vec2(away.y.negate(), away.x).div(far).mul(bent));
    return { leg: vec4(knee, ankle).toVar(), tip };
  };
  const armOf = (ahead: number) => {
    const swing = cos(turn.add(ahead * TAU).sub(0.35))
      .mul(walk)
      .negate()
      .toVar();
    const shoulder = vec2(swing.mul(0.025).add(lean.mul(0.42)).sub(0.005), neck.sub(0.085)).toVar();
    // She stands with her hands together before her; his hang.
    const folded = walk.oneMinus().mul(him.oneMinus()).toVar();
    const upper = swing.mul(0.4).add(0.04).add(lean.mul(0.6)).toVar();
    const fore = upper.add(max(swing, 0).mul(0.45)).add(0.2).add(folded.mul(0.62));
    const elbow = shoulder.add(hung(upper, 0.245)).toVar();
    return mix(
      vec4(elbow, elbow.add(hung(fore, 0.225))),
      vec4(lean.mul(0.2).sub(0.01), neck.sub(0.3), float(0.29).sub(ahead * 0.08), hips.add(0.125)),
      sit,
    ).toVar();
  };

  const [near, off] = [legOf(0), legOf(0.5)];
  const drawn = max(walk.oneMinus().mul(him.oneMinus()).mul(0.86), sit.mul(0.82));
  return {
    legs: [near.leg, off.leg],
    arms: [armOf(0), armOf(0.5)],
    feet: vec4(near.tip, off.tip, drawn, swayed.add(breath.mul(0.004))).toVar(),
    trunk: vec4(hips, neck, lean, max(near.leg.x, off.leg.x)).toVar(),
    head: vec4(
      lean.mul(0.56).add(sit.mul(0.02)).add(0.025),
      neck.add(HEAD + 0.055),
      gaze,
      walk.mul(0.04).add(settling.mul(0.25)).add(sit.mul(0.05)),
    ).toVar(),
    who: vec4(sit, him, walk, time).toVar(),
  };
}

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
    leant,
    trunk,
    who,
    wind,
  }: {
    readonly p: V3;
    readonly leant: V3;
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
    neck,
    lean,
  }: {
    readonly p: V3;
    readonly armA: V4;
    readonly armB: V4;
    readonly feet: V4;
    readonly neck: F;
    readonly lean: F;
  },
) {
  for (const [s, arm] of [
    [1, armA],
    [-1, armB],
  ] as const) {
    const shoulder = vec3(lean.mul(0.42).sub(0.005), neck.sub(0.085), feet.w.add(0.135 * s));
    const elbow = vec3(arm.xy, feet.w.add(feet.z.mul(-0.015).add(0.178).mul(s))).toVar();
    const wrist = vec3(arm.zw, feet.w.add(feet.z.mul(-0.128).add(0.158).mul(s))).toVar();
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
    HEAD * 1.06,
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
          vec3(HEAD * x, HEAD * y, HEAD * z),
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
  ([p, legA, legB, armA, armB, feet, trunk, head, who, wind]: readonly [
    V3,
    V4,
    V4,
    V4,
    V4,
    V4,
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

    coat(put, { p, leant, trunk, who, wind });
    armed(put, { p, armA, armB, feet, neck, lean });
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
    { name: "trunk", type: "vec4" },
    { name: "head", type: "vec4" },
    { name: "who", type: "vec4" },
    { name: "wind", type: "vec2" },
  ],
});

/** Someone who holds themselves so, in that wind: how far a point is from them, and from which part. */
export const figure =
  ({ legs, arms, feet, trunk, head, who }: Posture, wind: V2) =>
  (p: V3): V2 =>
    shape(p, legs[0], legs[1], arms[0], arms[1], feet, trunk, head, who, wind);
