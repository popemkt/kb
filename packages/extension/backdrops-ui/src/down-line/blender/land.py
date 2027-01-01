"""The land round the line, as sheets: where every point of it stands, what colour it is, how much sky it sees.

A land ends where the line lies bare, and as down is toward the line it ends in a slope to it, like the tip of a pencil.
So a sheet runs from the line up that slope to the rim, and on along the belt.
"""

from world import *

ROWS = 512
L = Line()
S_END, S_START = L.where(5), L.where(7)  # the rims: where the sea ends, and where the land begins again
REACH = (330.0, 330.0)  # how much of either side is mapped
ROUND = 9.6  # the belt's own radius, for what is measured round it


def columns(way, reach):
    s, out = 0.0, [0.0]
    while s < reach:
        far = np.linalg.norm(L.at(np.array([(S_END if way < 0 else S_START) + way * s]))[0][0])
        s += np.clip(far * 0.00215, 0.115, 0.8)
        out.append(s)
    return np.array(out)


def hexes(*names):
    return [np.array([int(h[i : i + 2], 16) / 255 for i in (0, 2, 4)]) for h in names]


def laid(ink, over, much):
    return ink + (over - ink) * np.clip(much, 0, 1)[..., None]


class Side:
    """One of the two lands. `x`: how far past its rim a point is (less than 0, down the slope), `a` how far round from up, `s` where on the line, `r` how far from it."""

    def __init__(self, way, slope):
        self.way = way
        flat = columns(way, REACH[way > 0])
        n = len(slope)
        self.cap = n
        self.x = np.concatenate([-slope, flat[1:] if n else flat])
        self.a = np.arange(ROWS) / ROWS * TAU
        self.X, self.A = np.meshgrid(self.x, self.a, indexing="ij")
        self.S = (S_END if way < 0 else S_START) + way * self.X
        self.R = np.full_like(self.X, R0)
        self.slope = self.X < 0

    def q(self, k, drift=0.0, r=ROUND):
        return np.cos(self.A) * r * k + drift, np.sin(self.A) * r * k, self.S * k

    def q3(self, k, drift=0.0):
        return np.cos(self.A) * self.R * k + drift, np.sin(self.A) * self.R * k, self.S * k

    def about(self, x, a, along, across):
        return np.exp(-(((self.X - x) / along) ** 2 + (turn(self.A - a) * ROUND / across) ** 2))

    def set(self):
        """Where it all is in the world, and which way it faces."""
        self.P = L.place(self.S, self.A, self.R)
        du = np.gradient(self.P, axis=0)
        dv = (np.roll(self.P, -1, 1) - np.roll(self.P, 1, 1)) / 2
        n = np.cross(du, dv)
        n /= np.linalg.norm(n, axis=2, keepdims=True) + 1e-9
        self.O = L.out(self.S, self.A)
        mid = self.cap + 20
        if (n[mid] * self.O[mid]).sum() < 0:
            n = -n
        self.N = n
        self.step = (np.linalg.norm(du, axis=2), np.linalg.norm(dv, axis=2))
        return self

    def upright(self):
        return (self.N * self.O).sum(2)


def openness(m, far=7.0, ways=16):
    """How much of the sky each point sees past what stands about it on its own sheet."""
    out = np.zeros(m.X.shape)
    I, J = np.meshgrid(np.arange(len(m.x)), np.arange(ROWS), indexing="ij")
    per = np.maximum(np.median(m.step[0], axis=1), 0.05)[:, None]
    each = np.maximum(m.step[1], 0.004)
    for k in range(ways):
        t = (k + 0.5) / ways * TAU
        most = np.zeros(m.X.shape)
        for d in (0.16, 0.36, 0.7, 1.3, 2.3, 4.0, far):
            i = np.clip(np.round(I + math.cos(t) * d / per).astype(int), 0, len(m.x) - 1)
            j = np.round(J + np.clip(math.sin(t) * d / each, -128, 128)).astype(int) % ROWS
            v = m.P[i, j] - m.P
            far_ = np.linalg.norm(v, axis=2)
            most = np.maximum(
                most, (v * m.N).sum(2) / np.maximum(far_, 0.05) * np.clip(1.3 - far_ / (far * 1.3), 0, 1)
            )
        out += 1 - np.clip(most, 0, 1)
    return out / ways


def worn(h, per, drops=60000, steps=46, seed=4, strength=0.3):
    """Rain on a hillside: drops run down it, carry what they loosen and leave it where they slow. Round one way, ended the other."""
    rnd = np.random.default_rng(seed)
    h = h.copy()
    n, w = h.shape
    batch = 4000

    def flow(x, y):
        i = np.clip(x.astype(int), 0, n - 2)
        j = y.astype(int) % w
        fx, fy = x - np.floor(x), y - np.floor(y)
        k = (j + 1) % w
        a, b, c, d = h[i, j], h[i + 1, j], h[i, k], h[i + 1, k]
        return (
            i,
            j,
            k,
            fx,
            fy,
            a * (1 - fx) * (1 - fy) + b * fx * (1 - fy) + c * (1 - fx) * fy + d * fx * fy,
            (b - a) * (1 - fy) + (d - c) * fy,
            (c - a) * (1 - fx) + (d - b) * fx,
        )

    for _ in range(drops // batch):
        x, y = rnd.uniform(1, n - 3, batch), rnd.uniform(0, w, batch)
        vx = vy = np.zeros(batch)
        speed, water, load = np.ones(batch), np.ones(batch), np.zeros(batch)
        for _ in range(steps):
            i, j, k, fx, fy, z, gx, gy = flow(x, y)
            vx, vy = vx * 0.25 - gx * 0.75, vy * 0.25 - gy * 0.75
            size = np.sqrt(vx**2 + vy**2) + 1e-9
            vx, vy = vx / size, vy / size
            x2, y2 = np.clip(x + vx, 1, n - 3), (y + vy) % w
            drop = flow(x2, y2)[5] - z
            room = np.maximum(-drop / per, 0.02) * speed * water * 1.1 * per
            leave = (load > room) | (drop > 0)
            much = np.where(
                leave,
                np.where(drop > 0, np.minimum(drop, load), (load - room) * 0.3),
                -np.minimum((room - load) * strength, np.maximum(-drop, 0)),
            )
            for ii, jj, ww in (
                (i, j, (1 - fx) * (1 - fy)),
                (i + 1, j, fx * (1 - fy)),
                (i, k, (1 - fx) * fy),
                (i + 1, k, fx * fy),
            ):
                np.add.at(h, (ii, jj), much * ww)
            load = load - much
            speed = np.sqrt(np.maximum(speed**2 - drop * 2.2, 0.05))
            water = water * 0.975
            x, y = x2, y2
    return h


# ------------------------------------------------------------------ the two lands
ISLES = [
    (11, 0.2, 2.6, 1.3),
    (18, 1.0, 3.4, 1.2),
    (7, 2.0, 1.5, 0.8),
    (15, 2.95, 3.0, 1.4),
    (9, -1.2, 3, 1.3),
    (20, -0.6, 3.5, 1.4),
    (14, 4.0, 3, 1.4),
]


def left():
    # Under the falls the rock goes down to the line more steeply than the water.
    p = np.linspace(0, 1, 34)
    m = Side(-1, 2.6 * (1 - p)[:-1])
    X, A = m.X, m.A
    warp = (fbm(*m.q(0.07), 3, 31) - 0.5) * 14
    fine = fbm(*m.q(0.45), 4, 8)
    shore = 27 + warp + 9 * np.sin(A * 2 + 1.1) + 5 * np.sin(A * 3 - 0.4) - 8 * m.about(20, 1.35, 30, 5)
    inland = X - shore
    hills = fbm(*m.q(0.085), 5, 3)
    crag = ridged(*m.q(0.13), 5, 41)
    town = ss(-3, 4, inland) * (1 - ss(62, 84, X + warp))
    city = ss(122, 140, X) * (1 - ss(196, 220, X))
    rise = (
        ss(8, 46, inland) * (hills - 0.32) * 9 * ss(0.35, 0.62, hills) * (1 - town * 0.55)
        + ss(70, 90, X) * (1 - city) * ss(0.45, 0.7, hills) * crag * 3.4
    )
    h = (
        np.where(
            inland > -5,
            -0.45 + ss(-5, 22, inland) * 1.44 + (fine - 0.5) * 0.4 * ss(-2, 10, inland) + rise,
            -0.45,
        )
        - ss(0, -18, inland) * 1.3
    )
    h = h - m.about(64, 2.05, 15, 4.2) * 3.2
    h = mix(h, 0.5 + 0.15 * fine, city * ss(-0.2, 0.4, h) * 0.85)
    for x, a, r, up in ISLES:
        lump = m.about(x, a, r, r * 0.8) ** 0.7 * (0.55 + ridged(*m.q(0.42), 5, int(x * 7)) * 0.9)
        h = np.maximum(h, -1.0 + lump * (up + 1.15))
    h = np.where(h > 0.1, worn(h, 0.2, 70000, 30, 9, 0.22), h)
    m.R = R0 + h
    c = m.slope
    down = np.clip(-X / 2.6, 0, 1)
    m.R = np.where(
        c,
        mix(m.R[m.cap][None], 0.5, down**0.8) + (ridged(*m.q(0.5), 4, 6) - 0.5) * 0.9 * np.sin(down * np.pi),
        m.R,
    )
    m.h = m.R - R0
    m.k = dict(hills=hills, fine=fine, town=town, city=city, inland=inland)
    return m.set()


RINGS, DROP, LEDGE = 9, 0.93, 0.84  # the terraces of the slope: how many, how high, how deep


def right():
    per = np.concatenate([np.linspace(0, 0.5, 7)[:-1], 0.5 + np.linspace(0, 0.5, 6)[:-1]])
    p = np.concatenate([[k + q for q in per] for k in range(RINGS)])
    ring = np.floor(p)
    part = p - ring
    m = Side(1, (RINGS - p) * LEDGE)
    X, A = m.X, m.A
    n = m.cap
    wide = fbm(*m.q(0.06), 4, 51)
    fine = fbm(*m.q(0.5), 4, 58)
    h = 0.35 + (wide - 0.5) * 2.2 * ss(0, 14, X) + (fine - 0.5) * 0.25
    lift = np.zeros_like(h)
    for x, a, along, across, up in (
        (34, 0.35, 17, 8.5, 15),
        (52, -0.5, 15, 8, 11),
        (46, 1.85, 13, 7, 8.5),
        (58, 2.9, 15, 8, 9),
        (34, -1.7, 13, 8, 8),
        (64, 1.0, 14, 7, 9),
        (74, 0.2, 14, 8, 10),
    ):
        d = np.sqrt(((X - x) / along) ** 2 + (turn(A - a) * ROUND / across) ** 2)
        lift = np.maximum(lift, up * np.clip(1 - d * 0.74, 0, 1) ** 1.35)
    wx, wy, wz = m.q(0.15)
    bend = (fbm(wx, wy, wz, 3, 71) - 0.5) * 1.3
    crag = ridged(wx + bend, wy - bend, wz + bend * 0.7, 6, 77, 0.5)
    h = h + lift * (0.55 + 0.8 * crag)
    more = fbm(*m.q(0.05), 4, 91)
    crag2 = ridged(*m.q(0.1), 5, 95)
    later = ss(84, 102, X)
    h = mix(h, 0.15 + (more - 0.42) * 7 + ss(0.5, 0.68, more) * crag2 * 6, later)
    flat = h[n:]
    flat = worn(flat, 0.2, 260000, 50, 4, 0.3)
    h[n:] = flat
    lift = np.where(X > 0, lift, 0)
    fields = ss(1.4, 4, X) * (1 - ss(1.1, 2.6, lift)) * (1 - ss(66, 80, X))
    up = h / 0.42
    level = np.floor(up)
    q = up - level
    h = mix(h, (level + ss(0.8, 1, q)) * 0.42, fields)
    dyke = fields * ss(0.62, 0.8, q)
    # The slope: a wall, and a ledge at the head of it where a street can run; here and there the wall has come down and is green.
    P, _ = np.meshgrid(np.concatenate([p, np.zeros(len(m.x) - n)]), m.a, indexing="ij")
    K, Q = np.floor(P), P - np.floor(P)
    wild = ss(0.5, 0.6, fbm(np.cos(A) * 1.6, np.sin(A) * 1.6, K * 0.13, 3, 15))
    wall = np.clip(Q / 0.5, 0, 1)
    floor = np.clip((Q - 0.5) / 0.5, 0, 1)
    wob = (noise(np.cos(A) * (1.2 + K * 0.35), np.sin(A) * (1.2 + K * 0.35), K * 2.3, 19) - 0.5) * 0.5
    r = 0.75 + (K + wall + wob * np.clip(K / 2, 0, 1)) * DROP
    e = (RINGS - K - floor) * LEDGE
    smooth_r = 0.75 + P * DROP
    smooth_e = (RINGS - P) * LEDGE
    rough = ridged(np.cos(A) * 4, np.sin(A) * 4, P * 0.8, 4, 33) - 0.5
    r = mix(r, smooth_r + rough * 0.7, wild * 0.85)
    e = mix(e, smooth_e, wild * 0.85) + np.where(
        wall * (1 - floor) > 0, rough * 0.3 * np.sin(wall * np.pi), 0
    )
    m.R = np.where(m.slope, r, R0 + h)
    m.S = np.where(m.slope, S_START - e, m.S)
    m.h = m.R - R0
    m.k = dict(
        lift=lift,
        crag=crag,
        fine=fine,
        wide=wide,
        fields=fields,
        part=q,
        level=level,
        dyke=dyke,
        later=later,
        more=more,
        wild=wild,
        ring=K,
        wall=wall,
        floor=floor,
        rough=rough,
    )
    return m.set()


# ------------------------------------------------------------------ what they are coloured
GRASS = hexes("a8d263", "84bd52", "5fa04e", "c9dc78")
SAND, WET, STONE, DARK, SNOW, PAVED, EARTH = hexes(
    "f6e6bf", "dcc397", "bdb6ba", "8b8494", "ffffff", "e6ddd0", "bd8f68"
)
DEEP, SHOAL = hexes("2a5fa0", "7fd0c8")


def greens(m, seed):
    a, b = fbm(*m.q(0.16), 4, seed), fbm(*m.q(0.7), 3, seed + 4)
    ink = np.broadcast_to(GRASS[1], m.X.shape + (3,)).copy()
    ink = laid(ink, GRASS[0], ss(0.46, 0.56, a))
    ink = laid(ink, GRASS[2], ss(0.45, 0.36, a) * 0.9)
    return laid(ink, GRASS[3], ss(0.58, 0.7, b) * 0.6)


def under(ink, h):
    d = ss(0, -1.4, h)[..., None]
    return np.where((h < 0)[..., None], SHOAL * (1 - d) + DEEP * d, ink)


def left_ink(m):
    h, k = m.h, m.k
    st = m.upright()
    ink = greens(m, 11)
    ink = laid(ink, STONE, ss(0.8, 0.68, st))
    ink = laid(ink, DARK, ss(0.6, 0.45, st) * 0.6)
    ink = laid(ink, SAND, ss(0.5, 0.28, h + (k["fine"] - 0.5) * 0.5) * ss(0.7, 0.85, st))
    ink = laid(ink, WET, ss(0.1, 0, h))
    ink = under(ink, h)
    return np.where(
        m.slope[..., None], laid(np.broadcast_to(DARK, ink.shape), hexes("5f6f92")[0], ss(-0.2, -2, m.X)), ink
    )


STRATA = hexes("e9c9a0", "d8a47c", "f0dcc0", "b98a7c", "c9b4b4", "e2b58e", "a78f9c", "f3e3cf")


def right_ink(m):
    h, k = m.h, m.k
    st = m.upright()
    ink = greens(m, 23)
    tall = k["lift"]
    ink = laid(ink, hexes("3f7f4c")[0], ss(1.0, 3.0, tall) * ss(8.6, 6.2, tall + k["fine"] * 2) * 0.85)
    rock = np.maximum(
        ss(5.5, 7.5, tall + (k["fine"] - 0.5) * 3), ss(0.72, 0.58, st) * ss(2, 4, tall + k["later"] * 4)
    )
    bare = laid(np.broadcast_to(hexes("b0aec6")[0], ink.shape), hexes("8582a6")[0], ss(0.5, 0.3, k["crag"]))
    ink = laid(ink, bare, rock)
    ink = laid(ink, SNOW, ss(7.4, 8.4, h + (k["fine"] - 0.5) * 3.4) * ss(0.34, 0.5, st))
    own = noise(k["level"] * 3.1 + np.floor(m.X / 4.3), k["level"] * 1.7, np.floor(m.A * ROUND / 5.1), 5)
    for lo, hi, c in (
        (0, 0.34, "b9dd7c"),
        (0.34, 0.56, "8cc657"),
        (0.56, 0.72, "ead27c"),
        (0.72, 1.01, "a9dbf2"),
    ):
        ink = laid(ink, hexes(c)[0], k["fields"] * ((own >= lo) & (own < hi)) * ss(0.74, 0.62, k["part"]))
    ink = laid(ink, hexes("6fa544")[0], k["dyke"] * 0.8)
    ink = laid(ink, SAND, ss(0.34, 0.2, h) * k["later"])
    ink = under(ink, h)
    # On the slope every wall is cut through the years the land was laid in, and every ledge is paved or planted.
    lay = m.R * 3.3 + fbm(np.cos(m.A) * 3, np.sin(m.A) * 3, m.R * 0.5, 3, 61) * 2.2
    i = np.floor(lay).astype(int) % len(STRATA)
    f = ss(0.82, 1, lay - np.floor(lay))[..., None]
    S = np.array(STRATA)
    walls = S[i] * (1 - f) + S[(i + 1) % len(STRATA)] * f
    ledge = laid(
        np.broadcast_to(PAVED, ink.shape),
        GRASS[0],
        ss(0.5, 0.62, fbm(np.cos(m.A) * 5, np.sin(m.A) * 5, k["ring"] * 1.7, 3, 67)),
    )
    cap = np.where((k["floor"] > 0.02)[..., None], ledge, walls)
    cap = laid(cap, laid(greens(m, 29), hexes("c9b08c")[0], ss(0.62, 0.5, st) * 0.7), k["wild"] * 0.9)
    return np.where(m.slope[..., None], cap, ink)
