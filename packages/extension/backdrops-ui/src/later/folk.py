"""The people of Later and their cat, moulded and rigged:

    blender -b -P folk.py -- <out-dir> [preview] [her|him|child|keeper|cat]

writes folk.glb there, and with `preview` pictures of them. Measures are their
own metres: x ahead, y up, z to the near side, feet on y = 0. They stand with
their arms hanging, their joints where `posture.ts` has them. What a point is
made of, how open it lies and how loose it hangs goes with it as `_STUFF`.
"""

import bmesh, bpy, math, sys, random
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

ARGS = sys.argv[sys.argv.index("--") + 1 :]
OUT = ARGS[0]
TAU = math.tau

PART = dict(
    skin=1,
    hair=2,
    coat=3,
    legs=4,
    shoes=5,
    scarf=6,
    case=7,
    strap=8,
    trim=9,
    sole=10,
    metal=11,
    fur=12,
    pale=13,
    nose=14,
    eye=15,
    toy=16,
    lamp=17,
)
JOINTS = (
    "hips",
    "chest",
    "head",
    "thighN",
    "shinN",
    "footN",
    "thighF",
    "shinF",
    "footF",
    "upperN",
    "foreN",
    "upperF",
    "foreF",
    "load",
    "tail",
    "frontN",
    "frontF",
    "backN",
    "backF",
)
JOINT = {name: i for i, name in enumerate(JOINTS)}
PARENT = dict(
    chest="hips",
    head="chest",
    thighN="hips",
    shinN="thighN",
    footN="shinN",
    thighF="hips",
    shinF="thighF",
    footF="shinF",
    upperN="chest",
    foreN="upperN",
    upperF="chest",
    foreF="upperF",
    tail="chest",
    frontN="hips",
    frontF="hips",
    backN="hips",
    backF="hips",
)


def smooth(a, b, x):
    """0 at `a`, 1 at `b`, either way round."""
    t = min(max((x - a) / (b - a), 0), 1)
    return t * t * (3 - 2 * t)


def lerp(a, b, t):
    return a + (b - a) * t


def table(rows, y):
    """Catmull-Rom through rows keyed by their first column, falling or rising."""
    rows = sorted(rows)
    if y <= rows[0][0]:
        return rows[0][1:]
    if y >= rows[-1][0]:
        return rows[-1][1:]
    i = next(k for k in range(len(rows) - 1) if rows[k + 1][0] >= y)
    p1, p2 = rows[i], rows[i + 1]
    p0, p3 = rows[max(i - 1, 0)], rows[min(i + 2, len(rows) - 1)]
    t = (y - p1[0]) / (p2[0] - p1[0])
    out = []
    for k in range(1, len(p1)):
        m1 = (p2[k] - p0[k]) / max(p2[0] - p0[0], 1e-6) * (p2[0] - p1[0])
        m2 = (p3[k] - p1[k]) / max(p3[0] - p1[0], 1e-6) * (p2[0] - p1[0])
        t2, t3 = t * t, t * t * t
        out.append(
            (2 * t3 - 3 * t2 + 1) * p1[k]
            + (t3 - 2 * t2 + t) * m1
            + (-2 * t3 + 3 * t2) * p2[k]
            + (t3 - t2) * m2
        )
    return tuple(out)


class Mould:
    def __init__(self):
        self.v, self.f, self.joint, self.stuff = [], [], [], []

    def add(self, p, joint, part, loose=0.0):
        self.v.append(tuple(p))
        self.joint.append(joint)
        self.stuff.append([PART[part], 1.0, loose])
        return len(self.v) - 1

    def skin(self, rows, part, joint, loose=None, wrap=True, caps=(True, True), flip=False):
        """Rows of points, each as long as the next. `joint` and `loose` are asked by point, row and column."""
        idx = [
            [self.add(p, joint(p, i, k), part, loose(p, i, k) if loose else 0.0) for k, p in enumerate(row)]
            for i, row in enumerate(rows)
        ]
        n = len(rows[0])
        for i in range(len(rows) - 1):
            for k in range(n if wrap else n - 1):
                q = (idx[i][k], idx[i][(k + 1) % n], idx[i + 1][(k + 1) % n], idx[i + 1][k])
                self.f.append(q[::-1] if flip else q)
        for end, row in ((0, 0), (1, -1)):
            if caps[end] and wrap:
                c = np.mean(np.array(rows[row]), axis=0)
                m = self.add(
                    c,
                    joint(c, row if row == 0 else len(rows) - 1, 0),
                    part,
                    loose(c, row if row == 0 else len(rows) - 1, 0) if loose else 0.0,
                )
                for k in range(n):
                    t = (m, idx[row][(k + 1) % n], idx[row][k])
                    self.f.append(t if (end == 0) != flip else t[::-1])
        return idx


def only(name):
    return lambda *_: {name: 1.0}


def ring(c, ax, az, n=24, power=2.0, start=0.0):
    """A level ring about `c`: half depths ahead and behind, half width, squarer the higher `power`."""
    pts = []
    for k in range(n):
        t = start + k / n * TAU
        cs, sn = math.cos(t), math.sin(t)
        e = 2 / power
        x = math.copysign(abs(cs) ** e, cs)
        z = math.copysign(abs(sn) ** e, sn)
        a = ax[0] if cs >= 0 else ax[1]
        pts.append((c[0] + a * x, c[1], c[2] + az * z))
    return pts


def tube(path, radii, n=14, flat=1.0, up=(0, 0, 1), closed=False):
    """Rings about a path, square to it. `flat` is how thick it is against how wide, `up` what its width lies along."""
    P = [np.array(p, float) for p in path]
    rows = []
    for i, p in enumerate(P):
        last = len(P) - 1
        d = P[(i + 1) % last] - P[(i - 1) % last] if closed else P[min(i + 1, last)] - P[max(i - 1, 0)]
        d /= np.linalg.norm(d) + 1e-9
        u = np.array(up(i) if callable(up) else up, float)
        u = u - d * u.dot(d)
        u /= np.linalg.norm(u) + 1e-9
        w = np.cross(d, u)
        r = radii[i] if not np.isscalar(radii[i]) else (radii[i], radii[i] * flat)
        rows.append(
            [
                tuple(p + u * r[0] * math.cos(t) + w * r[1] * math.sin(t))
                for t in (k / n * TAU for k in range(n))
            ]
        )
    return rows


def curve(pts, n):
    """A smooth line through points."""
    P = [np.array(p, float) for p in pts]
    out = []
    for i in range(n):
        s = i / (n - 1) * (len(P) - 1)
        k = min(int(s), len(P) - 2)
        t = s - k
        p0, p1, p2, p3 = P[max(k - 1, 0)], P[k], P[k + 1], P[min(k + 2, len(P) - 1)]
        out.append(
            0.5
            * (
                (2 * p1)
                + (-p0 + p2) * t
                + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t
                + (-p0 + 3 * p1 - 3 * p2 + p3) * t**3
            )
        )
    return out


# ------------------------------------------------------------------ what sets them apart
# `like` is whose cut they have, hers or his; `large` how much larger a head is than theirs, as a child's is.
HER = dict(name="her", like="her", hips=0.86, trunk=0.5, large=1.0)
HIM = dict(name="him", like="him", hips=0.93, trunk=0.52, large=1.0)
CHILD = dict(name="child", like="her", hips=0.86, trunk=0.5, large=1.3)
KEEPER = dict(name="keeper", like="him", hips=0.93, trunk=0.52, large=1.0)
FOLK = (HER, HIM, CHILD, KEEPER)
for who in FOLK:
    who["neck"] = who["hips"] + who["trunk"]
    who["face"] = (0.025, who["neck"] + 0.185, 0.0)

# ------------------------------------------------------------------ head
#        y      ahead  behind  wide   square
SKULL = {
    "her": [
        (0.128, 0.004, 0.02, 0.006, 2.0),
        (0.122, 0.040, 0.056, 0.046, 2.0),
        (0.105, 0.072, 0.088, 0.076, 2.05),
        (0.075, 0.094, 0.110, 0.096, 2.1),
        (0.040, 0.103, 0.120, 0.104, 2.15),
        (0.008, 0.1035, 0.120, 0.106, 2.2),
        (-0.020, 0.0985, 0.113, 0.1045, 2.3),
        (-0.045, 0.0985, 0.098, 0.099, 2.3),
        (-0.068, 0.0975, 0.076, 0.088, 2.2),
        (-0.090, 0.0940, 0.050, 0.071, 2.05),
        (-0.108, 0.0890, 0.024, 0.050, 1.95),
        (-0.121, 0.0810, -0.004, 0.030, 1.9),
        (-0.128, 0.0640, -0.030, 0.012, 2.0),
    ],
    "him": [
        (0.130, 0.004, 0.02, 0.006, 2.0),
        (0.124, 0.040, 0.056, 0.046, 2.0),
        (0.106, 0.073, 0.090, 0.077, 2.05),
        (0.075, 0.096, 0.112, 0.096, 2.1),
        (0.040, 0.105, 0.121, 0.103, 2.15),
        (0.008, 0.1055, 0.121, 0.105, 2.2),
        (-0.020, 0.0995, 0.114, 0.1035, 2.35),
        (-0.048, 0.1005, 0.099, 0.098, 2.35),
        (-0.074, 0.1000, 0.077, 0.089, 2.3),
        (-0.098, 0.0985, 0.050, 0.075, 2.2),
        (-0.118, 0.0955, 0.022, 0.056, 2.1),
        (-0.132, 0.0880, -0.006, 0.036, 2.0),
        (-0.139, 0.0700, -0.030, 0.015, 2.0),
    ],
}


def skull_at(who, y, t, out=0.0):
    f, b, w, sq = table(SKULL[who["like"]], y)
    cs, sn = math.cos(t), math.sin(t)
    e = 2 / sq
    x = math.copysign(abs(cs) ** e, cs) * ((f if cs >= 0 else b) + out)
    z = math.copysign(abs(sn) ** e, sn) * (w + out)
    return x, y, z


def head(m, who):
    X, Y, Z = who["face"]
    ys = [s[0] for s in SKULL[who["like"]]]
    top, low = max(ys), min(ys)
    rows, n, steps = [], 28, 20
    for i in range(steps + 1):
        v = i / steps
        y = lerp(top, low, 0.5 - 0.5 * math.cos(v * math.pi))
        row = []
        for k in range(n):
            # Closer together where the face is.
            s = k / n * 2 - 1
            t = math.pi * (0.55 * s + 0.45 * s**3)
            x, yy, z = skull_at(who, y, t)
            # A nose: a slope down from between the eyes, and turned in under its tip.
            tip = -0.043
            down = smooth(0.012, tip, y) if y > tip else smooth(tip - 0.026, tip, y)
            x += 0.0145 * down * math.exp(-((t / 0.16) ** 2))
            # Lips, and the hollow over the chin.
            x += 0.004 * math.exp(-(((y + 0.079) / 0.008) ** 2)) * math.exp(-((t / 0.24) ** 2))
            x -= 0.003 * math.exp(-(((y + 0.096) / 0.007) ** 2)) * math.exp(-((t / 0.3) ** 2))
            # The sockets lie back from the brow.
            x -= 0.006 * math.exp(-(((y + 0.012) / 0.02) ** 2)) * math.exp(-(((abs(t) - 0.42) / 0.24) ** 2))
            row.append((X + x, Y + yy, Z + z))
        rows.append(row)
    m.skin(rows, "skin", only("head"), flip=True)
    for side in (1, -1):
        ear = []
        for i, (r, d) in enumerate(
            [(0.014, 0.0), (0.024, 0.006), (0.027, 0.012), (0.022, 0.017), (0.010, 0.016)]
        ):
            ear.append(
                [
                    (
                        X - 0.012 + math.cos(a) * r * 0.72 - 0.25 * math.sin(a) * r,
                        Y - 0.018 + math.sin(a) * r * 1.15,
                        Z + side * (0.098 + d),
                    )
                    for a in (k / 8 * TAU for k in range(8))
                ]
            )
        m.skin(ear, "skin", only("head"), flip=side > 0)
    # The neck.
    nk = who["neck"]
    wide = 0.040 if who["like"] == "her" else 0.050
    path = [
        (-0.012, nk - 0.06, 0),
        (-0.008, nk - 0.01, 0),
        (0.0, nk + 0.04, 0),
        (0.008, nk + 0.085, 0),
        (0.014, nk + 0.12, 0),
    ]

    def nape(p, i, k):
        t = smooth(nk - 0.02, nk + 0.08, p[1])
        return dict(head=t, chest=1 - t)

    m.skin(tube(path, [wide * 1.35, wide * 1.05, wide, wide, wide * 1.05]), "skin", nape)


# ------------------------------------------------------------------ hair
WIDE = 0.008


def onskull(who, y, t, out):
    """So far off the skull, away from its middle."""
    p = np.array(skull_at(who, y, t))
    return p * (1 + out / max(np.linalg.norm(p), 1e-6))


def fallen(who, y, t, out):
    """Where hair lies: on the skull as far as it is widest, and straight down from there, drawn in to the nape."""
    if y >= WIDE:
        return onskull(who, y, t, out)
    p = onskull(who, WIDE, t, out)
    down = smooth(WIDE, -0.24, y)
    behind = smooth(0.25, -0.6, math.cos(t))
    return np.array(
        (
            lerp(p[0], -0.118 + 0.25 * (p[0] + 0.118), down * behind),
            y,
            p[2] * lerp(1, 0.80, down * behind) * lerp(1, 0.93, down),
        )
    )


def sheet(
    m,
    who,
    span,
    end,
    out,
    teeth,
    n=14,
    per=4,
    groove=0.005,
    lean=0.0,
    lift=None,
    loose=None,
    start=0.0,
    seed=1,
    thick=0.010,
    uneven=0.25,
    jag=0.0,
):
    """Hair combed from the crown: over a span of angles down to `end(t)`, grooved into locks, each drawn to a point below it.
    `out` is how far off the skull (by how far along), `lean` how far round the ends are swept."""
    X, Y, Z = who["face"]
    rnd = random.Random(seed)
    top = max(r[0] for r in SKULL[who["like"]])
    cuts = [0.0]
    for _ in range(teeth):
        cuts.append(cuts[-1] + 1 + rnd.uniform(-uneven, uneven))
    cuts = [c / cuts[-1] for c in cuts]
    longer = [rnd.uniform(0.6, 1.25) for _ in range(teeth)]
    uneven_ = [rnd.uniform(-1, 1) for _ in range(teeth)]
    over = 0.165
    swept = [rnd.uniform(-0.06, 0.06) for _ in range(teeth)]
    cols = []
    for q in range(teeth):
        for k in range(per):
            cols.append((q, k / per))
    cols.append((teeth - 1, 1.0))

    def column(q, a, off):
        u = lerp(cuts[q], cuts[q + 1], a)
        t0 = lerp(span[0], span[1], u)
        # Pointed, the point a little to the side it is swept to.
        peak = 0.58 if lean >= 0 else 0.42
        tip = 1 - abs(a - peak) / (peak if a < peak else 1 - peak)
        y1, deep = end(t0)
        y1 = y1 - deep * longer[q] * tip**0.8 + jag * uneven_[q]
        ridge = math.sin(a * math.pi)
        row = []
        for i in range(n + 1):
            s = i / n
            v = lerp(start, 1, s)
            t = t0 + (lean + swept[q]) * v**2
            # Evenly along the way it lies: over the crown, and then down.
            way = over + max(WIDE - y1, 0)
            at = v * way if y1 < WIDE else v * over * math.acos(min(y1 / top, 1)) / math.acos(WIDE / top)
            yy = top * math.cos(min(at / over, 1) * math.acos(WIDE / top)) - max(at - over, 0)
            o = out(v, t) + groove * (ridge * 1.6 - 0.8) * smooth(0.12, 0.5, v) * (1 - 0.3 * v)
            up = lift(v, t) if lift else 0.0
            p = fallen(who, yy, t, max(o - off, 0.001))
            # A lock draws in toward its own middle as it ends.
            row.append((X + p[0] + up * math.cos(t), Y + p[1] + up * 0.35, Z + p[2] + up * math.sin(t)))
        return row

    outer = [column(q, a, 0.0) for q, a in cols]
    inner = [column(q, a, thick) for q, a in cols]
    for c, d in zip(outer, inner):
        d[-1] = c[-1]

    def hang(p, i, k):
        return loose(k / n if k <= n else (2 * n + 1 - k) / n) if loose else 0.0

    rows = [c + d[::-1] for c, d in zip(outer, inner)]

    def goes(p, i, k):
        t = 0.7 * hang(p, i, k)
        return dict(head=1 - t, chest=t)

    m.skin(rows, "hair", goes, hang, flip=False, caps=(True, True))


def hair_her(m, who):
    # What falls behind, to the small of her back; a shorter layer over it; and a fringe cut level over the eyes.
    down = lambda v: smooth(0.28, 1, v) ** 1.5
    sheet(
        m,
        who,
        (1.28, TAU - 1.28),
        lambda t: (-0.37 - 0.05 * smooth(1.6, 2.8, min(t, TAU - t)), 0.085),
        lambda v, t: 0.016 + 0.014 * smooth(0, 0.5, v),
        8,
        n=12,
        per=3,
        groove=0.008,
        loose=lambda v: down(v),
        seed=4,
    )
    sheet(
        m,
        who,
        (1.36, TAU - 1.36),
        lambda t: (-0.165 - 0.07 * smooth(1.6, 2.8, min(t, TAU - t)), 0.085),
        lambda v, t: 0.025 + 0.016 * smooth(0, 0.5, v),
        7,
        n=9,
        per=3,
        groove=0.008,
        loose=lambda v: 0.55 * down(v),
        seed=9,
    )
    for s in (1, -1):
        sheet(
            m,
            who,
            (s * 0.98, s * 1.42) if s > 0 else (-1.42, -0.98),
            lambda t: (-0.125, 0.10),
            lambda v, t: 0.017 + 0.013 * smooth(0, 0.5, v),
            2,
            n=9,
            per=3,
            groove=0.005,
            loose=lambda v: 0.35 * down(v),
            seed=12 + s,
        )
    sheet(
        m,
        who,
        (-1.10, 1.10),
        lambda t: (0.030 - 0.030 * abs(t) ** 2, 0.024),
        lambda v, t: 0.015 + 0.016 * smooth(0, 0.6, v),
        8,
        n=7,
        per=3,
        groove=0.0055,
        seed=3,
        uneven=0.18,
    )


def hair_him(m, who):
    # Short, in layers, every layer standing off the one under it; the fringe swept to the near side.
    back = lambda a, b: lambda t: lerp(a, b, smooth(1.3, 2.6, min(t, TAU - t)))

    def layer(span, ends, deep, off, teeth, **how):
        sheet(m, who, span, lambda t: (ends(t), deep), off, teeth, per=3, **how)

    layer(
        (1.08, TAU - 1.08),
        back(-0.066, -0.092),
        0.040,
        lambda v, t: 0.010 + 0.006 * v,
        10,
        n=6,
        groove=0.004,
        lean=0.06,
        seed=21,
        jag=0.006,
    )
    layer(
        (1.00, TAU - 1.00),
        back(-0.012, -0.046),
        0.058,
        lambda v, t: 0.018 + 0.010 * smooth(0, 0.6, v),
        9,
        n=7,
        groove=0.007,
        lean=-0.12,
        lift=lambda v, t: 0.014 * smooth(0.72, 1, v),
        seed=5,
        uneven=0.45,
        jag=0.014,
    )
    layer(
        (0.90, TAU - 0.90),
        back(0.052, 0.022),
        0.066,
        lambda v, t: 0.026 + 0.012 * smooth(0, 0.6, v),
        8,
        n=8,
        groove=0.009,
        lean=0.16,
        lift=lambda v, t: 0.018 * smooth(0.65, 1, v),
        seed=8,
        uneven=0.5,
        jag=0.016,
    )
    layer(
        (-1.12, 1.06),
        lambda t: 0.046 - 0.030 * abs(t) ** 1.6,
        0.046,
        lambda v, t: 0.018 + 0.024 * smooth(0, 0.55, v) - 0.008 * smooth(0.7, 1, v),
        6,
        n=8,
        groove=0.008,
        lean=0.24,
        seed=14,
        uneven=0.45,
        jag=0.007,
    )
    # And a little that will not lie down.
    X, Y, Z = who["face"]
    for t, lean, long in ((2.5, 0.5, 0.060), (3.5, -0.3, 0.075), (4.4, 0.2, 0.050)):
        a = onskull(who, 0.108, t, 0.018)
        o = np.array((math.cos(t + lean), 0.55, math.sin(t + lean)))
        line = curve(
            [
                a - o * 0.02,
                a + o * long * 0.5 + np.array((0, 0.012, 0)),
                a + o * long * np.array((1, 0.6, 1)),
            ],
            5,
        )
        m.skin(
            tube(
                [p + np.array((X, Y, Z)) for p in line],
                [(0.022, 0.009), (0.019, 0.009), (0.014, 0.007), (0.008, 0.004), (0.001, 0.001)],
                n=6,
                up=(-math.sin(t), 0, math.cos(t)),
            ),
            "hair",
            only("head"),
        )


def hair_child(m, who):
    # Cut round at the jaw, and level over the eyes; a hat is over the rest of it.
    sheet(
        m,
        who,
        (1.15, TAU - 1.15),
        lambda t: (-0.092, 0.03),
        lambda v, t: 0.014 + 0.024 * smooth(0, 0.7, v),
        9,
        n=10,
        per=3,
        groove=0.006,
        loose=lambda v: 0.3 * smooth(0.5, 1, v),
        seed=31,
    )
    sheet(
        m,
        who,
        (-1.16, 1.16),
        lambda t: (0.026 - 0.02 * abs(t) ** 2, 0.018),
        lambda v, t: 0.013 + 0.014 * smooth(0, 0.6, v),
        7,
        n=7,
        per=3,
        groove=0.005,
        seed=33,
        uneven=0.15,
    )


def turned_round(who, rows, n=26, tip=0.0):
    """Something round that is worn on the head: how far out from it at what height over the face, tipped back by `tip`."""
    X, Y, Z = who["face"]
    out = []
    for y, r in rows:
        row = []
        for k in range(n):
            t = k / n * TAU
            x, z = math.cos(t) * r - 0.008, math.sin(t) * r * 0.94
            row.append((X + x - tip * y, Y + y + tip * x, Z + z))
        out.append(row)
    return out


def hat_child(m, who):
    """A school hat: a round crown and a brim turned up a little all about, and a band."""
    m.skin(
        turned_round(
            who,
            [
                (0.040, 0.136),
                (0.052, 0.206),
                (0.060, 0.212),
                (0.064, 0.204),
                (0.058, 0.146),
                (0.100, 0.140),
                (0.138, 0.118),
                (0.160, 0.080),
                (0.170, 0.030),
            ],
            tip=0.10,
        ),
        "trim",
        only("head"),
    )
    m.skin(
        turned_round(who, [(0.062, 0.140), (0.063, 0.1485), (0.084, 0.147), (0.085, 0.138)], tip=0.10),
        "sole",
        only("head"),
        caps=(False, False),
    )


def cap_keeper(m, who):
    """A flat cap with a dark band and a peak, the hair under it pressed down."""
    for i, (x, y, z) in enumerate(m.v):
        over = y - who["face"][1] - 0.085
        if m.stuff[i][0] == PART["hair"] and over > 0:
            m.v[i] = (0.025 + (x - 0.025) * 0.84, y - over * 0.6, z * 0.84)
    m.skin(
        turned_round(who, [(0.072, 0.120), (0.072, 0.131), (0.112, 0.134), (0.113, 0.122)], tip=0.06),
        "trim",
        only("head"),
        caps=(False, False),
    )
    m.skin(
        turned_round(
            who,
            [(0.108, 0.126), (0.118, 0.140), (0.142, 0.168), (0.152, 0.166), (0.160, 0.130), (0.163, 0.040)],
            tip=0.10,
        ),
        "coat",
        only("head"),
    )
    X, Y, Z = who["face"]
    rows = [
        [
            (X - 0.008 + math.cos(a) * r, Y + 0.078 + drop + math.cos(a) * 0.01, Z + math.sin(a) * r * 0.94)
            for a in (lerp(-1.05, 1.05, k / 10) for k in range(11))
        ]
        for r, drop in ((0.124, 0.004), (0.172, -0.022), (0.170, -0.028), (0.124, -0.004))
    ]
    m.skin(rows, "sole", only("head"), wrap=False)
    c = np.array((X + 0.126, Y + 0.100, Z))
    m.skin(
        tube(
            [c, c + np.array((0.008, 0, 0)), c + np.array((0.011, 0, 0))],
            [0.016, 0.016, 0.010],
            n=8,
            up=(0, 1, 0),
        ),
        "metal",
        only("head"),
    )


# ------------------------------------------------------------------ coats
def trunk_joint(who, hem):
    """The coat above the waist goes with the chest, below it with the hips, and its skirt with the four it hangs by: before and behind, on either side."""
    h = who["hips"]

    def j(p, i=0, k=0):
        x, y, z = p
        up = smooth(h + 0.02, h + 0.16, y)
        down = smooth(h + 0.03, h - 0.16, y)
        t = math.atan2(z, x + 0.01)
        ahead, near = smooth(-0.4, 0.4, math.cos(t)), smooth(-0.4, 0.4, math.sin(t))
        return dict(
            chest=up,
            hips=(1 - up) * (1 - down),
            frontN=down * ahead * near,
            frontF=down * ahead * (1 - near),
            backN=down * (1 - ahead) * near,
            backF=down * (1 - ahead) * (1 - near),
        )

    return j


COAT = {
    #       y      x mid   ahead  behind wide   square
    "her": [
        (1.345, -0.006, 0.046, 0.050, 0.054, 2.0),
        (1.325, -0.008, 0.060, 0.066, 0.086, 2.0),
        (1.300, -0.010, 0.070, 0.078, 0.122, 2.1),
        (1.268, -0.008, 0.079, 0.086, 0.145, 2.25),
        (1.215, -0.002, 0.090, 0.090, 0.148, 2.3),
        (1.155, 0.002, 0.098, 0.089, 0.142, 2.25),
        (1.080, 0.0, 0.088, 0.083, 0.126, 2.1),
        (1.000, -0.002, 0.078, 0.080, 0.113, 2.0),
        (0.945, -0.005, 0.086, 0.090, 0.124, 2.0),
        (0.860, -0.008, 0.104, 0.114, 0.148, 2.0),
        (0.700, -0.008, 0.136, 0.150, 0.184, 2.0),
        (0.560, -0.008, 0.165, 0.184, 0.215, 2.0),
        (0.430, -0.008, 0.190, 0.214, 0.242, 2.0),
    ],
    "him": [
        (1.440, -0.006, 0.056, 0.058, 0.062, 2.0),
        (1.418, -0.010, 0.070, 0.076, 0.100, 2.0),
        (1.392, -0.012, 0.081, 0.088, 0.142, 2.15),
        (1.358, -0.010, 0.091, 0.097, 0.168, 2.4),
        (1.300, -0.004, 0.103, 0.101, 0.172, 2.5),
        (1.220, 0.0, 0.108, 0.098, 0.165, 2.5),
        (1.120, 0.0, 0.102, 0.093, 0.153, 2.4),
        (1.020, 0.0, 0.099, 0.096, 0.148, 2.3),
        (0.930, -0.004, 0.104, 0.110, 0.154, 2.2),
        (0.840, -0.006, 0.112, 0.124, 0.163, 2.15),
        (0.730, -0.008, 0.120, 0.136, 0.172, 2.1),
    ],
}
# A child's hangs straight and wide from the shoulders, to be grown into; a station-keeper's is buttoned down to the knee.
COAT["child"] = [
    (
        y,
        x,
        f + 0.05 * smooth(1.2, 0.7, y),
        b + 0.05 * smooth(1.2, 0.7, y),
        w + 0.05 * smooth(1.25, 0.9, y),
        sq,
    )
    for y, x, f, b, w, sq in COAT["her"]
    if y > 0.5
]
COAT["keeper"] = COAT["him"][:-1] + [
    (0.700, -0.008, 0.128, 0.144, 0.180, 2.1),
    (0.560, -0.008, 0.142, 0.160, 0.194, 2.0),
]


def coat_at(who, y, t, out=0.0):
    cx, f, b, w, sq = table(COAT[who["name"]], y)
    hem = min(r[0] for r in COAT[who["name"]])
    h = who["hips"]
    cs, sn = math.cos(t), math.sin(t)
    e = 2 / sq
    x = math.copysign(abs(cs) ** e, cs) * ((f if cs >= 0 else b) + out)
    z = math.copysign(abs(sn) ** e, sn) * (w + out)
    # It falls in folds, deeper toward the hem, none quite like the next.
    deep = smooth(h + 0.06, hem, y) * (0.30 if who["like"] == "her" else 0.13)
    # Round where it is full, and a sharp crease between.
    fold = (
        0.62
        - abs(math.sin(t * 3.5 + 0.5 + 0.35 * math.sin(t * 2))) ** 0.8 * -0.6
        - 0.62
        + 0.3 * math.cos(t * 4 - 0.8)
        - 0.35
    )
    # And is drawn in at the belt, and creased where the arm moves.
    pinch = (
        0.02 * math.exp(-(((y - (who["hips"] + 0.14)) / 0.05) ** 2)) * math.cos(t * 13) if who is HER else 0
    )
    k = 1 + deep * fold + pinch
    return (cx + x * k, y, z * k)


def coat(m, who):
    hem = min(r[0] for r in COAT[who["name"]])
    top = max(r[0] for r in COAT[who["name"]])
    n, steps = 42, 20
    j = trunk_joint(who, hem)
    rows = [
        [coat_at(who, lerp(top, hem, i / steps), k / n * TAU) for k in range(n)] for i in range(steps + 1)
    ]
    # Turned in at the hem, so that one sees cloth there and not an edge.
    for inset, up in ((0.008, 0.0), (0.012, 0.02), (0.02, 0.09)):
        rows.append([tuple(np.array(coat_at(who, hem + up, k / n * TAU, -inset))) for k in range(n)])
    loose = lambda p, i, k: smooth(who["hips"] - 0.02, hem, p[1]) ** 1.6
    m.skin(rows, "coat", j, loose, caps=(True, False), flip=True)

    def patch(part, t0, t1, y0, y1, out=0.008, nt=6, ny=6, edge=0.006, shape=None):
        """Something flat sewn on: between two angles and two heights, `shape` bending where its points go."""
        rows = []
        for i in range(ny + 1):
            row = []
            for k in range(nt + 1):
                a, b = k / nt, i / ny
                t, y = shape(a, b) if shape else (lerp(t0, t1, a), lerp(y0, y1, b))
                o = out if 0 < k < nt and 0 < i < ny else -edge
                row.append(coat_at(who, y, t, o))
            rows.append(row)
        m.skin(rows, part, j, loose, wrap=False, flip=True)

    nk = who["neck"]
    # Where it closes, a little to the far side; the lapels over that.
    fine = 0.0045
    patch(
        "coat",
        0,
        0,
        0,
        0,
        fine,
        2,
        14,
        0.004,
        lambda a, b: (
            lerp(-0.17, 0.10, a) * (1 if who["like"] == "her" else 1.25),
            lerp(nk - 0.10, who["hips"] + 0.05, b),
        ),
    )
    for s in (1, -1):
        patch(
            "trim",
            0,
            0,
            0,
            0,
            0.011,
            4,
            5,
            0.004,
            lambda a, b, s=s: (
                s * lerp(0.10 + 0.25 * (1 - b), 0.30 + 1.0 * (1 - b) ** 1.2, a),
                lerp(nk - 0.055, nk - (0.25 if who["like"] == "her" else 0.28), b),
            ),
        )
    # Buttons, two and two.
    rows_ = (0.20, 0.27, 0.34) if who["like"] == "her" else (0.27, 0.35, 0.43)
    for d in rows_:
        for s in (0.30, -0.36):
            c = np.array(coat_at(who, nk - d, s, 0.0))
            o = np.array(coat_at(who, nk - d, s, 0.02)) - c
            o /= np.linalg.norm(o)
            disc = tube(
                [c + o * 0.002, c + o * 0.011, c + o * 0.0125], [0.0145, 0.0145, 0.009], n=6, up=(0, 1, 0)
            )
            m.skin(disc, "metal", j)
    # A collar that stands and is turned down.
    n, rows = 20, []
    for i, (y, out) in enumerate(
        (
            (-0.055, -0.004),
            (-0.01, 0.006),
            (0.028, 0.014),
            (0.034, 0.024),
            (0.012, 0.034),
            (-0.030, 0.044),
            (-0.033, 0.036),
            (0.004, 0.022),
        )
    ):
        row = []
        for k in range(n + 1):
            t = lerp(0.38, TAU - 0.38, k / n)
            r = (0.060 if who["like"] == "her" else 0.070) + out
            drop = 0.02 * (math.cos(t) * 0.5 + 0.5) * (1 if i > 2 else 0.4)
            row.append((-0.008 + math.cos(t) * r * 0.98, nk + y - drop, math.sin(t) * r * 1.12))
        rows.append(row)
    m.skin(rows, "trim", only("chest"), wrap=False, flip=True)
    if who is HER:
        # A belt, and its buckle.
        y = who["hips"] + 0.14
        rows = [
            [coat_at(who, y + dy, k / 30 * TAU, o) for k in range(30)]
            for dy, o in ((0.022, -0.004), (0.021, 0.008), (-0.021, 0.009), (-0.022, -0.004))
        ]
        m.skin(rows, "trim", j, caps=(False, False), flip=True)
        c = np.array(coat_at(who, y, -0.05, 0.010))
        hoop = [
            c + np.array((0.004, math.sin(a) * 0.024, math.cos(a) * 0.022))
            for a in (k / 8 * TAU for k in range(9))
        ]
        m.skin(tube(hoop, [0.006] * 9, n=4, up=(1, 0, 0)), "metal", j)
    elif who is not CHILD:
        # The strap of a bag over his shoulder would hide the coat; a seam down the back is enough.
        patch(
            "trim",
            0,
            0,
            0,
            0,
            0.003,
            2,
            12,
            0.003,
            lambda a, b: (math.pi + lerp(-0.035, 0.035, a), lerp(nk - 0.1, hem + 0.01, b)),
        )


# ------------------------------------------------------------------ arms and hands
def arms(m, who):
    nk = who["neck"]
    thick = 0.92 if who["like"] == "her" else 1.06
    for s, up, fore in ((1, "upperN", "foreN"), (-1, "upperF", "foreF")):
        sh, el, wr = (
            np.array((-0.005, nk - 0.085, s * 0.135)),
            np.array((-0.005, nk - 0.33, s * 0.178)),
            np.array((-0.005, nk - 0.555, s * 0.158)),
        )
        path, radii = [], []
        #        along  ahead  wide ; 0 the shoulder, 1 the elbow, 2 the wrist
        for a, rx, rz in (
            (-0.2, 0.030, 0.030),
            (-0.1, 0.060, 0.046),
            (0.0, 0.068, 0.058),
            (0.16, 0.0655, 0.058),
            (0.45, 0.058, 0.051),
            (0.8, 0.055, 0.048),
            (0.92, 0.0585, 0.050),
            (1.0, 0.0555, 0.048),
            (1.08, 0.058, 0.0495),
            (1.3, 0.052, 0.046),
            (1.6, 0.050, 0.0445),
            (1.84, 0.0525, 0.047),
            (1.9, 0.0505, 0.0455),
        ):
            p = sh + (el - sh) * a if a <= 1 else el + (wr - el) * (a - 1)
            # Over the shoulder it goes in to the neck.
            if a < 0:
                p = sh + np.array(
                    (-0.004, 0.030 * min(-a / 0.1, 1) + 0.012 * max(-a - 0.1, 0) / 0.1, s * a * 0.42)
                )
            path.append(p)
            radii.append((rx * thick, rz * thick))

        def bend(p, i, k, el=el, up=up, fore=fore):
            t = smooth(el[1] + 0.05, el[1] - 0.05, p[1])
            return {fore: t, up: 1 - t}

        rows = tube(path, radii, n=12, up=(1, 0, 0))
        # The cuff is turned in.
        rows.append([tuple(lerp(np.array(q), path[-1] + np.array((0, 0.02, 0)), 0.28)) for q in rows[-1]])
        m.skin(rows, "coat", bend, flip=False)
        cuff = tube(
            [el + (wr - el) * a for a in (0.70, 0.705, 0.80, 0.805)],
            [
                (0.049 * thick, 0.0435 * thick),
                (0.0555 * thick, 0.050 * thick),
                (0.0555 * thick, 0.050 * thick),
                (0.049 * thick, 0.0435 * thick),
            ],
            n=12,
            up=(1, 0, 0),
        )
        m.skin(cuff, "trim", only(fore), caps=(False, False))
        # A hand, half closed: a palm, four fingers and a thumb.
        d = (wr - el) / np.linalg.norm(wr - el)
        size = 0.94 if who["like"] == "her" else 1.08
        inward = np.array((0.0, 0.0, -s))
        palm = [
            wr + d * a * size + inward * b * size
            for a, b in ((-0.035, 0), (0.004, 0), (0.036, 0), (0.066, 0.002), (0.094, 0.010), (0.112, 0.024))
        ]
        m.skin(
            tube(
                palm,
                [
                    (0.019 * size, 0.015 * size),
                    (0.022 * size, 0.0145 * size),
                    (0.030 * size, 0.0155 * size),
                    (0.029 * size, 0.0135 * size),
                    (0.025 * size, 0.011 * size),
                    (0.016 * size, 0.008 * size),
                ],
                n=8,
                up=(1, 0, 0),
            ),
            "skin",
            only(fore),
        )
        base = wr + d * 0.02 * size + np.array((0.022 * size, 0, 0))
        line = curve(
            [
                base,
                base + d * 0.024 * size + np.array((0.016, 0, -s * 0.004)),
                base + d * 0.050 * size + np.array((0.018, 0, -s * 0.012)),
            ],
            4,
        )
        m.skin(
            tube(line, [0.0098 * size, 0.0100 * size, 0.0090 * size, 0.0055 * size], n=6, up=(0, 0, 1)),
            "skin",
            only(fore),
        )


# ------------------------------------------------------------------ legs and shoes
def legs(m, who):
    h = who["hips"]
    ankle = 0.075
    knee = (h + ankle) / 2
    for s, thigh, shin, foot in ((1, "thighN", "shinN", "footN"), (-1, "thighF", "shinF", "footF")):
        z0, z1, z2 = s * 0.060, s * 0.062, s * 0.050

        def zat(y):
            return lerp(z2, z1, smooth(ankle, knee, y)) if y < knee else lerp(z1, z0, (y - knee) / (h - knee))

        def bend(p, i, k, thigh=thigh, shin=shin):
            t = smooth(knee + 0.06, knee - 0.06, p[1])
            return {shin: t, thigh: 1 - t}

        if who["like"] == "her":
            #       y      back/forward  deep   wide
            form = [
                (h + 0.03, 0, 0.074, 0.066),
                (h - 0.08, 0.004, 0.071, 0.063),
                (h - 0.2, 0.004, 0.061, 0.055),
                (knee + 0.07, 0.003, 0.0505, 0.0475),
                (knee, 0.004, 0.0475, 0.045),
                (knee - 0.05, -0.002, 0.045, 0.042),
                (knee - 0.12, -0.010, 0.0475, 0.0425),
                (knee - 0.2, -0.007, 0.040, 0.036),
                (0.16, 0.0, 0.029, 0.027),
                (0.075, 0.0, 0.026, 0.025),
            ]
        else:
            form = [
                (h + 0.03, 0, 0.088, 0.076),
                (h - 0.1, 0.004, 0.083, 0.073),
                (h - 0.25, 0.003, 0.071, 0.066),
                (knee + 0.05, 0.004, 0.061, 0.058),
                (knee, 0.006, 0.060, 0.056),
                (knee - 0.06, 0.0, 0.056, 0.053),
                (knee - 0.15, -0.004, 0.0545, 0.051),
                (knee - 0.26, -0.002, 0.050, 0.047),
                (0.15, 0.002, 0.049, 0.045),
                (0.095, 0.004, 0.053, 0.046),
                (0.072, 0.0, 0.050, 0.045),
            ]
        rows = []
        for i in range(15):
            y = lerp(form[0][0], form[-1][0], i / 14)
            cx, rx, rz = table(form, y)
            ruck = (
                0
                if who["like"] == "her"
                else 0.0035 * math.sin(y * 95) * smooth(0.24, 0.10, y)
                + 0.003 * math.sin(y * 70 + 1) * math.exp(-(((y - knee) / 0.07) ** 2))
            )
            rows.append(ring((cx, y, zat(y)), (rx + ruck, rx + ruck), rz + ruck * 0.6, n=12))
        m.skin(rows, "legs", bend, flip=True)
        # The foot, from heel to toe, its sole flat on the ground.
        long = 0.232 if who["like"] == "her" else 0.262
        heel = -0.062

        def shoe(x):
            """How wide and how high a shoe is so far from its heel (0 to 1)."""
            w = table(
                [
                    (0, 0.019),
                    (0.07, 0.028),
                    (0.25, 0.0315),
                    (0.45, 0.030),
                    (0.70, 0.039),
                    (0.86, 0.035),
                    (0.95, 0.024),
                    (1.0, 0.010),
                ],
                x,
            )[0]
            t = table(
                [
                    (0, 0.055),
                    (0.05, 0.088),
                    (0.20, 0.108),
                    (0.36, 0.100),
                    (0.50, 0.078),
                    (0.66, 0.056),
                    (0.84, 0.046),
                    (0.95, 0.036),
                    (1.0, 0.024),
                ],
                x,
            )[0]
            return w, t

        rows, n = [], 12
        for i in range(11):
            x = 1 - (1 - i / 10) ** 1.25
            w, t = shoe(x)
            if who["like"] == "him":
                w *= 1.13
                t *= 1.0
            low = 0.014
            row = []
            for k in range(n):
                a = k / n * TAU
                c, v = math.cos(a), math.sin(a)
                zz = math.copysign(abs(c) ** (0.75 if v < 0 else 1), c) * w
                yy = low + (t - low) * max(v, 0) ** 0.8 if v >= 0 else low
                row.append((heel + x * long, yy, z2 + zz * (1 if v < 0 else 1 - 0.28 * v)))
            rows.append(row)
        m.skin(rows, "shoes", only(foot), flip=True)
        sole = []
        for i in range(11):
            x = 1 - (1 - i / 10) ** 1.25
            w, _ = shoe(x)
            if who["like"] == "him":
                w *= 1.13
            w += 0.0035
            # Hers has a heel under it, his is all one.
            lift = 0.004 + (
                0.009 * smooth(0.28, 0.36, x) * smooth(0.62, 0.5, x) if who["like"] == "her" else 0
            )
            high = 0.017 if who["like"] == "her" else 0.024
            sole.append(
                [
                    (heel - 0.003 + x * (long + 0.006), y, z2 + zz)
                    for y, zz in ((lift, -w * 0.94), (high, -w), (high, w), (lift, w * 0.94))
                ]
            )
        m.skin(sole, "sole", only(foot), flip=False)
        if who["like"] == "her":
            top = [
                ring((-0.002, y, z2), (r, r), r * 0.94, n=12)
                for y, r in (
                    (0.088, 0.036),
                    (0.13, 0.0345),
                    (0.150, 0.036),
                    (0.158, 0.041),
                    (0.150, 0.0435),
                    (0.128, 0.042),
                )
            ]
            m.skin(top, "shoes", only(shin), caps=(False, False), flip=False)


# ------------------------------------------------------------------ scarves
def TAIL(who):
    return (-0.03, who["neck"] + 0.02, 0.0)


def scarf(m, who):
    nk = who["neck"]
    j = lambda p, i, k: dict(
        head=smooth(nk, nk + 0.10, p[1]) * 0.55, chest=1 - smooth(nk, nk + 0.10, p[1]) * 0.55
    )
    big = 1.0 if who["like"] == "her" else 0.9
    # Wound round twice, each turn lying across the one before.
    for lay, (y, r, tube_r, tilt, turn) in enumerate(
        (
            (0.006, 0.072, 0.030, 0.20, 0.4),
            (0.040, 0.066, 0.029, -0.16, 2.2),
            (0.020, 0.080, 0.024, 0.34, 4.0),
        )
    ):
        n, path, radii = 22, [], []
        for k in range(n + 1):
            t = k / n * TAU
            w = 1 + 0.07 * math.sin(3 * t + turn) + 0.04 * math.sin(7 * t + turn * 2)
            path.append(
                (
                    0.006 + math.cos(t) * r * big * 1.0 * w,
                    nk + y + math.cos(t + 0.3) * tilt * -0.07 + 0.005 * math.sin(4 * t + turn),
                    math.sin(t) * r * big * 1.06 * w,
                )
            )
            radii.append(
                (
                    tube_r * big * (1.18 + 0.16 * math.sin(5 * t + turn)),
                    tube_r * big * (0.78 + 0.08 * math.cos(4 * t)),
                )
            )
        rows = tube(path, radii, n=8, up=(0, 1, 0), closed=True)
        m.skin(rows, "scarf", j, caps=(False, False))
    # What is left of it blows behind: laid out here along -x, by how far along it is, for the wind to carry (`loose`).
    tail, steps = [], 18
    X, Y, _ = TAIL(who)

    def across(t):
        return (0.050 + 0.016 * t) * big

    for i in range(steps + 1):
        t = i / steps
        half, thick = across(t), 0.006 * big
        tail.append(
            [
                (X - t * 0.6, Y + y * half, z * thick)
                for y, z in ((1, 1), (0, 1), (-1, 1), (-1, -1), (0, -1), (1, -1))
            ]
        )
    m.skin(tail, "scarf", only("tail"), lambda p, i, k: min(i, steps) / steps)
    # A fringe at its end.
    for q in np.linspace(-0.92, 0.92, 9):
        rows = [
            [
                (X - 0.6 - i * 0.022, Y + q * across(1) + y * r, z * 0.004)
                for y, z in ((1, 1), (-1, 1), (-1, -1), (1, -1))
            ]
            for i, r in enumerate((0.0042, 0.0036))
        ]
        m.skin(rows, "scarf", only("tail"), lambda p, i, k: 1 + min(i, 1) * 0.07)


# ------------------------------------------------------------------ what they have with them
LOAD = (0.5, 0.196, -0.235 / 1.1)
HAND = 0.285  # a hand that has it is so far over its middle


def box_about(m, middle, joint, c=0.018):
    """Something square with its edges taken off, about a middle."""
    LOAD = middle

    def box(hw, hh, hd, part, at=(0, 0, 0), bevel=0.012):
        rows = []
        for z, inset in (
            (-hd, bevel),
            (-hd + bevel * 0.35, bevel * 0.3),
            (-hd + bevel, 0),
            (hd - bevel, 0),
            (hd - bevel * 0.35, bevel * 0.3),
            (hd, bevel),
        ):
            row = []
            for cx, cy, a0 in ((1, 1, 0), (-1, 1, 1), (-1, -1, 2), (1, -1, 3)):
                for q in range(3):
                    a = (a0 + q / 2) * math.pi / 2
                    row.append(
                        (
                            LOAD[0] + at[0] + cx * (hw - c) + math.cos(a) * (c - inset),
                            LOAD[1] + at[1] + cy * (hh - c) + math.sin(a) * (c - inset),
                            LOAD[2] + at[2] + z,
                        )
                    )
            rows.append(row)
        m.skin(rows, part, joint)

    return box


def case(m):
    w, h, d = 0.281, 0.190, 0.099
    box = box_about(m, LOAD, only("load"))
    box(w, h, d, "case")
    for x in (-0.165, 0.165):
        box(0.020, h + 0.006, d + 0.006, "strap", (x, 0, 0), 0.004)
    for cx in (-1, 1):
        for cy in (-1, 1):
            box(0.034, 0.034, d + 0.004, "strap", (cx * (w - 0.029), cy * (h - 0.029), 0), 0.006)
    for x in (-0.165, 0.165):
        box(0.014, 0.018, 0.006, "metal", (x, h * 0.42, d + 0.008), 0.003)
    hoop = [
        (LOAD[0] + math.cos(a) * 0.072, LOAD[1] + h + 0.002 + math.sin(a) * 0.062, LOAD[2])
        for a in (k / 10 * math.pi for k in range(11))
    ]
    m.skin(tube(hoop, [0.0125] * 11, n=6, up=(0, 0, 1)), "strap", only("load"))


def balloon(m):
    """It goes up from the hand on a string, and the wind has it: the more the higher (`loose`)."""
    x, y, z = LOAD
    y += HAND
    far = lambda p, i, k: smooth(y, y + 1.3, p[1])
    line = [(x, y - 0.06 + 0.145 * i, z) for i in range(9)]
    m.skin(tube(line, [0.005] * 9, n=4, up=(1, 0, 0)), "legs", only("load"), far)
    top = y + 1.10
    rows = [
        [(x + math.cos(a) * r, top + h, z + math.sin(a) * r) for a in (k / 20 * TAU for k in range(20))]
        for h, r in (
            (-0.005, 0.026),
            (0.012, 0.012),
            (0.035, 0.040),
            (0.10, 0.118),
            (0.18, 0.176),
            (0.27, 0.205),
            (0.36, 0.196),
            (0.43, 0.150),
            (0.475, 0.080),
            (0.487, 0.022),
        )
    ]
    m.skin(rows, "toy", only("load"), lambda p, i, k: 1.0)


def satchel(m, who):
    """A school satchel, square on the back, with its two straps over the shoulders."""
    nk = who["neck"]
    box = box_about(m, (-0.185, nk - 0.235, 0.0), only("chest"), 0.024)
    box(0.075, 0.150, 0.125, "case", bevel=0.02)
    box(0.082, 0.085, 0.130, "case", (-0.004, 0.072, 0), 0.02)
    for s in (1, -1):
        line = curve(
            [
                (-0.12, nk - 0.10, s * 0.085),
                (-0.05, nk - 0.022, s * 0.092),
                (0.055, nk - 0.055, s * 0.094),
                (0.108, nk - 0.16, s * 0.100),
                (0.07, nk - 0.30, s * 0.125),
                (-0.10, nk - 0.34, s * 0.11),
            ],
            14,
        )
        m.skin(tube(line, [(0.020, 0.007)] * 14, n=6, up=(0, 0, 1)), "case", only("chest"))
    box(0.004, 0.020, 0.018, "metal", (-0.086, -0.015, 0), 0.004)


def lantern(m):
    """A railwayman's lantern on its bail: a foot and a cap of iron, and the light between."""
    x, y, z = LOAD
    about = lambda rows, part: m.skin(
        [
            [(x + math.cos(a) * r, y + h, z + math.sin(a) * r) for a in (k / 12 * TAU for k in range(12))]
            for h, r in rows
        ],
        part,
        only("load"),
    )
    about([(-0.045, 0.060), (-0.045, 0.074), (-0.012, 0.074), (-0.006, 0.050)], "sole")
    about([(-0.010, 0.050), (0.030, 0.064), (0.075, 0.064), (0.112, 0.048)], "lamp")
    about(
        [(0.108, 0.050), (0.112, 0.076), (0.128, 0.070), (0.160, 0.034), (0.182, 0.030), (0.186, 0.012)],
        "sole",
    )
    hoop = [
        (x + math.cos(a) * 0.072, y + 0.115 + math.sin(a) * (HAND - 0.115), z)
        for a in (k / 12 * math.pi for k in range(13))
    ]
    m.skin(tube(hoop, [0.006] * 13, n=5, up=(0, 0, 1)), "metal", only("load"))


# ------------------------------------------------------------------ the cat
CAT = dict(name="cat", look=math.radians(62), head=(0.205, 0.285, 0.045))
TAIL_OF_CAT = curve(
    [
        (-0.17, 0.07, 0.04),
        (-0.25, 0.045, 0.115),
        (-0.285, -0.03, 0.175),
        (-0.275, -0.15, 0.185),
        (-0.225, -0.24, 0.185),
        (-0.17, -0.255, 0.187),
    ],
    22,
)


def on_cat(p):
    """From its head's own axes, the face ahead, to where that is."""
    c, n = math.cos(CAT["look"]), math.sin(CAT["look"])
    x, y, z = p
    return (CAT["head"][0] + x * c - z * n, CAT["head"][1] + y, CAT["head"][2] + x * n + z * c)


def egg(m, at, r, n=18, place=lambda p: p):
    rows = []
    for i in range(1, 12):
        v = i / 12 * math.pi
        rows.append(
            [
                place(
                    (
                        at[0] + r[0] * math.sin(v) * math.cos(a),
                        at[1] + r[1] * math.cos(v),
                        at[2] + r[2] * math.sin(v) * math.sin(a),
                    )
                )
                for a in (k / n * TAU for k in range(n))
            ]
        )
    m.skin(rows, "fur", only("hips"))


def cat():
    """On its belly along the seat, its head up and round to who looks, its tail over the edge. It is put together from rounds and then made one skin of."""
    m = Mould()
    spine = [
        (-0.235, 0.07, 0.02, 0.02),
        (-0.222, 0.085, 0.062, 0.066),
        (-0.17, 0.112, 0.108, 0.104),
        (-0.10, 0.126, 0.124, 0.120),
        (-0.02, 0.120, 0.114, 0.112),
        (0.06, 0.120, 0.106, 0.098),
        (0.13, 0.130, 0.098, 0.086),
        (0.18, 0.140, 0.072, 0.064),
        (0.205, 0.145, 0.03, 0.03),
    ]
    rows = []
    for i in range(19):
        x = lerp(spine[0][0], spine[-1][0], i / 18)
        cy, ry, rz = table(spine, x)
        rows.append(
            [
                (x, max(cy + ry * math.sin(a), 0.0), rz * math.cos(a))
                for a in (k / 20 * TAU for k in range(20))
            ]
        )
    m.skin(rows, "fur", only("hips"))
    for s in (1, -1):
        egg(m, (-0.115, 0.075, s * 0.085), (0.098, 0.074, 0.050))
        m.skin(
            tube(
                [
                    (0.10, 0.032, s * 0.052),
                    (0.17, 0.027, s * 0.050),
                    (0.235, 0.027, s * 0.047),
                    (0.255, 0.025, s * 0.047),
                ],
                [0.034, 0.028, 0.029, 0.014],
                n=12,
            ),
            "fur",
            only("hips"),
        )
        # Ears, hollow to the front.
        m.skin(
            [
                [
                    on_cat(
                        (
                            -0.008 + math.cos(a) * r * 0.62 + lean,
                            0.048 + up,
                            s * (0.050 + out) + math.sin(a) * r,
                        )
                    )
                    for a in (k / 12 * TAU for k in range(12))
                ]
                for up, r, out, lean in (
                    (0.0, 0.042, 0, 0),
                    (0.030, 0.031, 0.007, 0.002),
                    (0.058, 0.016, 0.013, 0.004),
                    (0.074, 0.004, 0.016, 0.005),
                )
            ],
            "fur",
            only("hips"),
        )
    m.skin(
        tube([(0.11, 0.14, 0), (0.15, 0.19, 0.012), (0.19, 0.25, 0.032)], [0.085, 0.072, 0.062], n=16),
        "fur",
        only("hips"),
    )
    egg(m, (0, 0, 0), (0.084, 0.076, 0.092), 20, on_cat)
    for s in (1, -1):
        egg(m, (0.058, -0.026, s * 0.017), (0.032, 0.024, 0.026), 14, on_cat)
    m.skin(tube(TAIL_OF_CAT, [0.030 - 0.006 * (i / 21) for i in range(22)], n=10), "fur", only("hips"))
    return m


def one_skin(m, fine, left):
    """All of a mould as one skin with nothing inside it, smoothed, in about so many points as are `left` of it."""
    me = bpy.data.meshes.new("one")
    me.from_pydata(m.v, [], m.f)
    ob = bpy.data.objects.new("one", me)
    bpy.context.scene.collection.objects.link(ob)
    re = ob.modifiers.new("one", "REMESH")
    re.mode = "VOXEL"
    re.voxel_size = fine
    sm = ob.modifiers.new("smooth", "SMOOTH")
    sm.iterations = 6
    sm.factor = 0.5
    de = ob.modifiers.new("fewer", "DECIMATE")
    de.ratio = left
    done = ob.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh()
    points, faces = [tuple(v.co) for v in done.vertices], [tuple(p.vertices) for p in done.polygons]
    ob.to_mesh_clear()
    bpy.data.objects.remove(ob)
    return points, faces


def cat_done():
    points, faces = one_skin(cat(), 0.0065, 0.16)
    m = Mould()
    c, n = math.cos(CAT["look"]), math.sin(CAT["look"])
    for p in points:
        d = np.array(p) - np.array(CAT["head"])
        u = (d[0] * c + d[2] * n, d[1], d[2] * c - d[0] * n)
        gaps = [np.linalg.norm(np.array(p) - q) for q in TAIL_OF_CAT]
        k = int(np.argmin(gaps))
        loose = smooth(4, 21, k) if gaps[k] < 0.045 else 0.0
        muzzle = u[0] > 0.045 and u[1] < -0.004 and abs(u[2]) < 0.05
        paw = p[0] > 0.215 and p[1] < 0.07
        chest = p[0] > 0.12 and 0.05 < p[1] < 0.22 and p[2] > 0.0 and p[0] + p[2] > 0.20
        m.add(p, dict(hips=1.0), "pale" if muzzle or paw or chest or loose > 0.93 else "fur", loose)
    m.f = faces

    # Two eyes half shut, and a nose.
    def spot(at, r, part):
        rows = [
            [
                on_cat((at[0] + off, at[1] + math.sin(a) * r[0] * q, at[2] + math.cos(a) * r[1] * q))
                for a in (k / 10 * TAU for k in range(10))
            ]
            for off, q in ((-0.012, 1), (0.001, 1), (0.005, 0.6))
        ]
        m.skin(rows, part, only("hips"))

    for s in (1, -1):
        spot((0.0745, 0.012, s * 0.037), (0.0125, 0.0115), "eye")
    spot((0.088, -0.014, 0), (0.0065, 0.009), "nose")
    outward(m)
    shade(m, None)
    return m


# ------------------------------------------------------------------ out of the mould
def joints_of(who):
    """Where each joint is as they stand."""
    h, nk = who["hips"], who["neck"]
    at = dict(hips=(0, h, 0), chest=(0, h, 0), head=(0.025, nk + 0.055, 0), load=LOAD, tail=TAIL(who))
    for s, n in ((1, "N"), (-1, "F")):
        at.update(
            {
                "thigh" + n: (0, h, s * 0.060),
                "shin" + n: (0, (h + 0.075) / 2, s * 0.062),
                "foot" + n: (0, 0.075, s * 0.050),
                "upper" + n: (-0.005, nk - 0.085, s * 0.135),
                "fore" + n: (-0.005, nk - 0.33, s * 0.178),
                "front" + n: (0, h, 0),
                "back" + n: (0, h, 0),
            }
        )
    return at


def outward(m):
    """Every face turned to the outside of what it is part of: only that side of it is drawn."""
    bm = bmesh.new()
    points = [bm.verts.new(p) for p in m.v]
    for f in m.f:
        if len(set(f)) == len(f) and not bm.faces.get([points[i] for i in f]):
            bm.faces.new([points[i] for i in f])
    bm.verts.index_update()
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    m.f = [tuple(v.index for v in f.verts) for f in bm.faces]
    bm.free()


def shade(m, who):
    """How open each point lies: by rays from it, at rest."""
    pts = [Vector(p) for p in m.v]
    solid = [f for f in m.f if not {"tail", "load"} & m.joint[f[0]].keys()]
    tree = BVHTree.FromPolygons(pts, solid)
    normals = [Vector((0, 0, 0)) for _ in pts]
    for f in m.f:
        a, b, c = pts[f[0]], pts[f[1]], pts[f[2]]
        n = (b - a).cross(c - a)
        if len(f) == 4:
            n += (c - a).cross(pts[f[3]] - a)
        for i in f:
            normals[i] += n
    rnd = random.Random(1)
    dirs = []
    for i in range(48):
        u, v = (i + 0.5) / 48, i * 0.61803 % 1
        r = math.sqrt(u)
        a = TAU * v
        dirs.append((r * math.cos(a), r * math.sin(a), math.sqrt(1 - u)))
    for i, p in enumerate(pts):
        if {"tail", "load"} & m.joint[i].keys():
            continue
        n = normals[i]
        if n.length < 1e-12:
            continue
        n = n.normalized()
        t = n.orthogonal().normalized()
        b = n.cross(t)
        open_ = 0
        for x, y, z in dirs:
            hit = tree.ray_cast(p + n * 0.004, t * x + b * y + n * z, 0.26)
            open_ += 1 if hit[0] is None else min(hit[3] / 0.26, 1) * 0.8
        m.stuff[i][1] = open_ / len(dirs)


def facing(m, who):
    """Which way each point faces: as its shape has it, but hair and a face mostly as the round of the head does, so the light lies on them in one piece."""
    normals = np.zeros((len(m.v), 3))
    pts = np.array(m.v, float)
    for f in m.f:
        n = np.cross(pts[f[1]] - pts[f[0]], pts[f[2]] - pts[f[0]])
        if len(f) == 4:
            n += np.cross(pts[f[2]] - pts[f[0]], pts[f[3]] - pts[f[0]])
        for i in f:
            normals[i] += n
    normals /= np.linalg.norm(normals, axis=1, keepdims=True) + 1e-12
    if who is CAT:
        return normals
    middle = np.array(who["face"])
    for i, (part, _, loose) in enumerate(m.stuff):
        if part == PART["scarf"] and "tail" in m.joint[i]:
            normals[i] = (0, 0, math.copysign(1, pts[i][2]))
            continue
        if part == PART["hair"]:
            much = 0.72
        elif part == PART["skin"] and m.v[i][1] > who["neck"] + 0.05:
            much = 0.6
        else:
            continue
        out = pts[i] - middle
        # Below the head hair falls straight, and faces out from there.
        out[1] *= smooth(-0.16, 0.0, out[1]) if out[1] < 0 and part == PART["hair"] else 1
        out /= np.linalg.norm(out) + 1e-9
        # What faces in stays so.
        if normals[i].dot(out) < -0.2:
            continue
        n = normals[i] * (1 - much) + out * much
        normals[i] = n / (np.linalg.norm(n) + 1e-9)
    return normals


def mesh_of(m, name, who):
    me = bpy.data.meshes.new(name)
    me.from_pydata([(x, -z, y) for x, y, z in m.v], [], m.f)
    me.validate()
    for poly in me.polygons:
        poly.use_smooth = True
    me.normals_split_custom_set_from_vertices([(x, -z, y) for x, y, z in facing(m, who)])
    b = me.attributes.new("_STUFF", "FLOAT_VECTOR", "POINT")
    b.data.foreach_set("vector", [float(c) for s in m.stuff for c in s])
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def rigged(ob, m, who):
    """Hung on a skeleton, every joint of it a bone by name."""
    arm = bpy.data.armatures.new(who["name"] + "-bones")
    rig = bpy.data.objects.new(who["name"] + "-rig", arm)
    bpy.context.scene.collection.objects.link(rig)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="EDIT")
    for name, (x, y, z) in joints_of(who).items():
        bone = arm.edit_bones.new(name)
        bone.head = (x, -z, y)
        bone.tail = (x, -z, y + 0.06)
    for name, parent in PARENT.items():
        arm.edit_bones[name].parent = arm.edit_bones[parent]
    bpy.ops.object.mode_set(mode="OBJECT")
    groups = {name: ob.vertex_groups.new(name=name) for name in JOINTS}
    for i, weights in enumerate(m.joint):
        for name, w in weights.items():
            if w > 0.004:
                groups[name].add([i], w, "REPLACE")
    ob.parent = rig
    ob.modifiers.new("rig", "ARMATURE").object = rig


# What each has on their head, and what with them.
WEARS = dict(her=(hair_her,), him=(hair_him,), child=(hair_child, hat_child), keeper=(hair_him, cap_keeper))
HAS = dict(
    her=lambda m, who: case(m),
    him=None,
    child=lambda m, who: (satchel(m, who), balloon(m)),
    keeper=lambda m, who: lantern(m),
)


def build(who):
    m = Mould()
    head(m, who)
    for worn in WEARS[who["name"]]:
        worn(m, who)
    # All of a head is larger from where it sits on the neck, but for the neck.
    nk, k = who["neck"] + 0.055, who["large"]
    if k != 1:
        for i, (x, y, z) in enumerate(m.v):
            by = lerp(1, k, smooth(nk - 0.03, nk + 0.02, y))
            m.v[i] = (0.025 + (x - 0.025) * by, nk + (y - nk) * by, z * by)
        who["face"] = (0.025, nk + 0.13 * k, 0.0)
    legs(m, who)
    coat(m, who)
    arms(m, who)
    scarf(m, who)
    if HAS[who["name"]]:
        HAS[who["name"]](m, who)
    outward(m)
    shade(m, who)
    return m


INK = {
    "her": dict(
        skin="ffd4bd",
        hair="40263f",
        coat="ed453f",
        legs="403357",
        shoes="733b38",
        scarf="fff2db",
        case="b56640",
        strap="f5d6a1",
        trim="c52f3a",
        sole="3a2330",
        metal="f2c66b",
    ),
    "child": dict(
        skin="ffd4bd",
        hair="5a3a34",
        coat="5f9fd8",
        legs="f4f0ee",
        shoes="40365c",
        scarf="fff2db",
        case="d8404a",
        strap="d8404a",
        trim="ffd24a",
        sole="2b2440",
        metal="f2c66b",
        toy="ff5a4f",
    ),
    "keeper": dict(
        skin="f2c3a4",
        hair="b9b4c2",
        coat="f3ead8",
        legs="2f3354",
        shoes="2b2440",
        scarf="3c4a86",
        case="b56640",
        strap="f5d6a1",
        trim="2f3a72",
        sole="2b2440",
        metal="f2c66b",
        lamp="ffd27a",
    ),
    "cat": dict(fur="f0a04c", pale="fff0dc", nose="d9706a", eye="2a1a2e"),
    "him": dict(
        skin="faccb0",
        hair="2e2942",
        coat="385299",
        legs="575475",
        shoes="f0ebf0",
        scarf="f7b84d",
        case="b56640",
        strap="f5d6a1",
        trim="2b3f7d",
        sole="c9c5d6",
        metal="d8dbe8",
    ),
}


def preview(objs):
    sc = bpy.context.scene
    for ob, who in objs:
        me = ob.data
        st = np.zeros(len(me.vertices) * 3)
        me.attributes["_STUFF"].data.foreach_get("vector", st)
        st = st.reshape(-1, 3)
        names = {v: k for k, v in PART.items()}
        for p in sorted(PART.values()):
            mat = bpy.data.materials.new(f"{who['name']}-{names[p]}")
            mat.use_nodes = True
            mat.use_backface_culling = True
            h = INK[who["name"]].get(names[p], "ffffff")
            c = [(int(h[i : i + 2], 16) / 255) ** 2.2 for i in (0, 2, 4)]
            bs = mat.node_tree.nodes["Principled BSDF"]
            bs.inputs["Base Color"].default_value = (*c, 1)
            bs.inputs["Roughness"].default_value = 0.75
            me.materials.append(mat)
        for poly in me.polygons:
            poly.material_index = int(st[poly.vertices[0]][0]) - 1
    w = bpy.data.worlds.new("w")
    sc.world = w
    w.use_nodes = True
    w.node_tree.nodes["Background"].inputs[0].default_value = (0.55, 0.6, 0.85, 1)
    w.node_tree.nodes["Background"].inputs[1].default_value = 0.7
    sun = bpy.data.objects.new("sun", bpy.data.lights.new("sun", "SUN"))
    sun.data.energy = 3.2
    sun.data.angle = 0.02
    sun.data.color = (1, 0.86, 0.7)
    sun.rotation_euler = (math.radians(52), math.radians(8), math.radians(38))
    sc.collection.objects.link(sun)
    cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
    sc.collection.objects.link(cam)
    sc.camera = cam
    cam.data.type = "ORTHO"
    sc.render.engine = "CYCLES"
    sc.cycles.samples = 12
    sc.cycles.use_denoising = False
    sc.view_settings.view_transform = "Standard"
    sc.render.film_transparent = False

    def shoot(name, at, turn, size, res):
        r = math.radians(turn)
        d = Vector((math.sin(r), -math.cos(r), 0.06)).normalized()
        cam.location = Vector(at) + d * 6
        cam.rotation_euler = (-d).to_track_quat("-Z", "Y").to_euler()
        cam.data.ortho_scale = size
        sc.render.resolution_x, sc.render.resolution_y = res
        sc.render.filepath = f"{OUT}/{name}.png"
        bpy.ops.render.render(write_still=True)

    for ob, _ in objs:
        ob.hide_render = True
    for ob, who in [o for o in objs if o[1] is CAT or "cat" not in ARGS]:
        ob.hide_render = False
        copies = []
        for k, turn in enumerate((0, 40, 90, 180, 300)):
            c = ob.copy()
            c.location = (k * 0.95, 0, 0)
            c.rotation_euler = (0, 0, -math.radians(turn))
            sc.collection.objects.link(c)
            copies.append(c)
        ob.hide_render = True
        for c in copies:
            c.hide_render = False
        if who is CAT:
            for k, c in enumerate(copies):
                c.location = (k * 0.62, 0, 0)
            shoot("cat", (1.24, 0, 0.06), 0, 3.1, (1960, 440))
            for c in copies:
                bpy.data.objects.remove(c)
            continue
        shoot(f"body-{who['name']}", (1.9, 0, 0.88), 0, 4.9, (1960, 760))
        for k, c in enumerate(copies):
            c.location = (k * 0.42, 0, 0)
        shoot(f"head-{who['name']}", (0.84, 0, who["neck"] + 0.13), 0, 2.12, (1960, 480))
        for c in copies:
            bpy.data.objects.remove(c)


bpy.ops.wm.read_factory_settings(use_empty=True)
objs = []
asked = [who for who in FOLK if who["name"] in ARGS]
for who in asked or FOLK:
    m = build(who)
    ob = mesh_of(m, who["name"], who)
    rigged(ob, m, who)
    objs.append((ob, who))
    print(who["name"], len(m.v), "points", sum(len(f) - 2 for f in m.f), "triangles")
if not asked:
    m = cat_done()
    objs.append((mesh_of(m, "cat", CAT), CAT))
    print("cat", len(m.v), "points", sum(len(f) - 2 for f in m.f), "triangles")
bpy.ops.export_scene.gltf(
    filepath=f"{OUT}/folk.glb",
    export_format="GLB",
    export_attributes=True,
    export_materials="NONE",
    export_normals=True,
    export_texcoords=False,
    export_yup=True,
    export_animations=False,
    export_skins=True,
    export_rest_position_armature=True,
)
if "preview" in ARGS:
    preview(objs)
