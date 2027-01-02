"""Where the line runs, and the land that lies round it: everything here is numbers, y up, the eye at the middle looking along -z."""

import math
import numpy as np

TAU = math.tau
R0 = 9.0  # how far from the thread the water lies
HALF, WIDE = 0.28, 1.2  # the tangents of half the frame

KNOTS = np.array(
    [
        # the end of a long even run out of the haze on the left, slantwise to the eye, so the sea's end faces it
        (-14, -4, -88),
        (5, -5.5, -70),
        # the bare line: round past the eye, and in one sweep to the land on the right, which it comes to from the side
        (17, -4.7, -63),
        (28, -5.4, -76),
        (42, -6.3, -92),
        (60, -7, -107),
        (82, -7.3, -119),
        # up and over
        (106, 4, -146),
        (118, 32, -216),
        (104, 61, -311),
        (56, 53, -359),
        # down the near side of its bow, and off to the horizon
        (56, 11, -359),
        (118, -7, -434),
        (240, 11, -704),
        (220, 55, -1240),
        # round the far side, and back in on the left
        (-700, 74, -1500),
        (-1130, 60, -1060),
        (-740, 36, -640),
        (-370, 17, -355),
        (-180, 7, -233),
        (-88, 1, -161),
        (-40, -2, -113),
    ],
    float,
)
BARE = (1.0, 5.3)  # between which knots the line lies bare


def spline(u, K=KNOTS):
    n = len(K)
    i = np.floor(u).astype(int)
    f = (u - i)[..., None]
    a, b, c, d = (K[(i + k) % n] for k in (-1, 0, 1, 2))
    return 0.5 * (2 * b + (c - a) * f + (2 * a - 5 * b + 4 * c - d) * f * f + (3 * b - a - 3 * c + d) * f**3)


class Line:
    """The line in even steps, and a frame carried along it that never twists more than it must."""

    def __init__(self, step=0.5):
        u = np.linspace(0, len(KNOTS), 200001)
        p = spline(u % len(KNOTS))
        far = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(p, axis=0), axis=1))])
        self.long = far[-1]
        n = int(self.long / step)
        self.s = np.linspace(0, self.long, n, endpoint=False)
        self.u = np.interp(self.s, far, u)
        self.p = spline(self.u)
        t = np.roll(self.p, -1, 0) - np.roll(self.p, 1, 0)
        self.t = t / np.linalg.norm(t, axis=1, keepdims=True)
        # Up is where the frame starts from, at the bare thread.
        mid = int(np.argmin(np.abs(self.u - sum(BARE) / 2)))
        self.mid = self.s[mid]
        nrm = np.zeros_like(self.p)
        m = np.array([0, 1.0, 0])
        m -= self.t[mid] * m.dot(self.t[mid])
        nrm[mid] = m / np.linalg.norm(m)
        for way in (1, -1):
            k = mid
            for _ in range(n // 2 + 1):
                j = (k + way) % n
                v = nrm[k] - self.t[j] * nrm[k].dot(self.t[j])
                v /= np.linalg.norm(v)
                if way == -1 and j == (mid + n // 2 + 1) % n:
                    break
                nrm[j] = v
                k = j
        self.n = nrm
        self.b = np.cross(self.t, nrm)
        self.step = self.long / n

    def at(self, s):
        s = np.asarray(s, float) % self.long
        f = s / self.step
        i = np.floor(f).astype(int)
        f = (f - i)[..., None]
        j = (i + 1) % len(self.s)
        i = i % len(self.s)
        mix = lambda q: q[i] * (1 - f) + q[j] * f
        return mix(self.p), mix(self.t), mix(self.n), mix(self.b)

    def out(self, s, a):
        _, _, n, b = self.at(s)
        return n * np.cos(a)[..., None] + b * np.sin(a)[..., None]

    def place(self, s, a, h):
        """The point `h` from the thread, turned `a` from up."""
        return self.at(s)[0] + self.out(s, a) * np.asarray(h)[..., None]

    def where(self, u):
        return float(np.interp(u, self.u, self.s))


# ------------------------------------------------------------------ noise
def _h(i, j, k, seed):
    v = (
        i.astype(np.int64) * 374761393
        + j.astype(np.int64) * 668265263
        + k.astype(np.int64) * 1274126177
        + seed * 982451653
    ) & 0xFFFFFFFF
    v = ((v ^ (v >> 13)) * 1274126177) & 0xFFFFFFFF
    v = ((v ^ (v >> 16)) * 2246822519) & 0xFFFFFFFF
    return ((v ^ (v >> 15)) & 0xFFFFFF) / 0xFFFFFF


def noise(x, y, z, seed=0):
    i, j, k = np.floor(x), np.floor(y), np.floor(z)
    fx, fy, fz = x - i, y - j, z - k
    e = lambda t: t * t * t * (t * (t * 6 - 15) + 10)
    u, v, w = e(fx), e(fy), e(fz)
    out = 0
    for a in (0, 1):
        for b in (0, 1):
            for c in (0, 1):
                out = out + _h(i + a, j + b, k + c, seed) * (u if a else 1 - u) * (v if b else 1 - v) * (
                    w if c else 1 - w
                )
    return out


def fbm(x, y, z, octaves=5, seed=0, gain=0.5):
    sum_, amp, all_ = 0, 1, 0
    for o in range(octaves):
        sum_ = sum_ + amp * noise(x * 2.03**o + o * 7.1, y * 2.03**o, z * 2.03**o + o * 3.3, seed + o)
        all_ += amp
        amp *= gain
    return sum_ / all_


def ridged(x, y, z, octaves=6, seed=0, gain=0.5):
    sum_, amp, all_, hold = 0, 1, 0, 1
    for o in range(octaves):
        r = (1 - np.abs(noise(x * 2.03**o + o * 5.1, y * 2.03**o, z * 2.03**o, seed + o) * 2 - 1)) ** 2
        sum_ = sum_ + amp * r * hold
        hold = np.clip(r * 1.6, 0, 1)
        all_ += amp
        amp *= gain
    return sum_ / all_


def ss(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def mix(a, b, t):
    return a + (b - a) * t


def turn(a):
    return (a + np.pi) % TAU - np.pi
