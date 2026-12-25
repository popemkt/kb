/**
 * Only the hubs, the focus, the hover and search matches may bloom (L2). A
 * node can carry any stored colour — a tag's palette colour, a `sys.f.color`
 * taken verbatim, a `fixed:` colour, any `#rgb`/`#rrggbb`/`#rrggbbaa` from
 * the swatch editor — so the proof is over colour space, not a palette: at
 * rest, and under any lift, no fragment passes white, for the unit cube's
 * corners, every pure channel and a seeded spread of colours, under the ink
 * of every contributed design system in both variants (read from their sheets), on
 * the ground each theme stands on, and for every contributed graph theme: the themes are the
 * implementations, and the bloom rule is their one contract. A theme that
 * blooms lets its hubs pass white on a dark ground; a theme that does not, and any theme on a light one, never does.
 * The shader caps a lift at each fragment's own headroom; this checks the cap. And emphasis is seen on every ground:
 * it moves a node away from the ground it stands on, never into it.
 */
import { describe, expect, it } from "vitest";
import { Effect } from "effect";
import { makeKernel } from "@kb/plugin";
import { BLOOM_THRESHOLD, NUMBER_OPS } from "@kb/scene";
import { oklchToRgb, TAG_PALETTE } from "@kb/ui-sdk";
import { PAGE_SHEETS as SHEETS } from "@/test-support/design-systems";
import {
  GLOW,
  GraphThemePoint,
  graphThemesPlugin,
  peakChannel,
  shadeNode,
  type GraphTheme,
  type NodeLighting,
  type Rgb,
} from "@kb/graph-ui";

const CONTRIBUTED_IDS = [...SHEETS.systems.keys()];

/** The graph themes the page holds, read from a kernel of their own. */
const THEMES: readonly GraphTheme[] = (() => {
  const kernel = makeKernel({ host: "page" });
  Effect.runSync(kernel.sync([graphThemesPlugin]));
  return kernel.contributions(GraphThemePoint).map(({ value }) => value);
})();

/** An sRGB channel (0–1) as a linear one, as three stores a colour. */
function linear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function hexRgb(hex: string): Rgb {
  const n = Number.parseInt(hex.slice(1), 16);
  return [linear(((n >> 16) & 255) / 255), linear(((n >> 8) & 255) / 255), linear((n & 255) / 255)];
}

/** A token of one appearance, as the linear colour three holds. */
function tokenRgb(id: string, variant: "light" | "dark", token: string): Rgb {
  const srgb = oklchToRgb(SHEETS.resolve(id, variant, token));
  if (srgb === null) throw new Error(`${id}/${variant}: ${token} is not oklch`);
  return [linear(srgb.r / 255), linear(srgb.g / 255), linear(srgb.b / 255)];
}

const luminance = NUMBER_OPS.luminance;
/** WCAG contrast of two linear colours, each as a screen shows it (capped at white). */
function contrast(a: Rgb, b: Rgb): number {
  const [low, high] = [a, b]
    .map((c) => luminance(NUMBER_OPS.minColor(c, NUMBER_OPS.white)) + 0.05)
    .toSorted((x, y) => x - y);
  return (high ?? 1) / (low ?? 1);
}

/** Each appearance's ink (`--foreground`) and the ground a theme stands on in it. */
const appearances = (theme: GraphTheme) =>
  CONTRIBUTED_IDS.flatMap((id) =>
    (["light", "dark"] as const).map((variant) => ({
      name: `${id} ${variant}`,
      variant,
      ink: tokenRgb(id, variant, "--foreground"),
      ground: tokenRgb(id, variant, theme.scene.ground[variant]),
    })),
  );

/** The unit cube's corners (every pure channel and mix of full channels) … */
const CORNERS: Rgb[] = [0, 1].flatMap((r) =>
  [0, 1].flatMap((g) => [0, 1].map((b): Rgb => [r, g, b])),
);
/** … the reviewer's crossing colours, and a seeded spread of the rest. */
const NAMED: Rgb[] = ["#0000ff", "#ff0000", "#00ffff", "#ffffff", "#ff00aa", "#ff00ff"].map(hexRgb);
let seed = 17;
const random = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const SPREAD: Rgb[] = Array.from({ length: 64 }, (): Rgb => [random(), random(), random()]);
const COLOURS: Rgb[] = [...CORNERS, ...NAMED, ...SPREAD, ...TAG_PALETTE.map(hexRgb)];

/** Lifts to try: the two roles', and far past them (the cap must hold whatever the value). */
const LIFTS = [GLOW.rising, GLOW.neighbour, 0.5, 1, 4];

const lightings = (theme: GraphTheme): (NodeLighting & { name: string; light: boolean })[] =>
  appearances(theme).map((a) => ({
    ...a,
    form: theme.form,
    surface: theme.scene.surface,
    glows: theme.scene.bloom !== null,
    light: a.variant === "light",
  }));

/** The fragments that show a solid's body: from its shaded side to its key, off the silhouette. */
const BODY = [0.15, 0.35, 0.55, 0.75];
/** A node's body as it is drawn, averaged: what the eye takes for its colour. */
function body(hue: Rgb, lighting: NodeLighting, glow: number, lift = 0): Rgb {
  const { ground, ink, surface, glows } = lighting;
  return BODY.map((key) =>
    NUMBER_OPS.minColor(
      shadeNode(
        NUMBER_OPS,
        { hue, ground, ink, key, rim: 0, presence: 1, glow, lift },
        surface,
        glows,
      ),
      NUMBER_OPS.white,
    ),
  ).reduce(
    (sum, c) => NUMBER_OPS.addColor(sum, NUMBER_OPS.scale(c, 1 / BODY.length)),
    NUMBER_OPS.black,
  );
}

describe.each(THEMES.map((theme) => [theme.key.id, theme] as const))(
  "3D light over every storable colour, %s theme",
  (_id, theme) => {
    const blooms = theme.scene.bloom !== null;
    for (const lighting of lightings(theme)) {
      it(`keeps a resting node, and any lift, at or under white in ${lighting.name}`, () => {
        for (const colour of COLOURS) {
          expect(peakChannel(colour, lighting, 0), `rest ${colour.join(",")}`).toBeLessThanOrEqual(
            BLOOM_THRESHOLD + 1e-9,
          );
          for (const lift of LIFTS) {
            expect(
              peakChannel(colour, lighting, 0, lift),
              `lift ${lift} ${colour.join(",")}`,
            ).toBeLessThanOrEqual(BLOOM_THRESHOLD + 1e-9);
          }
        }
      });
    }

    it("moves an emphasised node away from the ground, the more the stronger", () => {
      for (const lighting of lightings(theme)) {
        for (const hex of TAG_PALETTE) {
          const off = (glow: number, lift = 0) =>
            contrast(body(hexRgb(hex), lighting, glow, lift), lighting.ground);
          const said = `${hex} in ${lighting.name}`;
          const steps = [
            off(0),
            off(0, GLOW.rising),
            off(GLOW.hub),
            off(GLOW.hover),
            off(GLOW.focus),
          ];
          // On dark a channel already at white has no headroom, so a step there may stand still.
          expect(steps, said).toEqual(steps.toSorted((x, y) => x - y));
          if (lighting.light) expect(off(GLOW.hub), `hub ${said}`).toBeGreaterThan(off(0) * 1.1);
          // A bullet is never emphasised by its light (`force3d-bullets`), so it owes no contrast here.
          if (theme.form !== "bullet")
            expect(off(GLOW.hover), `hover ${said}`).toBeGreaterThanOrEqual(3);
        }
      }
    });

    it(
      blooms
        ? "lets every hub of a tag colour bloom on a dark ground, and none on a light one"
        : "never blooms: no glow, however strong, passes white",
      () => {
        for (const lighting of lightings(theme)) {
          for (const hex of TAG_PALETTE) {
            const hub = peakChannel(hexRgb(hex), lighting, GLOW.hub);
            if (blooms && !lighting.light) expect(hub).toBeGreaterThan(BLOOM_THRESHOLD);
            else expect(hub).toBeLessThanOrEqual(BLOOM_THRESHOLD + 1e-9);
          }
          if (blooms && !lighting.light) continue;
          for (const colour of COLOURS)
            for (const glow of [1, 4])
              expect(peakChannel(colour, lighting, glow, 1)).toBeLessThanOrEqual(
                BLOOM_THRESHOLD + 1e-9,
              );
        }
      },
    );
  },
);
