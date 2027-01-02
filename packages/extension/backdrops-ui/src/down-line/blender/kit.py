"""What stands on the land, modelled once each: y up from the ground, front to +z, about one house to the unit.

Windows are not modelled: a wall says how many it has across and up (`on`), and the painter draws them, so they never shimmer however far off.
"""

import math, random
import numpy as np
from mathutils import Vector, noise as mnoise
from mathutils.bvhtree import BVHTree

TAU = math.tau
PARTS = (
    "wall",
    "side",
    "roof",
    "glass",
    "door",
    "trim",
    "wood",
    "metal",
    "stone",
    "lamp",
    "leaf",
    "trunk",
    "sail",
    "hull",
    "red",
    "white",
    "dark",
    "bloom",
    "awning",
    "sign",
    "beacon",
    "silk",
    "rail",
    "house",
    "office",
    "band",
)
PART = {n: i for i, n in enumerate(PARTS)}


class Kit:
    def __init__(self, seed=1):
        self.v, self.n, self.part, self.on, self.f = [], [], [], [], []
        self.rnd = random.Random(seed)
        self.at = lambda p: p

    def face(self, pts, part, on=(0.0, 0.0), normals=None):
        pts = [self.at(p) for p in pts]
        a, b, c = (Vector(pts[i]) for i in (0, 1, 2))
        n = (b - a).cross(c - a)
        if n.length < 1e-9 and len(pts) > 3:
            n = (c - a).cross(Vector(pts[3]) - a)
        n = tuple(n.normalized())
        i = len(self.v)
        for k, p in enumerate(pts):
            self.v.append(tuple(p))
            self.n.append(normals[k] if normals else n)
            self.part.append(PART[part])
            self.on.append(on[k] if isinstance(on[0], tuple) else on)
        self.f += [(i, i + k, i + k + 1) for k in range(1, len(pts) - 1)]

    def box(self, c, h, part, top=None, skip="", taper=0.0):
        (x, y, z), (a, b, d) = c, h
        t = 1 - taper
        a2, d2 = a * t, d * t
        P = lambda i, j, k: (x + (a2 if j > 0 else a) * i, y + b * j, z + (d2 if j > 0 else d) * k)
        for name, q in dict(
            f=((-1, -1, 1), (1, -1, 1), (1, 1, 1), (-1, 1, 1)),
            b=((1, -1, -1), (-1, -1, -1), (-1, 1, -1), (1, 1, -1)),
            r=((1, -1, 1), (1, -1, -1), (1, 1, -1), (1, 1, 1)),
            l=((-1, -1, -1), (-1, -1, 1), (-1, 1, 1), (-1, 1, -1)),
            t=((-1, 1, 1), (1, 1, 1), (1, 1, -1), (-1, 1, -1)),
            u=((-1, -1, -1), (1, -1, -1), (1, -1, 1), (-1, -1, 1)),
        ).items():
            if name not in skip:
                self.face([P(*p) for p in q], top if name == "t" and top else part)

    def round(self, rows, part, n=10, smooth=True, at=(0, 0, 0), caps=True, on=(0.0, 0.0)):
        """Turned on a lathe: rows of (radius, height)."""
        ring = lambda r, y: [
            (at[0] + r * math.cos(k / n * TAU), at[1] + y, at[2] - r * math.sin(k / n * TAU))
            for k in range(n)
        ]
        for (r0, y0), (r1, y1) in zip(rows, rows[1:]):
            lo, hi = ring(r0, y0), ring(r1, y1)
            s = Vector((y1 - y0, r0 - r1))
            s = s.normalized() if s.length else Vector((1, 0))
            for k in range(n):
                j = (k + 1) % n
                N = lambda q: (math.cos(q / n * TAU) * s.x, s.y, -math.sin(q / n * TAU) * s.x)
                self.face(
                    [lo[k], lo[j], hi[j], hi[k]] if r1 > 1e-4 else [lo[k], lo[j], hi[k]],
                    part if isinstance(part, str) else part(k),
                    on,
                    ([N(k), N(k + 1), N(k + 1), N(k)] if r1 > 1e-4 else [N(k), N(k + 1), N(k + 0.5)])
                    if smooth
                    else None,
                )
        if caps and rows[-1][0] > 1e-4:
            self.face(ring(*rows[-1]), part if isinstance(part, str) else part(0))

    def windows(self, c, right, up, out, w, h, cols, rows, part="house", door=False):
        """A wall `w` by `h` about `c` with so many windows, as a face that counts them; past the first and the last it is wall."""
        c, right, up, out = (Vector(q) for q in (c, right, up, out))
        m = 0.16
        self.face(
            [tuple(c + right * x * w / 2 + up * y * h / 2) for x, y in ((-1, -1), (1, -1), (1, 1), (-1, 1))],
            part,
            ((-m, -m), (cols + m, -m), (cols + m, rows + m), (-m, rows + m)),
        )
        if door:
            d = w / cols * 0.3
            x = (cols // 2 + 0.5) * w / cols - w / 2
            self.face(
                [
                    tuple(c + right * (x + i * d) + up * (-h / 2 + j * h / rows * 0.74) + out * 0.012)
                    for i, j in ((-1, 0), (1, 0), (1, 1), (-1, 1))
                ],
                "door",
            )

    def walls(self, c, h, rows, per=0.3, part="house", door=False):
        """A straight body with windows all round it. `c` its middle, `h` its half sides."""
        (x, y, z), (a, b, d) = c, h
        self.box(c, h, "wall", skip="ufbrl")
        cols = lambda w: max(1, round(w * 2 / per))
        self.windows((x, y, z + d), (1, 0, 0), (0, 1, 0), (0, 0, 1), a * 2, b * 2, cols(a), rows, part, door)
        self.windows((x, y, z - d), (-1, 0, 0), (0, 1, 0), (0, 0, -1), a * 2, b * 2, cols(a), rows, part)
        self.windows((x + a, y, z), (0, 0, -1), (0, 1, 0), (1, 0, 0), d * 2, b * 2, cols(d), rows, part)
        self.windows((x - a, y, z), (0, 0, 1), (0, 1, 0), (-1, 0, 0), d * 2, b * 2, cols(d), rows, part)

    def gable(self, c, a, d, rise, over=0.07, thick=0.035, hip=0.0, part="roof", gables="wall"):
        """A ridge along x over a body `a` by `d` (half sides), its foot at `c`; `hip` draws the ridge's ends in."""
        x, y, z = c
        A, D = a + over, d + over
        drop = rise * over / d
        g = a * hip
        for s in (1, -1):
            e = [
                (x - A * s, y - drop, z + D * s),
                (x + A * s, y - drop, z + D * s),
                (x + (A - g * 1.2) * s, y + rise, z),
                (x - (A - g * 1.2) * s, y + rise, z),
            ]
            u = [(p, q + thick, r) for p, q, r in e]
            self.face(u, part)
            self.face([e[3], e[2], e[1], e[0]], "side")
            self.face([e[0], e[1], u[1], u[0]], "trim")
            if hip:
                q = [
                    (x + A * s, y - drop, z + D * s),
                    (x + A * s, y - drop, z - D * s),
                    (x + (A - g * 1.2) * s, y + rise, z),
                ]
                self.face([(p, v + thick, r) for p, v, r in q], part)
            else:
                self.face([e[1], e[2], u[2], u[1]], "trim")
                self.face([e[3], e[0], u[0], u[3]], "trim")
                self.face(
                    [(x + a * s, y, z + d * s), (x + a * s, y, z - d * s), (x + a * s, y + rise, z)], gables
                )
        self.box((x, y + rise + thick, z), (A - g * 1.2, 0.018, 0.03), "trim")

    def lump(self, c, r, part, seed=0, rough=0.25, n=7, flat=1.0, low=-0.5):
        """A crown of leaves."""
        rows = [low + (1 - low) * i / n for i in range(n + 1)]
        c = Vector(c)
        m = n * 2

        def p(i, k):
            y = rows[i]
            s = math.sqrt(max(0, 1 - y * y))
            d = Vector((s * math.cos(k / m * TAU), y, -s * math.sin(k / m * TAU)))
            return d * (1 + (mnoise.noise(d * 2.3 + Vector((seed * 7.3, 0, 0)))) * rough * 2), d

        for i in range(n):
            for k in range(m):
                q = [p(i, k), p(i, k + 1), p(i + 1, k + 1), p(i + 1, k)]
                q = q[:3] if i == n - 1 else q
                self.face(
                    [tuple(c + Vector((v.x * r, v.y * r * flat, v.z * r))) for v, _ in q],
                    part,
                    (seed % 1, rows[i]),
                    [tuple(d) for _, d in q],
                )

    def shade(self, ground=True, reach=1.4, rays=40):
        """How much of the sky every corner sees past the rest of it, and past the ground."""
        v = [Vector(p) for p in self.v]
        tree = BVHTree.FromPolygons(v, self.f, epsilon=0)
        mid = {}
        for f in self.f:
            m = (v[f[0]] + v[f[1]] + v[f[2]]) / 3
            for i in f:
                mid.setdefault(i, m)
        out = []
        seen = {}
        for i, p in enumerate(v):
            n = Vector(self.n[i])
            key = tuple(round(c, 3) for c in (*p, *n))
            if key not in seen:
                q = p + (mid.get(i, p) - p) * 0.06 + n * 0.01
                t = n.orthogonal().normalized()
                b = n.cross(t)
                s = 0
                for k in range(rays):
                    u = (k + 0.5) / rays
                    a = k * 2.39996
                    r = math.sqrt(u)
                    d = t * r * math.cos(a) + b * r * math.sin(a) + n * math.sqrt(1 - u)
                    if ground and d.y < -0.05 and q.y < reach:
                        s += 0.35
                        continue
                    hit = tree.ray_cast(q, d, reach)
                    s += 1 if hit[0] is None else 0.7 * min(hit[3] / reach, 1)
                seen[key] = s / rays
            out.append(seen[key])
        self.open = out
        return self

    def arrays(self):
        return dict(
            v=np.array(self.v),
            n=np.array(self.n),
            part=np.array(self.part),
            on=np.array(self.on, float),
            open=np.array(getattr(self, "open", [1.0] * len(self.v))),
            f=np.array(self.f),
        )


# ------------------------------------------------------------------ houses
def house(
    seed,
    a=0.46,
    d=0.34,
    h=0.62,
    rise=0.3,
    rows=2,
    hip=0.0,
    turn_=False,
    annex=False,
    balcony=False,
    stack=True,
):
    k = Kit(seed)
    k.box((0, 0.03, 0), (a + 0.03, 0.03, d + 0.03), "stone", skip="u")
    k.walls((0, 0.06 + h / 2, 0), (a, h / 2, d), rows, 0.27, door=True)
    k.gable((0, 0.06 + h, 0), a, d, rise, hip=hip)
    if stack:
        k.box((a * 0.5, h + rise * 0.95, -d * 0.35), (0.05, 0.14, 0.05), "stone", skip="u")
        k.box((a * 0.5, h + rise * 0.95 + 0.15, -d * 0.35), (0.062, 0.018, 0.062), "trim")
    if annex:
        s = 1 if seed % 2 else -1
        k.walls((s * (a + 0.16), 0.06 + h * 0.26, 0.05), (0.17, h * 0.26, d * 0.7), 1, 0.24)
        k.box((s * (a + 0.16), 0.06 + h * 0.54, 0.05), (0.2, 0.025, d * 0.7 + 0.05), "roof")
    if balcony:
        k.box((0, 0.06 + h * 0.5, d + 0.07), (a * 0.7, 0.014, 0.075), "trim")
        k.box((0, 0.06 + h * 0.5 + 0.07, d + 0.14), (a * 0.7, 0.055, 0.008), "rail")
    k.box((-a * 0.55, 0.06 + h * 0.3, d + 0.06), (0.14, 0.008, 0.07), "awning") if seed % 3 == 0 else None
    return k.shade()


def shop(seed):
    k = Kit(seed)
    k.walls((0, 0.36, 0), (0.5, 0.3, 0.38), 2, 0.25, door=True)
    k.box((0, 0.03, 0), (0.53, 0.03, 0.41), "stone", skip="u")
    k.box((0, 0.69, 0), (0.53, 0.03, 0.41), "trim")
    k.box((0, 0.74, 0), (0.5, 0.03, 0.38), "roof", skip="u")
    k.face([(-0.48, 0.36, 0.385), (-0.48, 0.28, 0.56), (0.48, 0.28, 0.56), (0.48, 0.36, 0.385)], "awning")
    k.face([(-0.48, 0.36, 0.384), (0.48, 0.36, 0.384), (0.48, 0.28, 0.555), (-0.48, 0.28, 0.555)], "awning")
    sign(k, (0.2, 0.84, 0.3), (0.24, 0.08, 0.02))
    k.box((-0.3, 0.82, -0.15), (0.1, 0.06, 0.1), "metal")
    return k.shade()


def flats(seed, a=0.62, d=0.4, floors=5):
    k = Kit(seed)
    h = floors * 0.3
    k.box((0, 0.03, 0), (a + 0.04, 0.03, d + 0.04), "stone", skip="u")
    k.walls((0, 0.06 + h / 2, 0), (a, h / 2, d), floors, 0.25, "office", door=True)
    for i in range(1, floors):
        k.box((0, 0.06 + i * 0.3, d + 0.055), (a * 0.94, 0.012, 0.055), "trim")
        k.box((0, 0.06 + i * 0.3 + 0.055, d + 0.105), (a * 0.94, 0.045, 0.006), "rail")
    k.box((0, 0.07 + h, 0), (a + 0.03, 0.03, d + 0.03), "trim")
    k.box((-a * 0.45, 0.2 + h, -d * 0.2), (0.16, 0.11, 0.15), "side", top="roof", skip="u")
    k.round([(0.09, 0), (0.09, 0.16), (0, 0.2)], "metal", 8, at=(a * 0.5, 0.1 + h, -d * 0.3))
    return k.shade()


def sign(k, c, h, hue=0.0, twinkle=0.0):
    """A board of light: of one colour with the rest of its building, or `hue` round from it; `twinkle`, how far it comes and goes."""
    (x, y, z), (a, b, d) = c, h
    on = (hue, twinkle)
    P = lambda i, j, l: (x + a * i, y + b * j, z + d * l)
    for q in (
        ((-1, -1, 1), (1, -1, 1), (1, 1, 1), (-1, 1, 1)),
        ((1, -1, -1), (-1, -1, -1), (-1, 1, -1), (1, 1, -1)),
        ((1, -1, 1), (1, -1, -1), (1, 1, -1), (1, 1, 1)),
        ((-1, -1, -1), (-1, -1, 1), (-1, 1, 1), (-1, 1, -1)),
        ((-1, 1, 1), (1, 1, 1), (1, 1, -1), (-1, 1, -1)),
    ):
        k.face([P(*p) for p in q], "sign", on)


def tower(seed, steps, per=0.27, crown="flat"):
    """A tall one: bodies one on another, each (half width, half depth, floors)."""
    k = Kit(seed)
    a, d, floors = steps[0]
    tall = floors * 0.27
    for s in (1, -1):
        sign(k, (s * (a + 0.12), tall * 0.62, s * d * 0.5), (0.1, tall * 0.27, 0.13), 0.0, 0.25)
    y = 0.0
    for i, (a, d, floors) in enumerate(steps):
        h = floors * 0.27
        k.walls((0, y + h / 2, 0), (a, h / 2, d), floors, per, "office")
        y += h
        if i == len(steps) - 1:
            sign(k, (0, y - 0.07, 0), (a + 0.03, 0.07, d + 0.03))
        k.box((0, y + 0.02, 0), (a + 0.025, 0.02, d + 0.025), "trim")
        y += 0.04
    if crown == "mast":
        k.box((0, y + 0.15, 0), (a * 0.5, 0.15, d * 0.5), "metal", skip="u")
        k.round([(0.035, 0), (0.02, 1.5), (0, 1.9)], "white", 5, at=(0, y + 0.3, 0))
        k.round([(0.13, 0), (0.13, 0.24)], "beacon", 6, at=(0, y + 2.1, 0))
    if crown == "slant":
        k.face([(-a, y, d), (a, y, d), (a, y + 0.9, -d), (-a, y + 0.9, -d)], "metal")
        k.round([(0.13, 0), (0.13, 0.24)], "beacon", 6, at=(0, y + 0.9, 0.12 - d))
        k.face([(a, y, d), (a, y, -d), (a, y + 0.9, -d)], "side")
        k.face([(-a, y, -d), (-a, y, d), (-a, y + 0.9, -d)], "side")
        k.face([(a, y, -d), (-a, y, -d), (-a, y + 0.9, -d), (a, y + 0.9, -d)], "side")
    if crown == "flat":
        k.box((a * 0.3, y + 0.1, 0), (a * 0.4, 0.1, d * 0.5), "metal", skip="u")
    return k.shade(reach=2.2, rays=28)


def mast(seed):
    """A lattice tower in red and white, as tall as the hills."""
    k = Kit(seed)
    H = 9.0
    foot = lambda y: 0.12 + 1.15 * (1 - y / H) ** 2.4
    ys = [H * (i / 11) ** 0.92 for i in range(12)]

    def strut(p, q, r, part):
        p, q = Vector(p), Vector(q)
        d = (q - p).normalized()
        u = d.orthogonal().normalized()
        w = d.cross(u)
        ring = lambda c: [
            tuple(c + u * r * math.cos(i / 4 * TAU) + w * r * math.sin(i / 4 * TAU)) for i in range(4)
        ]
        lo, hi = ring(p), ring(q)
        for i in range(4):
            k.face([lo[i], lo[(i + 1) % 4], hi[(i + 1) % 4], hi[i]], part)

    for i, (a, b) in enumerate(zip(ys, ys[1:])):
        part = "white" if (i // 2) % 2 else "red"
        A, B = foot(a), foot(b)
        for s in range(4):
            c0, c1 = (
                ((1, 1), (-1, 1), (-1, -1), (1, -1))[s],
                ((1, 1), (-1, 1), (-1, -1), (1, -1))[(s + 1) % 4],
            )
            p = lambda c, r, y: (c[0] * r, y, c[1] * r)
            strut(p(c0, A, a), p(c0, B, b), 0.05, part)
            strut(p(c0, A, a), p(c1, B, b), 0.022, part)
            strut(p(c1, A, a), p(c0, B, b), 0.022, part)
            strut(p(c0, B, b), p(c1, B, b), 0.024, part)
    for y, r in ((3.4, 0.68), (6.0, 0.4)):
        k.box((0, y, 0), (r, 0.17, r), "white")
        k.windows((0, y, r), (1, 0, 0), (0, 1, 0), (0, 0, 1), r * 1.9, 0.2, 5, 1, "band")
        k.windows((r, y, 0), (0, 0, -1), (0, 1, 0), (1, 0, 0), r * 1.9, 0.2, 5, 1, "band")
        k.windows((-r, y, 0), (0, 0, 1), (0, 1, 0), (-1, 0, 0), r * 1.9, 0.2, 5, 1, "band")
    k.round([(0.07, H), (0.04, H + 1.6), (0, H + 2)], "red", 5)
    k.round([(0.14, H + 1.9), (0.14, H + 2.1)], "beacon", 6)
    [k.round([(0.1, 0), (0.1, 0.16)], "beacon", 5, at=(s * 0.7, 3.6, s * 0.7)) for s in (1, -1)]
    k.open = [1.0] * len(k.v)
    return k


def streetlamp(seed):
    k = Kit(seed)
    k.round([(0.05, 0), (0.035, 0.95)], "metal", 5, caps=False)
    k.round([(0.06, 0.95), (0.13, 1.06), (0.12, 1.22), (0, 1.3)], "lamp", 6)
    k.open = [1.0] * len(k.v)
    return k


def lighthouse(seed):
    k = Kit(seed)
    k.round([(0.62, 0), (0.6, 0.12)], "stone", 14)
    bands = 6
    r = lambda y: 0.4 - 0.15 * (y / 3.3) ** 0.8
    for i in range(bands):
        a, b = 0.12 + i * 0.53, 0.12 + (i + 1) * 0.53
        k.round([(r(a), a), (r(b), b)], "red" if i % 2 else "white", 14, caps=False)
    for i in range(3):
        y = 0.7 + i * 0.95
        k.windows((0, y, r(y) + 0.005), (1, 0, 0), (0, 1, 0), (0, 0, 1), 0.12, 0.2, 1, 1)
    k.round([(0.4, 3.3), (0.42, 3.34), (0.42, 3.4)], "trim", 14)
    k.round([(0.4, 3.4), (0.4, 3.56)], "rail", 14, caps=False)
    k.round([(0.2, 3.4), (0.2, 3.86)], "lamp", 10, caps=False)
    k.round([(0.27, 3.86), (0.16, 4.02), (0.03, 4.14), (0, 4.34)], "red", 12)
    k.walls((0.72, 0.32, 0.1), (0.3, 0.2, 0.24), 1, 0.24, door=True)
    k.gable((0.72, 0.52, 0.1), 0.3, 0.24, 0.2)
    return k.shade()


def torii(seed):
    k = Kit(seed)
    for s in (-1, 1):
        k.round([(0.17, 0), (0.14, 0.3), (0.125, 2.5)], "red", 9, at=(s * 0.95, 0, 0))
        k.round([(0.2, 0), (0.2, 0.34)], "dark", 9, at=(s * 0.95, 0, 0))
        [k.round([(0.07, 0), (0.06, 1.1)], "red", 6, at=(s * 0.95, 0, z)) for z in (-0.42, 0.42)]
        k.box((s * 0.95, 0.95, 0), (0.05, 0.05, 0.5), "red")
    k.box((0, 2.08, 0), (1.22, 0.09, 0.09), "red")
    k.box((0, 2.3, 0), (0.09, 0.14, 0.07), "dark")
    n = 10
    for part, y, hh, dd in (("red", 2.56, 0.08, 0.15), ("dark", 2.68, 0.05, 0.2)):
        for i in range(n):
            x0, x1 = -1.5 + 3 * i / n, -1.5 + 3 * (i + 1) / n
            up = lambda x: 0.2 * abs(x / 1.5) ** 2.4
            [
                k.face(q, part)
                for q in (
                    [
                        (x0, y - hh + up(x0), dd),
                        (x1, y - hh + up(x1), dd),
                        (x1, y + hh + up(x1), dd),
                        (x0, y + hh + up(x0), dd),
                    ],
                    [
                        (x1, y - hh + up(x1), -dd),
                        (x0, y - hh + up(x0), -dd),
                        (x0, y + hh + up(x0), -dd),
                        (x1, y + hh + up(x1), -dd),
                    ],
                    [
                        (x0, y + hh + up(x0), dd),
                        (x1, y + hh + up(x1), dd),
                        (x1, y + hh + up(x1), -dd),
                        (x0, y + hh + up(x0), -dd),
                    ],
                    [
                        (x0, y - hh + up(x0), -dd),
                        (x1, y - hh + up(x1), -dd),
                        (x1, y - hh + up(x1), dd),
                        (x0, y - hh + up(x0), dd),
                    ],
                )
            ]
    return k.shade()


def pagoda(seed):
    k = Kit(seed)
    y = 0.15
    k.box((0, 0.075, 0), (0.95, 0.075, 0.95), "stone", skip="u")
    for i in range(5):
        a = 0.55 - i * 0.07
        k.walls((0, y + 0.22, 0), (a, 0.22, a), 1, 0.3)
        y += 0.44
        w = a + 0.36 - i * 0.03
        n = 6
        for s in range(4):
            t = s / 4 * TAU
            rot = lambda p: (
                p[0] * math.cos(t) + p[2] * math.sin(t),
                p[1],
                -p[0] * math.sin(t) + p[2] * math.cos(t),
            )
            lift = lambda q: 0.09 * abs(q) ** 3
            for j in range(n):
                q0, q1 = -1 + 2 * j / n, -1 + 2 * (j + 1) / n
                k.face(
                    [
                        rot(p)
                        for p in (
                            (q0 * w, y + lift(q0), w),
                            (q1 * w, y + lift(q1), w),
                            (q1 * a * 0.8, y + 0.24, a * 0.8),
                            (q0 * a * 0.8, y + 0.24, a * 0.8),
                        )
                    ],
                    "roof",
                )
                k.face(
                    [
                        rot(p)
                        for p in (
                            (q0 * a * 0.8, y + 0.02, a * 0.8),
                            (q1 * a * 0.8, y + 0.02, a * 0.8),
                            (q1 * w, y - 0.03 + lift(q1), w),
                            (q0 * w, y - 0.03 + lift(q0), w),
                        )
                    ],
                    "red",
                )
                k.face(
                    [
                        rot(p)
                        for p in (
                            (q0 * w, y - 0.03 + lift(q0), w),
                            (q1 * w, y - 0.03 + lift(q1), w),
                            (q1 * w, y + lift(q1), w),
                            (q0 * w, y + lift(q0), w),
                        )
                    ],
                    "trim",
                )
        y += 0.22
    k.round([(0.05, y), (0.03, y + 0.7), (0.07, y + 0.72), (0, y + 0.95)], "metal", 6)
    return k.shade()


def mill(seed):
    """Its sails are their own (`vanes`)."""
    k = Kit(seed)
    k.round([(0.5, 0), (0.46, 0.3), (0.32, 1.7)], "white", 12, caps=False)
    k.round([(0.36, 1.7), (0.3, 1.86), (0.1, 2.1), (0, 2.14)], "roof", 12)
    [
        k.windows((0, y, 0.45 - y * 0.08), (1, 0, 0), (0, 1, 0), (0, 0, 1), 0.16, 0.2, 1, 1)
        for y in (0.75, 1.3)
    ]
    k.box((0, 0.22, 0.46), (0.1, 0.2, 0.03), "door")
    return k.shade()


def vanes(seed):
    k = Kit(seed)
    for i in range(4):
        t = i / 4 * TAU
        rot = lambda p: (
            p[0] * math.cos(t) - p[1] * math.sin(t),
            p[0] * math.sin(t) + p[1] * math.cos(t),
            p[2],
        )
        k.at = rot
        k.box((0, 0.68, 0.02), (0.016, 0.68, 0.016), "wood")
        k.face([(0.02, 0.25, 0.02), (0.24, 0.25, 0.05), (0.24, 1.34, 0.05), (0.02, 1.34, 0.02)], "sail")
        k.face([(0.02, 1.34, 0.015), (0.24, 1.34, 0.045), (0.24, 0.25, 0.045), (0.02, 0.25, 0.015)], "sail")
    k.at = lambda p: p
    k.round([(0.05, -0.04), (0.05, 0.06)], "metal", 6)
    k.open = [1.0] * len(k.v)
    return k


# ------------------------------------------------------------------ green things
def tree(seed, part="leaf", tall=1.0):
    k = Kit(seed)
    r = random.Random(seed)
    k.round([(0.055, 0), (0.035, 0.34 * tall)], "trunk", 4, caps=False)
    k.lump((0, 0.52 * tall, 0), 0.33, part, seed + 0.2, 0.2, 4, 0.9)
    for i in range(3):
        t = i / 3 * TAU + r.random()
        k.lump(
            (math.cos(t) * 0.2, (0.4 + r.random() * 0.2) * tall, math.sin(t) * 0.2),
            0.21 + r.random() * 0.06,
            part,
            seed + i * 0.3 + 0.4,
            0.2,
            3,
            0.9,
        )
    return k.shade(reach=0.8)


def bush(seed, part="leaf", tall=1.0):
    """A tree so far off that it is one crown."""
    k = Kit(seed)
    k.lump((0, 0.44 * tall, 0), 0.4, part, seed + 0.2, 0.16, 3, 0.95)
    return k.shade(reach=0.8)


def fir(seed):
    k = Kit(seed)
    k.round([(0.24, 0.08), (0.13, 0.45)], "leaf", 5, caps=False, on=(0.2, 0.1))
    k.round([(0.17, 0.4), (0, 1.0)], "leaf", 5, caps=False, on=(0.6, 0.5))
    return k.shade(reach=0.6)


def cedar(seed):
    k = Kit(seed)
    k.round([(0.04, 0), (0.03, 0.2)], "trunk", 5, caps=False)
    y = 0.12
    for i in range(4):
        r = 0.25 - i * 0.052
        k.round([(r, y), (0 if i == 3 else r * 0.3, y + 0.34)], "leaf", 7, caps=False, on=(i * 0.25, y))
        y += 0.22
    return k.shade(reach=0.6)


# ------------------------------------------------------------------ things that go
def boat(seed):
    k = Kit(seed)
    rows = [(-0.62, 0.1, 0.1), (-0.4, 0.17, 0.03), (0, 0.2, 0), (0.35, 0.15, 0.02), (0.68, 0.01, 0.1)]
    for (z0, w0, b0), (z1, w1, b1) in zip(rows, rows[1:]):
        for s in (1, -1):
            q = [
                (s * w0 * 0.55, b0 - 0.05, z0),
                (s * w1 * 0.55, b1 - 0.05, z1),
                (s * w1, 0.17 + 0.05 * (z1 > 0.5), z1),
                (s * w0, 0.17, z0),
            ]
            k.face(q[::-1] if s > 0 else q, "hull")
        k.face(
            [
                (-w0, 0.17, z0),
                (w0, 0.17, z0),
                (w1, 0.17 + 0.05 * (z1 > 0.5), z1),
                (-w1, 0.17 + 0.05 * (z1 > 0.5), z1),
            ][::1],
            "wood",
        )
    k.round([(0.018, 0.17), (0.012, 1.75)], "wood", 5, at=(0, 0, 0.1))
    bulge = lambda u, v: 0.13 * math.sin(math.pi * u) * (1 - v * 0.6)

    def cloth(foot0, foot1, top, n=4):
        for i in range(n):
            for j in range(n):
                P = lambda u, v: tuple(
                    Vector(foot0).lerp(Vector(foot1), u * (1 - v)).lerp(Vector(top), 0) * 1
                    + (Vector(top) - Vector(foot0)) * v
                    + Vector((bulge(u, v), 0, 0))
                )
                q = [
                    P(i / n, j / n),
                    P((i + 1) / n, j / n),
                    P((i + 1) / n, (j + 1) / n),
                    P(i / n, (j + 1) / n),
                ]
                k.face(q, "sail")
                k.face(q[::-1], "sail")

    cloth((0, 0.28, 0.08), (0, 0.3, -0.58), (0, 1.7, 0.08))
    cloth((0, 0.3, 0.14), (0, 0.24, 0.66), (0, 1.5, 0.12))
    k.open = [1.0] * len(k.v)
    return k


def ferry(seed):
    k = Kit(seed)
    k.box((0, 0.1, 0), (0.26, 0.12, 0.95), "hull", skip="u", taper=-0.08)
    k.box((0, 0.25, 0), (0.3, 0.03, 1.02), "white")
    k.walls((0, 0.38, -0.1), (0.22, 0.1, 0.66), 1, 0.15, "band")
    k.box((0, 0.5, -0.1), (0.25, 0.02, 0.72), "trim")
    k.walls((0, 0.6, 0.1), (0.16, 0.08, 0.32), 1, 0.14, "band")
    k.box((0, 0.7, 0.1), (0.19, 0.02, 0.36), "trim")
    k.round([(0.09, 0.7), (0.08, 1.0)], "red", 8, at=(0, 0, -0.15))
    return k.shade()


def car(seed, nose=False):
    """A car of the train, its ends at z ±1.45: rounded shoulders, a band of windows, doors."""
    k = Kit(seed)
    prof = [(0.27, 0.1), (0.3, 0.16), (0.3, 0.44), (0.27, 0.56), (0.17, 0.62), (0, 0.64)]
    side = [(x, y) for x, y in prof] + [(-x, y) for x, y in prof[-2::-1]]
    zs = [-1.44, 1.44] if not nose else [-1.44, 0.75, 1.1, 1.32, 1.44]
    fat = [1, 1] if not nose else [1, 1, 0.9, 0.68, 0.4]
    ring = lambda z, s: [(x * (1 - (1 - s) * 0.5), 0.1 + (y - 0.1) * s, z) for x, y in side]
    for (z0, s0), (z1, s1) in zip(zip(zs, fat), zip(zs[1:], fat[1:])):
        lo, hi = ring(z0, s0), ring(z1, s1)
        for i in range(len(side) - 1):
            k.face([lo[i], hi[i], hi[i + 1], lo[i + 1]][::-1], "white" if 1 <= i < len(side) - 2 else "red")
    k.face(ring(zs[-1], fat[-1])[::1], "dark" if not nose else "glass")
    k.face(ring(zs[0], 1)[::-1], "dark")
    L_ = 1.36 if not nose else 1.0
    for s in (1, -1):
        m = (-1.38 + (L_ - 0.0)) / 2 if nose else 0
        w = 2.7 if not nose else 2.1
        k.windows(
            (s * 0.301, 0.38, m), (0, 0, -s), (0, 1, 0), (s, 0, 0), w, 0.16, 9 if not nose else 7, 1, "band"
        )
        k.face(
            [
                (s * 0.302, 0.2, 1.4 * s),
                (s * 0.302, 0.2, -1.4 * s),
                (s * 0.302, 0.25, -1.4 * s),
                (s * 0.302, 0.25, 1.4 * s),
            ],
            "red",
        )
    k.box((0, 0.06, 0), (0.2, 0.05, 1.3), "dark")
    k.box((0, 0.66, -0.4), (0.14, 0.025, 0.4), "metal")
    return k.shade(ground=False)


def balloon(seed):
    """Its basket at the foot, its silk in gores of two colours."""
    k = Kit(seed)
    rows = (
        (0.2, 1.0),
        (0.44, 1.32),
        (0.82, 1.82),
        (1.04, 2.36),
        (1.06, 2.8),
        (0.88, 3.24),
        (0.5, 3.56),
        (0, 3.68),
    )
    n = 16
    ring = lambda r, y: [(r * math.cos(i / n * TAU), y, -r * math.sin(i / n * TAU)) for i in range(n)]
    for (r0, y0), (r1, y1) in zip(rows, rows[1:]):
        lo, hi = ring(r0, y0), ring(r1, y1)
        s = Vector((y1 - y0, r0 - r1)).normalized()
        N = lambda q: (math.cos(q / n * TAU) * s.x, s.y, -math.sin(q / n * TAU) * s.x)
        for i in range(n):
            j = (i + 1) % n
            t = lambda y: (y - 1.0) / 2.68
            on = (1.0 if i % 4 < 2 else 0.0, t(y0)), (1.0 if i % 4 < 2 else 0.0, t(y1))
            k.face(
                [lo[i], lo[j], hi[j], hi[i]] if r1 else [lo[i], lo[j], hi[i]],
                "silk",
                (on[0], on[0], on[1], on[1]) if r1 else (on[0], on[0], on[1]),
                [N(i), N(i + 1), N(i + 1), N(i)] if r1 else [N(i), N(i + 1), N(i + 0.5)],
            )
    k.round([(0.06, 0.62), (0.12, 0.96), (0, 1.1)], "lamp", 6)
    k.box((0, 0.2, 0), (0.17, 0.17, 0.17), "wood")
    k.box((0, 0.38, 0), (0.19, 0.025, 0.19), "trim")
    for x in (-1, 1):
        for z in (-1, 1):
            k.face(
                [(x * 0.16, 0.4, z * 0.16), (x * 0.185, 0.4, z * 0.16), (x * 0.15, 1.02, z * 0.13)], "dark"
            )
            k.face(
                [(x * 0.185, 0.4, z * 0.16), (x * 0.16, 0.4, z * 0.16), (x * 0.15, 1.02, z * 0.13)], "dark"
            )
    k.open = [1.0] * len(k.v)
    return k


def plane(seed):
    """Nose to +z."""
    k = Kit(seed)
    lengthwise = lambda p: (p[0], -p[2], p[1])
    k.at = lengthwise
    k.round(
        [
            (0.02, -1.5),
            (0.1, -1.25),
            (0.19, -0.7),
            (0.21, -0.2),
            (0.21, 0.75),
            (0.18, 1.05),
            (0.1, 1.28),
            (0, 1.38),
        ],
        "white",
        12,
    )
    for s in (1, -1):
        k.round([(0.07, 0.08), (0.1, 0.2), (0.1, 0.5), (0.08, 0.6)], "metal", 8, at=(s * 0.62, 0, 0.15))
    k.at = lambda p: p

    def blade(pts, part, t=0.03):
        """A wing by its outline, root first and last, a little thick."""
        up = [(x, y + t, z) for x, y, z in pts]
        n = (Vector(pts[1]) - Vector(pts[0])).cross(Vector(pts[2]) - Vector(pts[0]))
        a, b = (up, pts[::-1]) if n.y > 0 else (up[::-1], pts)
        k.face(a, part)
        k.face(b, part)

    for s in (1, -1):
        blade(
            [
                (s * 0.15, -0.06, 0.55),
                (s * 1.62, 0.1, -0.42),
                (s * 1.62, 0.1, -0.62),
                (s * 0.15, -0.06, -0.2),
            ],
            "white",
        )
        blade(
            [(s * 0.06, 0.06, -1.0), (s * 0.62, 0.1, -1.4), (s * 0.62, 0.1, -1.54), (s * 0.06, 0.06, -1.36)],
            "red",
        )
        k.box((s * 1.62, 0.12, -0.52), (0.04, 0.05, 0.12), "lamp")
        k.windows((s * 0.212, 0.05, 0.15), (0, 0, -s), (0, 1, 0), (s, 0, 0), 1.5, 0.1, 12, 1, "band")
        fin = [
            (s * 0.02, 0.1, -0.95),
            (s * 0.02, 0.62, -1.42),
            (s * 0.02, 0.62, -1.6),
            (s * 0.02, 0.1, -1.42),
        ]
        k.face(fin[::-1] if s > 0 else fin, "red")
    k.round([(0.05, 0.2), (0.05, 0.28)], "beacon", 5, at=(0, 0, -0.2))
    k.round([(0.05, -0.28), (0.05, -0.2)], "beacon", 5, at=(0, 0, 0.1))
    k.open = [1.0] * len(k.v)
    return k


WHEEL = 2.2


def bigwheel(seed):
    """What the great wheel stands on; it turns by itself (`wheel`), its axle at 2.75."""
    k = Kit(seed)
    k.box((0, 0.06, 0), (1.5, 0.06, 0.7), "stone", skip="u")
    k.walls((1.1, 0.26, 0.35), (0.26, 0.14, 0.2), 1, 0.24, door=True)
    k.box((1.1, 0.43, 0.35), (0.3, 0.03, 0.24), "awning")
    for z in (-0.42, 0.42):
        for s in (-1, 1):
            a, b = Vector((s * 1.15, 0.1, z * 1.3)), Vector((0, 2.75, z))
            u = Vector((1, 0, 0)) * 0.055
            w = Vector((0, 0, 1)) * 0.055
            ring = lambda c: [tuple(c + q) for q in (u + w, u - w, -u - w, -u + w)]
            lo, hi = ring(a), ring(b)
            for i in range(4):
                k.face([lo[i], lo[(i + 1) % 4], hi[(i + 1) % 4], hi[i]], "white")
    k.box((0, 2.75, 0), (0.1, 0.1, 0.5), "metal")
    return k.shade()


def wheel(seed):
    """The great wheel about its axle: two rims hung with lights, spokes, and a cabin at each."""
    k = Kit(seed)
    n = 32
    on = lambda r, i, z: (r * math.cos(i / n * TAU), r * math.sin(i / n * TAU), z)
    for z in (-0.24, 0.24):
        for i in range(n):
            hue = (i % 4) / 4
            for r0, r1, part in (
                (WHEEL - 0.04, WHEEL + 0.05, "sign"),
                (WHEEL * 0.56, WHEEL * 0.56 + 0.05, "white"),
            ):
                q = [on(r0, i, z), on(r1, i, z), on(r1, i + 1, z), on(r0, i + 1, z)]
                told = (hue, 0.8) if part == "sign" else (0.0, 0.0)
                k.face(q, part, told)
                k.face(q[::-1], part, told)
        for i in range(0, n, 2):
            q = [on(0.08, i - 0.9, z), on(WHEEL, i - 0.05, z), on(WHEEL, i + 0.05, z), on(0.08, i + 0.9, z)]
            k.face(q, "white")
            k.face(q[::-1], "white")
    for i in range(0, n, 2):
        x, y, _ = on(WHEEL + 0.08, i, 0)
        k.box((x, y, 0), (0.13, 0.15, 0.17), ("red", "awning", "hull", "white")[i // 2 % 4])
    k.open = [1.0] * len(k.v)
    return k


def crane(seed):
    k = Kit(seed)
    for x in (-0.32, 0.32):
        for z in (-0.3, 0.3):
            k.box((x, 0.75, z), (0.035, 0.75, 0.035), "red")
    k.box((0, 1.5, 0), (0.4, 0.05, 0.36), "red")
    k.box((0, 1.72, -0.05), (0.16, 0.17, 0.2), "white")
    k.box((0, 1.62, 0.9), (0.05, 0.05, 1.2), "red")
    k.box((0, 2.2, 0), (0.03, 0.5, 0.03), "red")
    k.box((0, 1.2, 1.7), (0.01, 0.4, 0.01), "dark")
    k.box((0, 0.75, 1.7), (0.16, 0.1, 0.16), "metal")
    return k.shade()


def barn(seed):
    k = Kit(seed)
    k.walls((0, 0.3, 0), (0.62, 0.3, 0.36), 1, 0.5, door=True)
    k.gable((0, 0.6, 0), 0.62, 0.36, 0.36, hip=0.0, gables="side")
    return k.shade()


KIT = dict(
    gabled=lambda: house(1, balcony=True),
    hipped=lambda: house(2, 0.5, 0.38, 0.6, 0.3, hip=0.45, annex=True),
    cottage=lambda: house(3, 0.4, 0.32, 0.4, 0.3, 1),
    narrow=lambda: house(4, 0.32, 0.36, 0.9, 0.28, 3),
    long=lambda: house(5, 0.7, 0.34, 0.6, 0.3, annex=True, balcony=True),
    low=lambda: house(6, 0.56, 0.36, 0.34, 0.26, 1, hip=0.4, stack=False),
    shop=lambda: shop(7),
    flats=lambda: flats(8),
    slab=lambda: flats(9, 0.9, 0.42, 8),
    block=lambda: tower(10, [(0.55, 0.5, 11)], 0.27),
    office=lambda: tower(11, [(0.8, 0.7, 9), (0.62, 0.56, 12)], 0.27, crown="flat"),
    spire=lambda: tower(12, [(0.95, 0.85, 12), (0.76, 0.7, 14), (0.5, 0.48, 10)], 0.29, crown="mast"),
    blade=lambda: tower(13, [(0.62, 0.72, 30)], 0.29, crown="slant"),
    twin=lambda: tower(14, [(0.7, 0.7, 22), (0.55, 0.55, 6)], 0.29, crown="mast"),
    mast=lambda: mast(15),
    lighthouse=lambda: lighthouse(16),
    streetlamp=lambda: streetlamp(17),
    torii=lambda: torii(17),
    pagoda=lambda: pagoda(18),
    mill=lambda: mill(19),
    vanes=lambda: vanes(20),
    oak=lambda: tree(21),
    elm=lambda: tree(22, tall=1.3),
    cedar=lambda: cedar(23),
    cherry=lambda: tree(24, "bloom"),
    bush=lambda: bush(31),
    fir=lambda: fir(32),
    blossom=lambda: bush(33, "bloom"),
    boat=lambda: boat(25),
    ferry=lambda: ferry(26),
    car=lambda: car(27),
    head=lambda: car(28, True),
    crane=lambda: crane(29),
    barn=lambda: barn(30),
    balloon=lambda: balloon(34),
    plane=lambda: plane(35),
    bigwheel=lambda: bigwheel(36),
    wheel=lambda: wheel(37),
)
