"""Where everything stands: streets and lots, terraces, woods, and what stands alone."""

import os, pickle, hashlib, tempfile
from land import *
from kit import KIT


HERE = os.path.dirname(os.path.abspath(__file__))


def lands():
    """The two lands with their inks and openness, kept until the land's own source changes."""
    key = hashlib.sha1(
        "".join(open(os.path.join(HERE, f)).read() for f in ("land.py", "world.py")).encode()
    ).hexdigest()[:12]
    path = os.path.join(tempfile.gettempdir(), f"kb-line-{key}.pkl")
    if os.path.exists(path):
        return pickle.load(open(path, "rb"))
    out = []
    for make, paint in ((left, left_ink), (right, right_ink)):
        m = make()
        m.ink = paint(m)
        m.open = openness(m)
        out.append(m)
    pickle.dump(out, open(path, "wb"))
    return out


class Ground:
    """A land asked at any place on its belt."""

    def __init__(self, m):
        self.m = m
        self.x = m.x[m.cap :]

    def read(self, field, x, a):
        m = self.m
        i = np.interp(x, self.x, np.arange(len(self.x)))
        i0 = np.clip(np.floor(i).astype(int), 0, len(self.x) - 2)
        f = i - i0
        j = (np.asarray(a) % TAU) / TAU * ROWS
        j0 = np.floor(j).astype(int)
        g = j - j0
        q = field[m.cap :]
        g0, g1 = j0 % ROWS, (j0 + 1) % ROWS
        return (q[i0, g0] * (1 - f) + q[i0 + 1, g0] * f) * (1 - g) + (
            q[i0, g1] * (1 - f) + q[i0 + 1, g1] * f
        ) * g

    def s(self, x):
        return (S_END if self.m.way < 0 else S_START) + self.m.way * np.asarray(x, float)


class Stand:
    """What stands where: each a kind, a place, which way is up for it and which way it faces, and how large it is."""

    def __init__(self):
        self.all = {k: [] for k in KIT}

    def put(self, kind, p, up, front, size=1.0):
        up = up / np.linalg.norm(up)
        f = front - up * front.dot(up)
        f = f / np.linalg.norm(f)
        self.all[kind].append((*p, *up, *f, size))

    def on(self, g, kind, x, a, yaw, size=1.0, sink=0.0, lean=0.0):
        """On a land, `yaw` round from along the line."""
        s = np.array([g.s(x)])
        aa = np.array([a])
        h = g.read(g.m.R, np.array([x]), aa)
        _, t, _, _ = L.at(s)
        o = L.out(s, aa)[0]
        t = t[0] * g.m.way
        c = np.cross(o, t)
        self.put(kind, L.place(s, aa, h - sink)[0], o, t * math.cos(yaw) + c * math.sin(yaw), size)


def blank(m):
    return np.zeros(m.X.shape)


def mark(m, mask, x, a, half, yaw=0.0, soft=0.12, much=1.0):
    """Lay a rectangle on a land's map: where a house keeps off the light, where a street runs."""
    c0, c1 = np.searchsorted(m.x, (x - 2.2 * max(half), x + 2.2 * max(half)))
    j = np.arange(
        int((a - 2.2 * max(half) / ROUND) / TAU * ROWS), int((a + 2.2 * max(half) / ROUND) / TAU * ROWS) + 1
    )
    if c1 <= c0:
        return
    X, A = np.meshgrid(m.x[c0:c1] - x, j / ROWS * TAU - a, indexing="ij")
    u, v = X, A * ROUND
    p, q = u * math.cos(yaw) + v * math.sin(yaw), -u * math.sin(yaw) + v * math.cos(yaw)
    d = np.maximum(np.abs(p) - half[0], np.abs(q) - half[1])
    mask[np.ix_(np.arange(c0, c1), j % ROWS)] = np.maximum(
        mask[np.ix_(np.arange(c0, c1), j % ROWS)], ss(soft, -0.02, d) * much
    )


def town(
    stand,
    g,
    rnd,
    span,
    want,
    marks,
    pick,
    block=(3.3, 2.3),
    street=0.5,
    per=3,
    size=1.0,
    angles=(0, 0.35, -0.3, 0.6, -0.55),
):
    """Quarters, each with its streets its own way; along every street lots, and on most of them a house that looks at it."""
    seeds = [
        (rnd.uniform(*span), rnd.uniform(0, TAU)) for _ in range(int((span[1] - span[0]) * TAU * ROUND / 190))
    ]
    way = [rnd.choice(angles) for _ in seeds]
    SX = np.array([s[0] for s in seeds])
    SA = np.array([s[1] for s in seeds])
    bw, bd = block
    n = 0
    for q, (x0, a0) in enumerate(seeds):
        t = way[q]
        reach = 12
        for i in range(-int(reach / bw), int(reach / bw) + 1):
            for j in range(-int(reach / bd), int(reach / bd) + 1):
                u, v = i * bw + (j % 2) * 0.0, j * bd
                for row in (-1, 1):
                    for k in range(per):
                        p, r = u + (k - (per - 1) / 2) * (bw - street) / per, v + row * (bd - street) / 4
                        x, a = (
                            x0 + p * math.cos(t) - r * math.sin(t),
                            a0 + (p * math.sin(t) + r * math.cos(t)) / ROUND,
                        )
                        if not span[0] < x < span[1]:
                            continue
                        d = np.hypot(SX - x, turn(SA - a) * ROUND)
                        near = np.partition(d, 1)[:2] if len(d) > 1 else (d[0], 99)
                        if d[q] > near[0] + 1e-9:
                            continue
                        if near[1] - near[0] < 0.8:
                            continue
                        here = [g.read(f, np.array([x]), np.array([a]))[0] for f in (g.m.h, g.upright, want)]
                        if here[0] < 0.22 or here[1] < 0.83 or rnd.random() > here[2]:
                            continue
                        mark(g.m, marks["paved"], x, a, ((bw / per) * 0.62, bd * 0.36), t, 0.25)
                        kind, s = pick(rnd, here[2], x, a)
                        s *= size
                        if kind is None:
                            marks["green"].append((x, a))
                            continue
                        stand.on(g, kind, x, a, t + (math.pi / 2) * row + rnd.uniform(-0.04, 0.04), s, 0.05)
                        mark(g.m, marks["shadow"], x, a, (0.42 * s, 0.36 * s), t, 0.3, 0.75)
                        n += 1
    return n


# Where the great city stands tallest: how far along, how far round, how wide about, and how much larger.
SPIRES = ((72, 0.1, 4.6, (1.7, 3.0)), (70, 2.35, 3.2, (1.0, 1.5)), (112, 0.3, 5, (1.4, 2.4)))


def houses(rnd, want, x, a):
    r = rnd.random()
    if r < 0.07:
        return None, 1
    kind = (
        rnd.choice(("gabled", "gabled", "hipped", "cottage", "narrow", "long", "low"))
        if r > 0.2
        else rnd.choice(("shop", "flats", "shop") if want > 0.75 else ("cottage", "low", "barn"))
    )
    return kind, rnd.uniform(0.86, 1.04) * (0.9 if kind == "long" else 1)


def lamplit(stand, g, paved, span, turns=(0.35, 1.45, 2.5, 4.6)):
    """Roads along the land, a lamp every few steps of them; the farther off, the larger, or nobody would see them."""
    for a0 in turns:
        x = span[0]
        while x < span[1]:
            size = 1 + x / 250
            a = a0 + 0.3 * math.sin(x / 19 + a0 * 3) + 0.14 * math.sin(x / 7.3)
            at = np.array([x]), np.array([a])
            if g.read(g.m.h, *at)[0] > 0.2 and g.read(g.m.upright_, *at)[0] > 0.7:
                mark(g.m, paved, x, a, (0.9 * size, 0.3 * size), 0, 0.3)
                stand.on(g, "streetlamp", x, a + 0.45 * size / ROUND, 0, size, 0.04)
            x += 2.1 * size


def strew(g, rnd, n, density, span):
    """So many places, as thick as `density` asks, none on another."""
    x = rnd.uniform(*span, n)
    a = rnd.uniform(0, TAU, n)
    keep = rnd.random(n) < g.read(density, x, a)
    x, a = x[keep], a[keep]
    grid = {}
    out = []
    for p, q in zip(x, a):
        c = (int(p / 0.42), int(q * ROUND / 0.42))
        if all((c[0] + i, c[1] + j) not in grid for i in (0, 1) for j in (0, 1)):
            grid[c] = 1
            out.append((p, q))
    return out


def built():
    import random

    A, B = lands()
    stand = Stand()
    rnd = random.Random(3)
    rng = np.random.default_rng(3)
    marks = []
    for m in (A, B):
        m.upright_ = m.upright()
        marks.append(dict(paved=blank(m), shadow=blank(m), green=[]))
    ga, gb = Ground(A), Ground(B)
    ga.upright, gb.upright = A.upright_, B.upright_
    # The harbour town, thick by the water and thinner up the hills; the great city far along; villages by the paddies and round the loop.
    k = A.k
    want = np.clip(k["town"] * (1 - ss(20, 48, k["inland"]) * 0.6), 0, 1)
    n1 = town(stand, ga, rnd, (12, 56), want, marks[0], houses)

    def high(r, w, x, a):
        """Tallest at the heart of it."""
        v = r.random()
        heart = math.exp(-(((x - 84) / 26) ** 2)) * 0.16
        # Here and there, as towns do, it has gone up and up.
        for x0, a0, far, tall in SPIRES:
            if math.hypot(x - x0, turn(a - a0) * ROUND) < far and r.random() < 0.45:
                return r.choice(("spire", "blade", "spire", "twin")), r.uniform(*tall)
        return (
            (None, 1)
            if v < 0.1
            else (r.choice(("spire", "blade", "twin", "office")), r.uniform(0.9, 1.4))
            if v < 0.1 + 0.5 * heart
            else (r.choice(("block", "office")), r.uniform(0.8, 1.2))
            if v < 0.1 + 0.9 * heart
            else (r.choice(("slab", "flats", "flats")), r.uniform(0.9, 1.2))
        )

    n2 = town(
        stand,
        ga,
        rnd,
        (42, 172),
        np.clip(k["city"] * 0.8, 0, 1),
        marks[0],
        high,
        (3.1, 2.5),
        0.6,
        2,
        0.58,
        (0, 0.25),
    )
    # Past the city, out along the hills to where the land is a thread: a village here and there, and roads between.
    n6 = town(
        stand,
        ga,
        rnd,
        (150, 470),
        ss(0.54, 0.62, fbm(*A.q(0.07), 3, 63)) * (1 - k["city"]) * 0.8,
        marks[0],
        houses,
        size=1.35,
    )
    lamplit(stand, ga, marks[0]["paved"], (168, 474))
    k = B.k
    n3 = town(
        stand,
        gb,
        rnd,
        (1.5, 20),
        k["fields"] * ss(0.6, 0.7, fbm(*B.q(0.13), 3, 88)) * 0.8,
        marks[1],
        houses,
        (3.3, 2.3),
        0.5,
        3,
    )
    n4 = town(
        stand,
        gb,
        rnd,
        (124, 500),
        np.maximum(k["city"], ss(0.5, 0.56, fbm(*B.q(0.06), 3, 99)) * 0.85),
        marks[1],
        lambda r, w, x, a: (
            high(r, w, x, a)
            if fbm(np.array([x * 0.03]), np.array([a * 0.3]), np.array([1.0]), 2, 5)[0] > 0.5
            else houses(r, w, x, a)
        ),
        (3.8, 2.8),
        0.6,
        3,
        1.25,
    )
    lamplit(stand, gb, marks[1]["paved"], (3, 122))
    # The terraces: a row of fronts along every ledge, looking out over the one below.
    n5 = 0
    for ring in range(1, RINGS):
        r = 0.75 + (ring + 1) * DROP
        a = rnd.random()
        while a < TAU + 0.3:
            w = rnd.choice((0.62, 0.7, 0.8, 0.92))
            da = w / r
            aa = (a + da / 2) % TAU
            j = int(aa / TAU * ROWS) % ROWS
            col = ring * 11 + 8
            a += da * rnd.uniform(1.04, 1.16)
            if B.k["wild"][col, j] > 0.3 or a > TAU + 0.3:
                continue
            v = rnd.random()
            if v < 0.1:
                marks[1].setdefault("ledge", []).append((col, j))
                continue
            base = B.R[col, j]
            s0 = B.S[col, j]
            kind = rnd.choice(("gabled", "cottage", "narrow", "hipped", "shop", "low", "gabled"))
            size = (
                w
                / (1.0 if kind in ("gabled", "hipped") else 0.78 if kind in ("narrow", "cottage") else 1.1)
                * 0.96
            )
            s = np.array([s0 + 0.02])
            aq = np.array([aa])
            t = L.at(s)[1][0]
            stand.put(kind, L.place(s, aq, np.array([base - 0.03]))[0], L.out(s, aq)[0], -t, size)
            n5 += 1
    # Green things.
    for m, g, mk, seed in ((A, ga, marks[0], 1), (B, gb, marks[1], 2)):
        k = m.k
        clump = fbm(*m.q(0.22), 3, 70 + seed)
        free = (1 - mk["paved"]) * ss(0.2, 0.45, m.h) * ss(0.62, 0.8, m.upright_)
        tall = k.get("lift", blank(m))
        woods = ss(0.47, 0.55, clump) * 0.9 + ss(1.0, 2.4, tall) * ss(8.4, 6.6, tall)
        dens = np.clip(free * woods * (1 - k.get("fields", 0) * 0.93), 0, 1)
        for x, a in strew(g, rng, 42000, dens * ss(480, 90, m.X), (0.3, 460)):
            up = g.read(tall, np.array([x]), np.array([a]))[0]
            far = x > 52
            firs = up > 2 + rng.random() * 2 or rng.random() < 0.25
            kind = (
                ("fir" if far else "cedar")
                if firs
                else "bush"
                if far
                else "elm"
                if rng.random() < 0.5
                else "oak"
            )
            stand.on(
                g, kind, x, a, rng.uniform(0, TAU), rng.uniform(0.75, 1.3) * (1 + 0.3 * ss(60, 200, x)), 0.04
            )
            mark(m, mk["shadow"], x, a, (0.1, 0.1), 0, 0.3, 0.5)
        for x, a in mk["green"]:
            for _ in range(3):
                stand.on(
                    g,
                    "cherry" if rng.random() < 0.3 else "oak",
                    x + rng.uniform(-0.35, 0.35),
                    a + rng.uniform(-0.3, 0.3) / ROUND,
                    rng.uniform(0, TAU),
                    rng.uniform(0.7, 1.05),
                    0.03,
                )
    for col, j in marks[1].get("ledge", []):
        s = np.array([B.S[col, j]])
        aq = np.array([j / ROWS * TAU])
        stand.put(
            "cherry" if rng.random() < 0.5 else "oak",
            L.place(s, aq, np.array([B.R[col, j] - 0.03]))[0],
            L.out(s, aq)[0],
            L.at(s)[1][0],
            rng.uniform(0.8, 1.15),
        )
    for _ in range(5200):
        col, j = int(rng.integers(8, B.cap - 2)), int(rng.integers(0, ROWS))
        if B.k["wild"][col, j] > 0.6 and rng.random() < (B.R[col, j] / 9) and B.upright_[col, j] > 0.25:
            s = np.array([B.S[col, j]])
            aq = np.array([j / ROWS * TAU])
            stand.put(
                rng.choice(["oak", "cedar", "elm", "oak", "cherry"], p=[0.4, 0.25, 0.2, 0.1, 0.05]),
                L.place(s, aq, np.array([B.R[col, j] - 0.05]))[0],
                L.out(s, aq)[0],
                L.at(s)[1][0],
                rng.uniform(0.6, 1.0),
            )

    # What stands alone.
    def top(g, x, a, r=2.5):
        xs, as_ = np.meshgrid(np.linspace(x - r, x + r, 21), np.linspace(a - r / ROUND, a + r / ROUND, 21))
        h = g.read(g.m.h, xs.ravel(), as_.ravel())
        i = int(np.argmax(h))
        return xs.ravel()[i], as_.ravel()[i]

    x, a = top(ga, *ISLES[0][:2])
    stand.on(ga, "lighthouse", x, a, 2.2, 1.15, 0.1)
    alone = dict(lighthouse=(x, a))
    for x, a, yaw, size in ((14, 1.15, 0.5, 1.1), (8.5, 1.9, 0.2, 1.0)):
        s = np.array([ga.s(x)])
        aq = np.array([a])
        t = L.at(s)[1][0]
        o = L.out(s, aq)[0]
        c = np.cross(o, t)
        stand.put(
            "torii", L.place(s, aq, np.array([R0 - 0.25]))[0], o, t * math.cos(yaw) + c * math.sin(yaw), size
        )
    x, a = top(ga, *ISLES[1][:2])
    stand.on(ga, "pagoda", x, a, 2.0, 0.8, 0.12)
    for x, a in ((38, 0.1), (52, 1.25)):
        x, a = top(ga, x, a, 3)
        stand.on(ga, "pagoda", x, a, 0.5, 1.0, 0.1)
    x, a = top(ga, 60, -0.9, 5)
    stand.on(ga, "mast", x, a, 0.3, 1.15, 0.1)
    x, a = top(ga, 27, 0.12, 2)
    stand.on(ga, "bigwheel", x, a, math.pi / 2, 1.5, 0.1)
    for x, a in (
        (4, 0.5),
        (7, 1.2),
        (9, -0.3),
        (12, 1.7),
        (5, 2.0),
        (20, 1.15),
        (26, 0.1),
        (30, 0.85),
    ):
        stand.on(gb, "mill", x, a, math.pi * (1 if x < 90 else 0.2), 1.15, 0.05)
        mark(B, marks[1]["paved"], x, a, (0.5, 0.5), 0, 0.3)
    print(
        "town",
        n1,
        "city",
        n2,
        "village",
        n3,
        "loop",
        n4,
        "terraces",
        n5,
        "hills",
        n6,
        {k: len(v) for k, v in stand.all.items() if v},
    )
    return A, B, stand, marks
