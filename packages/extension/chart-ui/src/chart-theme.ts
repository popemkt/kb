/**
 * A chart's look, from the design system's tokens: a Vega-Lite config the
 * chart is compiled under, so a spec's own `config` still wins. Vega paints
 * SVG attributes, which hold no `var()`, so the tokens are read resolved
 * (`readTokenColor`) and read again when the appearance changes, like every
 * renderer that copies token values out (DESIGN-UI.md → Design tokens).
 */
import { graphLabelFont, readTokenColor } from "@kb/ui-sdk";

/** A type step's size in px, read from the design system (`--type-<step>`). */
function typeStep(step: "label" | "meta" | "ui", fallback: number): number {
  if (typeof document === "undefined") return fallback;
  const raw = getComputedStyle(document.documentElement).getPropertyValue(`--type-${step}`);
  const px = Number.parseFloat(raw);
  return Number.isFinite(px) ? px : fallback;
}

/**
 * The chart ramp's steps as categories, in an order that puts neighbours far
 * apart in lightness (3, 5, 2, 4, 1): the ramp is one hue light to dark, so
 * order is all that tells adjacent series apart.
 */
// GAP [[01M4187DVGXP15CV2JX8Z5Q6V2]] A design system carries a sequential chart ramp
// (--chart-1..5) and no categorical palette; categories reorder the ramp.
const CATEGORY_STEPS = [3, 5, 2, 4, 1] as const;

/** The room between two bars, as a share of the step from one to the next. */
const BAR_GAP = 0.3;

/** The least room between two labels of an axis, in px. */
const LABEL_GAP = 8;

/**
 * How wide a label under an x axis may be, in px: under a bar, the bar's own
 * step, so each bar keeps its name, cut short where it is longer; no less
 * than 80, below which `labelOverlap` leaves labels out rather than cut them
 * to a letter or two. An axis with no bars has no step to keep to.
 */
const X_LABEL_LIMIT = {
  expr: `bandwidth('x') > 0 ? max(80, bandwidth('x') / ${1 - BAR_GAP} - ${LABEL_GAP}) : 140`,
};

/** The Vega-Lite config every kb chart is drawn under, for the appearance showing now. */
export function chartTheme(): Record<string, unknown> {
  const ink = readTokenColor("--foreground");
  const muted = readTokenColor("--muted-foreground");
  const rule = readTokenColor("--border");
  const accent = readTokenColor("--primary");
  const ground = readTokenColor("--background");
  const ramp = ([1, 2, 3, 4, 5] as const).map((step) => readTokenColor(`--chart-${step}`));
  const categories = CATEGORY_STEPS.map((step) => readTokenColor(`--chart-${step}`));
  const font = graphLabelFont("ui");
  const label = typeStep("label", 11);
  const title = typeStep("meta", 12);
  const guideLabel = { labelColor: muted, labelFont: font, labelFontSize: label };
  const guideTitle = {
    titleColor: muted,
    titleFont: font,
    titleFontSize: title,
    titleFontWeight: 500,
  };
  return {
    background: null,
    font,
    padding: 4,
    view: { stroke: null },
    title: {
      color: ink,
      font,
      fontSize: typeStep("ui", 13),
      fontWeight: 600,
      anchor: "start",
      offset: 12,
    },
    axis: {
      ...guideLabel,
      ...guideTitle,
      domainColor: rule,
      gridColor: rule,
      tickColor: rule,
      ticks: false,
      labelPadding: 6,
      titlePadding: 10,
      labelFlush: false,
      labelOverlap: true,
      labelSeparation: LABEL_GAP,
    },
    axisX: { grid: false, domain: true, labelAngle: 0, labelLimit: X_LABEL_LIMIT },
    axisY: { domain: false, gridDash: [2, 3] },
    axisBand: { grid: false },
    axisQuantitative: { tickCount: 5 },
    scale: { bandPaddingInner: BAR_GAP, bandPaddingOuter: 0.15 },
    legend: { ...guideLabel, ...guideTitle, symbolType: "circle", symbolSize: 64, rowPadding: 6 },
    header: { ...guideLabel, ...guideTitle },
    mark: { color: accent, tooltip: true },
    bar: { color: accent, cornerRadiusEnd: 4, stroke: ground, strokeWidth: 1 },
    rect: { color: accent },
    arc: { stroke: ground, strokeWidth: 2 },
    area: { color: accent, fillOpacity: 0.18, line: { color: accent, strokeWidth: 2 } },
    line: { color: accent, strokeWidth: 2 },
    point: { color: accent, filled: true, size: 90, stroke: ground, strokeWidth: 1.5 },
    circle: { color: accent, size: 90, stroke: ground, strokeWidth: 1.5 },
    rule: { color: muted },
    text: { color: ink, font, fontSize: label },
    range: {
      category: categories,
      ordinal: ramp,
      ramp,
      heatmap: ramp,
    },
  };
}
