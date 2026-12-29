import { LIGHT_TRAILS, TRAIL_PALETTES } from "@kb/backdrops";
import type { Variation } from "../scene/seed";

/** Both sides of the exposure share a white-hot crossing at 0.5. The paper
 * colours describe a strand's ink before the hottest marks burn through it. */
export const STOPS = [0, 0.14, 0.3, 0.5, 0.6, 0.76, 1] as const;
type Ramp = readonly number[] & { readonly length: typeof STOPS.length };
type Palette = (typeof TRAIL_PALETTES)[number];

const PALETTES: Record<Palette, { night: Ramp; paper: Ramp }> = {
  classic: {
    night: [0x3a22ff, 0x1450ea, 0x3aa0f2, 0xeef6ff, 0xffe9cf, 0xffb45a, 0xe0702a],
    paper: [0x4434d6, 0x2a58dc, 0x4585ea, 0x4a66d2, 0x9a6bb4, 0xcf7a30, 0xb04e20],
  },
  aurora: {
    night: [0x6414db, 0x6846ee, 0x70a3ff, 0xf4fcff, 0xccffef, 0x4beeb2, 0x12a593],
    paper: [0x5a259c, 0x6447c5, 0x5c85c9, 0x5260be, 0x498ba6, 0x189b7d, 0x0b695f],
  },
  orchid: {
    night: [0x3428e8, 0x7423ea, 0xbf6dff, 0xffeeff, 0xffd7eb, 0xff6598, 0xea365e],
    paper: [0x3f379c, 0x673ccf, 0x9459d3, 0x8f56c3, 0xbd5d98, 0xd6417a, 0xb52054],
  },
  ember: {
    night: [0x990b44, 0xe22034, 0xff6230, 0xfff4da, 0xffe9a5, 0xffb12a, 0xf25212],
    paper: [0x861138, 0xbb2232, 0xe4502b, 0xc54129, 0xde7432, 0xd49112, 0xbc4d13],
  },
  lagoon: {
    night: [0x0831a3, 0x1369d6, 0x43b9ff, 0xe5fcff, 0xc0fffa, 0x22d8e5, 0x0c9dbe],
    paper: [0x183e87, 0x1763bd, 0x3494d4, 0x236abc, 0x248ebf, 0x069ba8, 0x116985],
  },
  firefly: {
    night: [0x004d67, 0x098278, 0x34d999, 0xf4fff1, 0xf3ffc6, 0xc5f343, 0x77b928],
    paper: [0x174e68, 0x087369, 0x2f976c, 0x218770, 0x6e9949, 0x91a116, 0x567618],
  },
  rose: {
    night: [0x8b175c, 0xc73279, 0xf582b1, 0xfff3ee, 0xffdfcd, 0xffa084, 0xe86250],
    paper: [0x85265c, 0xab3564, 0xd86091, 0xb25172, 0xc46a6e, 0xd97252, 0xb94438],
  },
  solstice: {
    night: [0x045579, 0x087f96, 0x38cabe, 0xeafffd, 0xffdec7, 0xff8547, 0xe03d29],
    paper: [0x1c5268, 0x117188, 0x339593, 0x398299, 0xb37c69, 0xde6731, 0xa33e21],
  },
  silver: {
    night: [0x373e60, 0x687799, 0x9baece, 0xf5faff, 0xfffcf6, 0xc8c6c6, 0x807e88],
    paper: [0x33384f, 0x484f69, 0x717d96, 0x475068, 0x797984, 0x847c7a, 0x514e55],
  },
};

export function paletteFor(choice: string, vary: Variation): Palette {
  if (choice === "shuffle") return vary.pick("palette", TRAIL_PALETTES);
  return TRAIL_PALETTES.find((id) => id === choice) ?? LIGHT_TRAILS.palette.default;
}

/** Convert display values once when the look changes. Light adds directly.
 * An ink transmits a fraction of the paper's light, so its negative log adds. */
export function trailColours(id: Palette, dark: boolean) {
  const { night, paper } = PALETTES[id];
  return (dark ? night : paper).map((hex) => {
    const channel = (shift: number) => {
      const c = ((hex >> shift) & 255) / 255;
      const light = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      return dark ? light : -Math.log(Math.max(0.004, light));
    };
    return [channel(16), channel(8), channel(0)] as const;
  });
}
