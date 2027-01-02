"""Everything that stands still in Down Is the Line, written as one model:

blender -b -P export.py -- <out.glb>
"""

import sys, os, time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)) if "__file__" in globals() else ".")
from plan import *
from span import bridges
from glb import Glb
from kit import KIT, BVHTree, Vector

args = sys.argv[sys.argv.index("--") + 1 :]
t0 = time.time()
A, B, stand, marks = built()
g = Glb()
EYES = [Vector(e) for e in ((0, 0, 0), (-2.2, 0.9, 0), (2.2, 0.9, 0), (0, -1.0, 0))]


def blur(a, n):
    k = np.ones(2 * n + 1) / (2 * n + 1)
    a = np.apply_along_axis(lambda q: np.convolve(np.pad(q, n, "wrap"), k, "valid"), 1, a)
    return np.apply_along_axis(lambda q: np.convolve(np.pad(q, n, "edge"), k, "valid"), 0, a)


# What the eye can see of the lands, from anywhere it sways to.
verts, faces = [], []
for m in (A, B):
    i, j = np.arange(0, len(m.x), 2), np.arange(0, ROWS, 4)
    R = np.maximum(m.R, np.where(m.slope, 0, R0))
    P = L.place(m.S[np.ix_(i, j)], m.A[np.ix_(i, j)], R[np.ix_(i, j)])
    n, k = P.shape[:2]
    I, J = np.meshgrid(np.arange(n - 1), np.arange(k), indexing="ij")
    J2 = (J + 1) % k
    faces.append(
        np.stack([I * k + J, I * k + J2, (I + 1) * k + J2, (I + 1) * k + J], -1).reshape(-1, 4)
        + sum(map(len, verts))
    )
    verts.append(P.reshape(-1, 3))
    m.grid = (i, j, P)
tree = BVHTree.FromPolygons(np.concatenate(verts).tolist(), np.concatenate(faces).tolist())


def seen(p, o, lift=0.25):
    p = Vector(p) + Vector(o) * lift
    for e in EYES:
        d = e - p
        far = d.length
        if tree.ray_cast(p, d / far, far)[0] is None:
            return True
    return False


sides = []
for m, mk in zip((A, B), marks):
    i, j, P = m.grid
    O = m.O[np.ix_(i, j)]
    N = m.N[np.ix_(i, j)]
    face = (N * -P).sum(2) / np.linalg.norm(P, axis=2)
    vis = np.zeros(P.shape[:2], bool)
    for a, b in zip(*np.nonzero(face > -0.2)):
        vis[a, b] = seen(P[a, b], N[a, b], 0.3)
    grow = vis.copy()
    for s in (1, -1, 2, -2):
        grow |= np.roll(vis, s, 1)
        q = np.roll(vis, s, 0)
        q[: max(s, 0)] = False
        q[len(q) + min(s, 0) :] = False
        grow |= q
    full = np.repeat(np.repeat(grow, 4, 1), 2, 0)[: len(m.x)]
    ink = laid(m.ink, PAVED, mk["paved"] * (m.h > 0.05) * 0.9)
    see = np.clip(m.open * (1 - mk["shadow"] * 0.5), 0.03, 1)
    glow = np.clip(
        blur(mk["paved"] + (m.slope & (m.way > 0)) * (1 - m.k.get("wild", 0)) * 0.8, 5) * 1.6, 0, 1
    )
    keep = lambda a: np.where(full if a.ndim == 2 else full[..., None], a, 0)
    n = m.cap
    r16 = np.round(np.clip(m.R, 0, 30) / 30 * 65535).astype(np.uint16)
    hold = np.maximum.accumulate(np.where(full, np.arange(ROWS)[None], 0), 1)
    r16 = np.take_along_axis(r16, hold, 1)
    side = dict(
        way=m.way,
        cap=n,
        x=g.raw(m.x),
        r=g.packed(r16),
        ink=[g.packed((np.round(keep(ink)[..., c] * 63) * 4).astype(np.uint8)) for c in range(3)],
        open=g.packed((np.round(keep(see) * 63) * 4).astype(np.uint8)),
        glow=g.packed(np.round(glow[::4, ::4] * 63).astype(np.uint8) * 4),
    )
    e = (m.S[:n] - (S_END if m.way < 0 else S_START)) * m.way
    side["down"] = g.packed(np.round(np.clip(-e, 0, 10) / 10 * 65535).astype(np.uint16))
    sides.append(side)
    m.glow = glow
    print(
        "side",
        m.X.shape,
        "seen",
        round(full.mean(), 3),
        {k: g.views[v["view"]]["byteLength"] // 1024 for k, v in side.items() if isinstance(v, dict)},
        [g.views[v["view"]]["byteLength"] // 1024 for v in side["ink"]],
    )


def glow_at(p):
    """How much a town shines on what stands at `p`."""
    best = 0
    for m in (A, B):
        i, j, P = m.grid
        d = ((P - p) ** 2).sum(2)
        q = np.unravel_index(np.argmin(d), d.shape)
        if d[q] < 9:
            best = max(best, m.glow[i[q[0]], j[q[1]]])
    return best


tris = 0
count = 0


def quats(M):
    """Turns as quaternions (x, y, z, w)."""
    from mathutils import Matrix

    return np.array(
        [(q.x, q.y, q.z, q.w) for q in (Matrix(m.tolist()).to_quaternion() for m in M)], np.float32
    )


for kind, rows in stand.all.items():
    k = KIT[kind]().arrays()
    rows = [
        r
        for r in rows
        if sum(a * -b for a, b in zip(r[3:6], r[:3])) > -0.75 * math.dist((0, 0, 0), r[:3])
        and (seen(r[:3], r[3:6], 0.5 * r[9]) or seen(r[:3], r[3:6], 1.1 * r[9] * k["v"][:, 1].max()))
    ]
    places = None
    if rows:
        r = np.array(rows)
        up, f = r[:, 3:6], r[:, 6:9]
        M = np.stack([np.cross(up, f), up, f], -1)
        q = quats(M)
        places = dict(
            TRANSLATION=(r[:, :3].astype(np.float32),),
            ROTATION=(np.round(q * 32767).astype(np.int16), True),
            SCALE=(np.repeat(r[:, 9:10], 3, 1).astype(np.float32),),
        )
        count += len(rows)
    n, t = g.mesh(kind, k, places)
    tris += t * len(rows)
    print(kind, n, t, len(rows), end="; ")
k, lines = bridges((Ground(A), Ground(B)))
print("bridges", g.mesh("bridges", k.arrays()))
s = np.arange(0, int(L.long))
p, t, n, b = L.at(s.astype(float))
g.extras = dict(
    line=dict(rim=[S_END, S_START], long=L.long, at=g.raw(np.concatenate([p, n], 1)), step=1),
    water=R0,
    sides=sides,
    rails={name: g.raw(np.concatenate([P, U], 1)) for name, (P, U) in lines.items()},
)
g.save(args[0])
print(
    "\ncopies",
    count,
    "triangles",
    tris,
    "bytes",
    os.path.getsize(args[0]),
    "views",
    sorted(((v["byteLength"] // 1024) for v in g.views), reverse=True)[:14],
    "took",
    time.time() - t0,
)
