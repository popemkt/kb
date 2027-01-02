"""The two railways, one on the upper side and one on the under, and the bridges that carry them over the bare line: their masts stand on it."""

from land import *
from kit import Kit, Vector


def soft(pairs):
    x, y = np.array(pairs, float).T
    return lambda q: np.interp(
        q,
        np.linspace(x[0], x[-1], 400),
        np.convolve(
            np.pad(np.interp(np.linspace(x[0], x[-1], 400), x, y), 25, "edge"), np.ones(51) / 51, "valid"
        ),
    )


GAP = S_START - S_END
# How far round from up each runs, by how far past the sea's rim: over the sea, across, and in among the fields; and how high.
WAYS = dict(
    upper=(
        soft(
            (
                (-150, 0.5),
                (-100, 0.7),
                (-60, 0.6),
                (-30, 0.36),
                (0, 0.24),
                (GAP, 0.24),
                (GAP + 20, 0.4),
                (GAP + 44, 0.45),
                (GAP + 62, 0.25),
                (GAP + 78, -0.3),
            )
        ),
        (-148.0, GAP + 74),
    ),
    under=(
        soft(
            (
                (-100, 1.9),
                (-60, 2.2),
                (-30, 2.05),
                (-4, 2.1),
                (GAP * 0.14, 2.95),
                (GAP * 0.5, 3.0),
                (GAP, 2.3),
                (GAP + 20, 2.0),
                (GAP + 46, 2.3),
            )
        ),
        (-98.0, GAP + 42),
    ),
)
RAIL = 1.15  # how far over the water the rails lie


def way(name, step=0.5, grounds=None):
    """Its places, which way is up at each, and which way it runs."""
    turn_, (x0, x1) = WAYS[name]
    x = np.arange(x0, x1, step)
    a = turn_(x)
    s = S_END + x
    h = np.full_like(x, R0 + RAIL)
    if grounds:
        for g in grounds:
            far = -x if g.m.way < 0 else x - GAP
            on = far > 0
            land = g.read(g.m.R, np.clip(far, 0, 320), a) + 0.32
            h = np.where(on, np.maximum(h, np.minimum(land, h + 4)), h)
        h = np.convolve(np.pad(h, 24, "edge"), np.ones(49) / 49, "valid")
    P = L.place(s, a, h)
    U = L.out(s, a)
    T = np.gradient(P, axis=0)
    T /= np.linalg.norm(T, axis=1, keepdims=True)
    U = U - T * (U * T).sum(1)[:, None]
    U /= np.linalg.norm(U, axis=1, keepdims=True)
    return x, a, h, P, U, T


def bridges(grounds):
    k = Kit(5)
    lines = {}

    def slab(rows, part, closed=True):
        """A bar through sections, each its corners in order round it."""
        for A, B in zip(rows, rows[1:]):
            n = len(A)
            for i in range(n if closed else n - 1):
                j = (i + 1) % n
                k.face([A[i], A[j], B[j], B[i]], part)

    def rod(p, q, r, part, r2=None, n=4):
        p, q = np.array(p, float), np.array(q, float)
        d = q - p
        d /= np.linalg.norm(d)
        u = np.cross(d, (0, 1, 0) if abs(d[1]) < 0.9 else (1, 0, 0))
        u /= np.linalg.norm(u)
        w = np.cross(d, u)
        ring = lambda c, r: [
            c + (u * math.cos(-i / n * TAU) + w * math.sin(-i / n * TAU)) * r for i in range(n)
        ]
        slab([ring(p, r), ring(q, r2 or r)], part)

    for name in WAYS:
        x, a, h, P, U, T = way(name, 0.5, grounds)
        S = np.cross(T, U)
        lines[name] = (P, U)
        wide = 0.36
        prof = [
            (-wide, 0),
            (-wide, 0.13),
            (-wide + 0.05, 0.02),
            (wide - 0.05, 0.02),
            (wide, 0.13),
            (wide, 0),
            (0, -0.2),
        ]
        slab(
            [
                [tuple(P[i] + S[i] * u + U[i] * (v - 0.06)) for u, v in prof][::-1]
                for i in range(0, len(x), 2)
            ],
            "trim",
        )
        for side in (-0.13, 0.13):
            slab(
                [
                    [
                        tuple(P[i] + S[i] * (side + u) + U[i] * v)
                        for u, v in ((-0.016, -0.03), (-0.016, 0.0), (0.016, 0.0), (0.016, -0.03))
                    ]
                    for i in range(0, len(x), 2)
                ],
                "metal",
            )
        for i in range(0, len(x), 5):
            over = 0 < x[i] < GAP
            # On land and water it stands on posts; where there is neither, on masts.
            if not over:
                rod(P[i] - U[i] * 0.2, P[i] - U[i] * 2.6, 0.11, "stone", 0.15, 6)
            if i % 10 == 0:
                q = P[i] + S[i] * 0.33
                rod(q, q + U[i] * 0.95, 0.018, "metal")
                rod(q + U[i] * 0.9, q + U[i] * 0.9 - S[i] * 0.36, 0.012, "metal")
        for f in (0.19,):
            i = int(np.argmin(np.abs(x - GAP * f)))
            foot = L.at(np.array([S_END + x[i]]))[0][0]
            o = U[i]
            top = P[i] + o * 5.4
            w = 0.62
            for side in (-1, 1):
                rod(foot + o * 0.25 + S[i] * side * 0.1, P[i] + S[i] * side * w, 0.2, "white", 0.17, 8)
                rod(P[i] + S[i] * side * w, top + S[i] * side * 0.07, 0.17, "white", 0.07, 8)
            rod(P[i] - S[i] * w - o * 0.25, P[i] + S[i] * w - o * 0.25, 0.09, "white", None, 6)
            rod(top, top + o * 0.5, 0.03, "white")
            rod(top + o * 0.5, top + o * 0.6, 0.06, "lamp", None, 5)
            rod(foot - o * 0.28, foot + o * 0.5, 0.44, "metal", 0.34, 10)
            for n in range(1, 10):
                for way_ in (-1, 1):
                    j = i + way_ * n * 2
                    if not 0 <= j < len(x) or not -1 < x[j] < GAP + 1:
                        continue
                    for side in (-1, 1):
                        rod(
                            top - o * (n * 0.16) + S[i] * side * 0.06,
                            P[j] + S[j] * side * 0.34,
                            0.011,
                            "white",
                            None,
                            3,
                        )
    k.open = [1.0] * len(k.v)
    return k, lines
