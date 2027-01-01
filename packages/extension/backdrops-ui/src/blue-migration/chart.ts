import { TAU } from "../scene/math";
import type { Rng } from "../scene/rng";
import { drawing } from "./painting";

/** Small broken asterisms in the roof. The long one traces a whale's
 * back. As the mother dives under it, the stars light in her wake. */
function chart(c: CanvasRenderingContext2D, rng: Rng) {
  const star = (x: number, y: number, r: number) => {
    const glow = c.createRadialGradient(x, y, 0, x, y, r * 6);
    glow.addColorStop(0, "#91faffb3");
    glow.addColorStop(0.25, "#389bff57");
    glow.addColorStop(1, "#2855ff00");
    c.fillStyle = glow;
    c.fillRect(x - 6 * r, y - 6 * r, 12 * r, 12 * r);
    c.fillStyle = r > 2.5 ? "#fffada" : "#93dfff";
    c.beginPath();
    c.arc(x, y, r * 0.76, 0, TAU);
    c.fill();
    if (r > 3) {
      c.beginPath();
      c.moveTo(x, y - 3 * r);
      c.quadraticCurveTo(x, y, x + 2 * r, y);
      c.quadraticCurveTo(x, y, x, y + 3 * r);
      c.quadraticCurveTo(x, y, x - 2 * r, y);
      c.quadraticCurveTo(x, y, x, y - 3 * r);
      c.fill();
    }
  };
  c.lineWidth = 1.28;
  c.strokeStyle = "#75c7ffc2";
  function arc(...points: [number, number][]) {
    c.beginPath();
    for (const [x, y] of points) c.lineTo(x, y);
    c.stroke();
    for (const [x, y] of points) star(x, y, rng.range(2.3, 4.8));
  }
  arc([165, 187], [243, 219], [263, 262], [405, 315], [493, 312], [534, 371]);
  arc([405, 315], [530, 236], [571, 257]);
  arc(
    [843, 251],
    [937, 237],
    [1009, 178],
    [1121, 208],
    [1242, 190],
    [1366, 269],
    [1466, 268],
    [1523, 240],
  );
  arc([937, 237], [1031, 286], [1146, 270]);
  arc([1466, 268], [1533, 305], [1596, 292]);
  arc([1889, 208], [1976, 161], [2055, 192], [2153, 175]);
  for (let i = 0; i < 192; i++) star(rng.range(4, 2496), rng.range(80, 475), rng.range(0.54, 1.5));
}

export function almanac(rng: Rng) {
  return drawing(2500, 500, (c) => chart(c, rng));
}
