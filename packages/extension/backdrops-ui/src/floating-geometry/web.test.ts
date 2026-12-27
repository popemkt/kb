import { describe, expect, it } from "vitest";
import { FLOATING_GEOMETRY_KNOBS, GEOMETRY_SHARDS_KNOB } from "@kb/backdrops";
import { variation } from "../scene/seed";
import { anchorIn, framingAt } from "../gpu/framing";
import { glassLook, type Motion } from "./motion";
import {
  GLASS_PANEL,
  GLASS_WIDE,
  fieldRadius,
  layoutField,
  layoutWeb,
  placeGlass,
  type Sheet,
} from "./web";

const still: Motion = {
  halfSpan: 530,
  dt: 0,
  time: 0,
  eye: { x: 0, y: 0 },
  brush: { x: 0, y: 0, vx: 0, vy: 0 },
  look: glassLook({}),
  wave: [],
};
const corners = (piece: Sheet) => [...new Set(piece.rims.flatMap(({ a, b }) => [a, b]))];
const pose = (piece: Sheet, motion = still) => {
  piece.pose(motion);
  return corners(piece).map(({ x, y, z }) => [x, y, z]);
};

describe("suspended glass", () => {
  it("shares every vertex and gives a quadrilateral no internal seam", () => {
    const vary = variation(7);
    for (const sheet of [...layoutWeb(vary).active(32), ...layoutField(vary, 2)]) {
      const ids = corners(sheet);
      const edge = (a: typeof sheet.source, b: typeof sheet.source) =>
        [ids.indexOf(a), ids.indexOf(b)].toSorted((x, y) => x - y).join("/");
      const rims = sheet.rims.map(({ a, b }) => edge(a, b));
      const boundary = sheet.faces.flatMap(({ a, b, c, d }) => {
        if (!c) throw new Error("missing corner");
        return [edge(a, b), edge(b, c), ...(d ? [edge(c, d), edge(d, a)] : [edge(c, a)])];
      });
      expect(rims.length).toBe(new Set(boundary).size);
      expect(new Set(rims)).toEqual(new Set(boundary));
      if (sheet.faces.length === 8)
        expect(boundary.toSorted()).toEqual([...rims, ...rims].toSorted());
    }
  });

  it("turns one rigid octahedron about the line through its tips, sorting the back cuts first", () => {
    const { piece } = layoutWeb(variation(7));
    const look = glassLook({ drift: 0 });
    piece.pose({ ...still, look });
    const points = corners(piece);
    expect(points).toHaveLength(6);
    expect(piece.faces).toHaveLength(8);
    expect(piece.rims).toHaveLength(12);
    const distances = () =>
      points.flatMap((a) => points.map((b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)));
    const rest = distances();
    const tips = () => points.filter((p) => Math.abs(p.y) > 100).map(({ x, y, z }) => [x, y, z]);
    const initial = tips();
    const rear = new Set();
    let worst = 0;
    for (let i = 0; i < 180; i++) {
      piece.pose({ ...still, dt: 1 / 60, look, brush: { x: 0, y: 0, vx: 1000, vy: 0 } });
      const cuts = piece.faces.map((f) => f.cut);
      expect(cuts).toEqual([-1, -1, -1, -1, 1, 1, 1, 1]);
      piece.faces.filter((f) => f.cut < 0).forEach((f) => rear.add(f));
      distances().forEach((d, k) => {
        worst = Math.max(worst, Math.abs(d - (rest[k] ?? 0)));
      });
      tips().forEach((p, k) =>
        p.forEach((v, j) => {
          worst = Math.max(worst, Math.abs(v - (initial[k]?.[j] ?? 0)));
        }),
      );
    }
    expect(rear.size).toBe(8);
    expect(worst).toBeLessThan(1e-8);
  });

  it("keeps the crystal centred, tips in view and shards clear across the width range", () => {
    let inset = Infinity,
      gap = Infinity;
    for (let i = 1; i <= 24; i++) {
      const vary = variation(i);
      const { piece, active } = layoutWeb(vary);
      for (const width of [320, 390, 480, 680, 900, 1060, 2340]) {
        const hub = placeGlass(
          anchorIn(
            framingAt(width, GLASS_PANEL, GLASS_WIDE),
            { width, height: 360 },
            { left: 12, width: width * 0.75 },
          ),
          width / 360,
          vary,
        );
        expect([hub.x, hub.y]).toEqual([0, 0]);
        const motion = {
          ...still,
          time: 3 * i,
          look: glassLook({ crumple: 1.5, drift: 1.5 }),
          halfSpan: (width * 0.5) / hub.scale,
        };
        piece.pose(motion);
        const waist = Math.max(...corners(piece).map((p) => Math.abs(p.x)));
        for (const p of corners(piece))
          inset = Math.min(
            inset,
            width / 2 - Math.abs(p.x * hub.scale),
            180 - Math.abs(p.y * hub.scale),
          );
        for (const s of active(32)) {
          if (s === piece) continue;
          s.pose(motion);
          for (const p of corners(s)) gap = Math.min(gap, Math.abs(p.x) - waist);
        }
      }
    }
    expect(inset).toBeGreaterThan(15);
    expect(gap).toBeGreaterThan(6);
  });

  it("extends the field without moving the distant glass", () => {
    const vary = variation(7);
    const field = (span: number) =>
      layoutField(vary, fieldRadius(span)).map((s) => pose(s, { ...still, halfSpan: span }));
    const small = field(530),
      large = field(1400);
    expect(large.length).toBeGreaterThan(small.length);
    expect(large).toEqual(expect.arrayContaining(small));
  });

  it("varies the layout by seed and keeps each existing body and its momentum on a count change", () => {
    const view = (seed: number) =>
      layoutWeb(variation(seed))
        .active(16)
        .map((s) => pose(s));
    expect(view(7)).toEqual(view(7));
    expect(view(7)).not.toEqual(view(11));
    const web = layoutWeb(variation(7));
    const sparse = web.active(GEOMETRY_SHARDS_KNOB.min);
    const full = web.active(GEOMETRY_SHARDS_KNOB.max);
    for (const count of [4, 5, 16, 31, 32]) {
      const loose = web.active(count).filter((s) => s !== web.piece);
      const distant = loose.filter((s) => s.depth < 0.4);
      expect(loose).toHaveLength(count + Math.floor(count / 2));
      expect(distant).toHaveLength(Math.floor(count / 2));
      expect(distant.every((s) => s.faces.length === 1)).toBe(true);
      expect(loose.filter((s) => s.depth > 1)).toHaveLength(2);
    }
    expect(sparse.every((s) => full.includes(s))).toBe(true);
    expect(full.filter((s) => s.faces.length === 1).length).toBeGreaterThan(20);
  });

  it("a save crosses the crystal before the fragments", () => {
    const web = layoutWeb(variation(7)),
      parts = web.active(16);
    for (const s of parts) s.pose(still);
    const initial = parts.map((s) => s.source.heat);
    const arrivals = new Map<Sheet, number>();
    for (let i = 1; i <= 85; i++) {
      const wave = web.cascade(0.01, i < 7 ? 1 : 0);
      parts.forEach((s, k) => {
        s.pose({ ...still, wave });
        if (s.source.heat > (initial[k] ?? 0) + 0.25 && !arrivals.has(s)) arrivals.set(s, i);
      });
    }
    expect(arrivals.get(web.piece)).toBe(1);
    expect(arrivals.size).toBe(parts.length);
    expect([...arrivals.values()].toSorted((a, b) => a - b).slice(1, 3)).toEqual([23, 23]);
  });

  it("reads each Studio control over its declared range and holds a still when time stops", () => {
    for (const knob of FLOATING_GEOMETRY_KNOBS) {
      for (const value of [knob.min, knob.max])
        expect(glassLook({ [knob.id]: value })).toHaveProperty(
          knob.id === "crumple" ? "cut" : knob.id,
          value,
        );
    }
    const web = layoutWeb(variation(11));
    const frozen = (cut: number) =>
      web.active(16).map((s) =>
        pose(s, {
          ...still,
          look: glassLook({ crumple: cut }),
          brush: { x: 50, y: 15, vx: 500, vy: 0 },
        }),
      );
    expect(frozen(1)).toEqual(frozen(1));
    expect(frozen(0.5)).not.toEqual(frozen(1.5));
  });
});
