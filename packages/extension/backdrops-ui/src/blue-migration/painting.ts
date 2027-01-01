import { CanvasTexture } from "three/webgpu";
import { TAU } from "../scene/math";

type Point = [number, number];
type Stroke = Point | [...Point, ...Point] | [...Point, ...Point, ...Point];

/** Filled strokes: a tapered stroke is two curves meeting at both ends. */
function brush(c: CanvasRenderingContext2D) {
  return (dye: string, [x, y]: Point, ...lines: Stroke[]) => {
    c.fillStyle = dye;
    c.beginPath();
    c.moveTo(x, y);
    for (const line of lines) {
      if (line.length === 2) c.lineTo(...line);
      else if (line.length === 4) c.quadraticCurveTo(...line);
      else c.bezierCurveTo(...line);
    }
    c.fill();
  };
}
type Paint = ReturnType<typeof brush>;

const seam = "#311de5";
const flank = "#0b1742",
  ink = "#060a26",
  sky = "#345ecc",
  bounce = "#65cefc",
  ice = "#c3efff",
  sun = "#fff9df",
  shade = "#929ee0";
function profile(paint: Paint) {
  paint(
    flank,
    [0, -22],
    [-1, -34, 21, -41, 46, -46],
    [159, -67, 245, -104, 386, -91],
    [541, -76, 701, -41, 785, -36],
    [818, -34, 836, -56],
    [828, -35, 849, -32],
    [889, -26, 937, -22, 986, -20],
    [1021, -34, 1076, -78, 1189, -78],
    [1111, -56, 1120, -9, 1040, 2],
    [1095, 7, 1117, 38, 1141, 49],
    [1055, 68, 1022, 18, 986, 17],
    [881, 17, 818, 26, 761, 40],
    [587, 104, 379, 135, 170, 77],
    [77, 54, 0, 10, 0, -22],
  );
}
function back(paint: Paint) {
  // The leading plane widens over the shoulder, breaks behind the fin.
  paint(
    ice,
    [160, -86],
    [269, -82, 351, -71, 483, -65],
    [563, -61, 618, -57, 694, -47],
    [685, -96],
    [332, -115],
  );
  paint("#f8ffff", [326, -98], [462, -80, 494, -70, 617, -58], [617, -110]);
  paint("#ce43ee", [580, -54], [617, -52, 650, -49, 697, -46], [616, -55]);
  // Warm sliver facing the sun, interrupted by the hooked dorsal.
  paint(sun, [579, -59], [674, -45, 742, -32, 796, -34], [794, -55], [578, -79]);
  paint(sun, [849, -32], [897, -21, 941, -17, 1001, -19], [1000, -39], [888, -40]);
  paint(ink, [1018, 5], [1091, -16, 1085, -52, 1177, -72], [1166, -32], [1075, -3], [1119, 30]);
  paint("#184695", [972, 7], [1063, 2, 1074, 40, 1150, 45], [1149, 80], [1012, 34]);
  paint(ink, [991, 12], [1037, 14, 1082, 60, 1141, 49], [1136, 72], [973, 27]);
  paint(ink, [794, 34], [910, 8, 995, 18, 1028, 31], [992, 42], [794, 55]);
}
function belly(paint: Paint) {
  // A blue return from below the chin. Far side in the shadow of the flipper.
  paint(ink, [72, -28], [224, 17, 394, -3, 598, 18], [394, 42], [245, 44]);
  paint(bounce, [401, 102], [642, 79, 677, 40, 838, 24], [759, 32, 693, 82, 619, 95], [529, 114]);
  paint(
    shade,
    [-7, -22],
    [108, -18, 139, 22, 231, 19],
    [279, 16, 369, 81, 669, 61],
    [563, 96, 372, 98, 382, 126],
    [23, 120],
  );
  paint(
    sun,
    [-7, -22],
    [61, -17, 107, 12, 155, 13],
    [234, 23, 249, 67, 365, 68],
    [275, 84],
    [393, 93, 516, 86, 636, 72],
    [485, 108, 357, 116, 257, 122],
    [0, 117],
  );
  paint(seam, [61, -14], [129, -2, 178, 16, 239, 19], [172, 22, 121, -3, 61, -14]);
  paint(ink, [252, 37], [336, -9, 387, 81, 666, 39], [499, 107, 360, 89, 252, 37]);
}
// The broken line on the flank continues as a figure in the upper sea.
function markings(c: CanvasRenderingContext2D) {
  const marks = [
    [229, -42, 2.4],
    [305, -44, 5],
    [326, -49, 2.7],
    [368, -47, 3.2],
    [487, -29, 4.6],
    [512, -32, 2.9],
    [547, -24, 3.5],
    [664, -16, 2.6],
    [717, -10, 4.2],
    [796, -4, 2.8],
  ] as const;
  const branch = [
    [453, -14, 3.1],
    [426, -12, 1.9],
  ] as const;
  c.strokeStyle = "#ffbc5bba";
  c.lineWidth = 1.84;
  c.beginPath();
  for (const [x, y] of marks) c.lineTo(x, y);
  c.moveTo(marks[4][0], marks[4][1]);
  for (const [x, y] of branch) c.lineTo(x, y);
  c.stroke();
  for (const [x, y, r] of [...marks, ...branch]) {
    c.fillStyle = "#ffb343";
    c.beginPath();
    c.arc(x, y, r, 0, TAU);
    c.fill();
    c.fillStyle = "#fff0aa";
    c.beginPath();
    c.arc(x, y, r * 0.56, 0, TAU);
    c.fill();
  }
}

function flipper(paint: Paint) {
  paint(flank, [262, 30], [335, 19, 422, 134, 565, 174], [472, 171, 319, 118, 262, 30]);
  paint(seam, [262, 30], [322, 21, 420, 134, 516, 154], [423, 132, 336, 47, 262, 30]);
  paint(ice, [262, 30], [335, 19, 421, 134, 538, 165], [425, 135, 336, 35, 262, 30]);
  paint(sky, [286, 51], [354, 94, 462, 161, 565, 174], [472, 171, 319, 118, 286, 51]);
}
function jaw(c: CanvasRenderingContext2D, paint: Paint) {
  // Ventral pleats fan out from the lip. The finer ones fall away first
  // as the drawing minifies on the calf and in the phone composition.
  for (let i = 0; i < 7; i++) {
    const a = -10 + i * 4,
      b = -5 + i * 8.4,
      end = 365 + i * 17 - i * i * 5;
    const width = i % 2 === 0 ? 3.2 : 1.45;
    paint(
      "#6369bc",
      [1, -21 + i * 3.2],
      [63, a, 131, b, end, 56 + i * 9],
      [137, b + width, 63, a + width, 1, -21 + i * 3.2],
    );
  }
  paint(ink, [0, -22], [12, 24, 133, 80, 282, 97], [158, 99, 11, 55, 0, -22]);
  paint(ink, [244, 28], [290, 9, 313, 50, 328, 71], [296, 45, 279, 24, 244, 28]);
  paint(ink, [194, -2], [208, -16, 222, -13, 231, -6], [212, -10, 194, -2]);
  c.fillStyle = ink;
  c.beginPath();
  c.arc(213, -3, 6.3, 0, TAU);
  c.fill();
  c.fillStyle = sun;
  c.beginPath();
  c.arc(215, -5, 2.72, 0, TAU);
  c.fill();
  for (const [x, y, r] of [
    [21, -28, 2],
    [35, -34, 3],
    [46, -29, 3.6],
    [56, -37, 2],
    [66, -31, 2.7],
    [83, -32, 3],
    [102, -29, 2],
    [109, -33, 1.8],
  ] as const) {
    c.fillStyle = r > 2.5 ? ice : bounce;
    c.beginPath();
    c.arc(x, y, r * 0.74, 0, TAU);
    c.fill();
  }
}
// Leave a gutter around the pennant even at the distant boat's
// coarsest mip level. Samples outside the hull clamp to this clear water.
export const SKIFF = { x: 924, y: 417 };
export const SPINE = { x: 30, y: 180 };
function boat(c: CanvasRenderingContext2D) {
  c.translate(SKIFF.x - SPINE.x, SKIFF.y - SPINE.y);
  c.fillStyle = "#091033";
  c.fillRect(-21, -119, 3, 120);
  c.beginPath();
  c.moveTo(-66, -11);
  c.lineTo(41, -10);
  c.lineTo(73, -22);
  c.lineTo(40, 0);
  c.lineTo(-44, 0);
  c.fill();
  c.beginPath();
  c.moveTo(-26, -26);
  c.lineTo(13, -26);
  c.lineTo(25, -9);
  c.lineTo(-36, -9);
  c.fill();
  c.fillStyle = "#ffe299";
  c.fillRect(-14, -23, 7, 7);
  c.fillRect(-3, -23, 7, 7);
  c.fillStyle = "#f3351a";
  c.beginPath();
  c.moveTo(-17, -113);
  c.quadraticCurveTo(11, -96, 35, -35);
  c.lineTo(-17, -32);
  c.fill();
  c.beginPath();
  c.moveTo(-20, -117);
  c.lineTo(-59, -122);
  c.lineTo(-21, -109);
  c.fill();
  c.fillStyle = "#ffe5a4";
  c.beginPath();
  c.moveTo(-17, -82);
  c.lineTo(12, -72);
  c.lineTo(16, -63);
  c.lineTo(-17, -72);
  c.fill();
  c.fillStyle = "#290e26";
  c.fillRect(36, -30, 5, 22);
  c.beginPath();
  c.arc(38, -31, 4, 0, TAU);
  c.fill();
}
/** The local drawing space follows the spine, nose at (0,0), peduncle at (985,0). */
export function painting() {
  return drawing(2560, 1024, (c) => {
    c.scale(2, 2);
    c.translate(SPINE.x, SPINE.y);
    const paint = brush(c);
    c.save();
    profile(paint);
    c.clip();
    belly(paint);
    back(paint);
    jaw(c, paint);
    markings(c);
    c.restore();
    c.save();
    c.translate(80, 145);
    c.scale(0.82, 0.82);
    flipper(paint);
    c.restore();
    boat(c);
  });
}

export function drawing(
  width: number,
  height: number,
  paint: (c: CanvasRenderingContext2D) => void,
) {
  const sheet = document.createElement("canvas");
  sheet.width = width;
  sheet.height = height;
  const c = sheet.getContext("2d");
  if (!c) throw new Error("Cannot prepare the migration drawing");
  paint(c);
  const atlas = new CanvasTexture(sheet);
  atlas.flipY = false;
  return atlas;
}
