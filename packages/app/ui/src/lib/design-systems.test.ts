/**
 * Contrast guards over every contributed design system (DESIGN-UI.md →
 * Design tokens → Design systems): each system's text meets WCAG AA against
 * the ground it sits on, on the solid token pairs, on the grounds the UI
 * composes and on tag chips — computed from the oklch values in each
 * system's sheet as its contribution carries it, not from a copy. What a
 * system must be to be contributed at all (its blocks, its completeness
 * against layer 1, both variants resolving) is the design-system point's
 * contract (`design-system-point.contract.test.tsx`); these run over the
 * same list.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { __unstable__loadDesignSystem } from "@tailwindcss/node";
import { Scanner } from "@tailwindcss/oxide";
import { parseSync } from "oxc-parser";
import { describe, expect, it } from "vitest";
import {
  INLINE_TEXT_CLASSES,
  oklchToRgb,
  TAG_PALETTE,
  tagChipColors,
  tagColorAlpha,
} from "@kb/ui-sdk";
import { browserSources } from "@/test-support/browser-packages";
import { PAGE_DESIGN_SYSTEMS, PAGE_SHEETS as SHEETS } from "@/test-support/design-systems";

const src = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const CONTRIBUTED_IDS = [...SHEETS.systems.keys()];

/** An opaque sRGB colour, 0–255 per channel, as the browser paints it. */
type Rgb = readonly [r: number, g: number, b: number];

function rgbOf(color: string): Rgb {
  const rgb = oklchToRgb(color);
  if (rgb === null) throw new Error(`not an oklch colour: ${color}`);
  if (rgb.alpha < 1) throw new Error(`translucent colour in a contrast pair: ${color}`);
  return [rgb.r, rgb.g, rgb.b];
}

/** sRGB byte → linear light (WCAG 2 relative luminance). */
function linear(byte: number): number {
  const v = byte / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function luminance([r, g, b]: Rgb): number {
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].toSorted((x, y) => y - x);
  return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05);
}

/** The least contrast of words (WCAG AA, body text), and of a mark: an icon, a separator, the focus ring (1.4.11). */
const BODY = 4.5;
const MARK = 3;

/**
 * The inks a page is written in, loudest first (DESIGN-UI.md → Design tokens
 * → Inks), and the least one stands from the next: the contrast between
 * them, which is what tells a title from its second line and that from its
 * hint.
 */
const INKS = [
  "--foreground",
  "--muted-foreground",
  "--faint-foreground",
  "--mark-foreground",
] as const;
const STEP = 1.2;

/** The page's own surfaces, each of which may carry any ink. */
const SURFACES = ["--background", "--card", "--popover", "--sidebar"] as const;

/**
 * Text and the ground it is set on, each held to WCAG AA for body text,
 * 4.5:1. Every pair here is body-sized text somewhere — the accent colours
 * reference links (`.kb-md-ref`), the warning colour inline notices
 * (`text-warning`) — so none is graded at the 3:1 large-text/UI floor.
 */
const PAIRS: readonly (readonly [text: string, ground: string])[] = [
  ["--foreground", "--background"],
  ["--card-foreground", "--card"],
  ["--popover-foreground", "--popover"],
  ["--secondary-foreground", "--secondary"],
  ["--accent-foreground", "--accent"],
  ["--muted-foreground", "--muted"],
  ["--muted-foreground", "--accent"],
  ...["--muted-foreground", "--faint-foreground"].flatMap((ink) =>
    SURFACES.map((ground) => [ink, ground] as const),
  ),
  ["--primary-foreground", "--primary"],
  ["--primary", "--background"],
  ["--destructive", "--background"],
  ["--warning", "--background"],
  ["--sidebar-foreground", "--sidebar"],
  ["--sidebar-accent-foreground", "--sidebar-accent"],
  ["--sidebar-primary-foreground", "--sidebar-primary"],
  ["--lab-ink", "--lab-ground"],
];

/**
 * The grounds the focus ring stands on. It is drawn clear of the control
 * that holds the focus (`kb-ring`), so its ground is what the control sits
 * in, never the control's own fill (`--primary`, `--sidebar-accent`).
 */
const RING_GROUNDS = [
  "--background",
  "--card",
  "--popover",
  "--sidebar",
  "--muted",
  "--secondary",
  "--accent",
] as const;

describe("design systems: contrast (WCAG AA)", () => {
  // The measure itself, from the rejecting side: a luminance or oklch
  // conversion that drifted would pass every pair above by accident.
  it("measures black on white at 21:1, a colour on itself at 1:1, and grey below AA", () => {
    const black = rgbOf("oklch(0 0 0)");
    const white = rgbOf("oklch(1 0 0)");
    expect(contrast(black, white)).toBeCloseTo(21, 1);
    expect(contrast(white, black)).toBeCloseTo(21, 1);
    expect(contrast(white, white)).toBeCloseTo(1, 5);
    expect(contrast(rgbOf("oklch(0.75 0 0)"), white)).toBeLessThan(BODY);
  });

  const cases = CONTRIBUTED_IDS.flatMap((id) =>
    (["light", "dark"] as const).map((variant) => ({ id, variant })),
  );
  it.each(cases)("$id/$variant text meets AA on its ground", ({ id, variant }) => {
    const value = (token: string) => rgbOf(SHEETS.resolve(id, variant, token));
    const failures = PAIRS.map(([text, ground]) => ({
      name: `${id}/${variant} ${text} on ${ground}`,
      ratio: contrast(value(text), value(ground)),
    }))
      .filter(({ ratio }) => ratio < BODY)
      .map(({ name, ratio }) => `${name}: ${ratio.toFixed(2)}`);
    expect(failures).toEqual([]);
  });

  it.each(cases)("$id/$variant the focus ring is seen on every ground", ({ id, variant }) => {
    // Opaque by construction: `rgbOf` refuses a ring that lets its ground through.
    const value = (token: string) => rgbOf(SHEETS.resolve(id, variant, token));
    const failures = RING_GROUNDS.map((ground) => ({
      ground,
      ratio: contrast(value("--ring"), value(ground)),
    }))
      .filter(({ ratio }) => ratio < MARK)
      .map(({ ground, ratio }) => `--ring on ${ground}: ${ratio.toFixed(2)}`);
    expect(failures).toEqual([]);
  });

  it.each(cases)("$id/$variant the focus ring is the look's accent", ({ id, variant }) => {
    const hueOf = (token: string) => {
      const { a, b } = oklchOklab(SHEETS.resolve(id, variant, token));
      return { chroma: Math.hypot(a, b), hue: (Math.atan2(b, a) * 180) / Math.PI };
    };
    const [ring, accent] = [hueOf("--ring"), hueOf("--primary")];
    const turn = Math.abs(ring.hue - accent.hue);
    expect(Math.min(turn, 360 - turn)).toBeLessThanOrEqual(10);
    expect(ring.chroma).toBeGreaterThanOrEqual(accent.chroma / 2);
  });

  it.each(cases)("$id/$variant a mark's ink meets 3:1 on every surface", ({ id, variant }) => {
    const value = (token: string) => rgbOf(SHEETS.resolve(id, variant, token));
    const ratios = SURFACES.map((ground) => contrast(value("--mark-foreground"), value(ground)));
    expect(Math.min(...ratios)).toBeGreaterThanOrEqual(MARK);
  });

  it("in forced colours every ink is the device's, on the page and in what is chosen", () => {
    const sheet = readFileSync(path.join(src, "forced-colors.css"), "utf8");
    for (const paint of ["CanvasText", "HighlightText"])
      expect(INKS.filter((ink) => !sheet.includes(`${ink}: ${paint} !important;`))).toEqual([]);
  });

  it.each(cases)("$id/$variant each ink stands a step from the next", ({ id, variant }) => {
    const inks = INKS.map((token) => rgbOf(SHEETS.resolve(id, variant, token)));
    const ground = rgbOf(SHEETS.resolve(id, variant, "--background"));
    const loudness = inks.map((ink) => contrast(ink, ground));
    expect(loudness).toEqual(loudness.toSorted((a, b) => b - a));
    const near = inks
      .slice(1)
      .map((ink, i) => ({
        name: `${INKS[i]} and ${INKS[i + 1]}`,
        step: contrast(inks[i] ?? ink, ink),
      }))
      .filter(({ step }) => step < STEP)
      .map(({ name, step }) => `${name}: ${step.toFixed(2)}`);
    expect(near).toEqual([]);
  });
});

/*
 * Text on the grounds the UI composes. A solid token pair says nothing about
 * `text-primary` on `bg-primary/10`, or a link inside a selected row that
 * paints `bg-primary/5` and then `bg-primary/8`: the ground there is a tint
 * composited over whatever surface it sits on. So the grounds are read from
 * the UI's own JSX, not declared. Each element's `className` literals are
 * split into classes by Tailwind's own `Scanner` (the one the build and the
 * liveness test use), and what each paints is what Tailwind compiles it to
 * against `index.css`, or a component role in `tokens.css` that sets `color`.
 * A colour class that paints no design-system token fails: it cannot be
 * measured, and no design system re-colours it.
 *
 * An element that holds words is a site, held to 4.5:1, and so is one that
 * holds a mark (an icon, a bare `×`), held to 3:1. It is measured as each of
 * its looks: an element paints one `bg-*` and sets one `text-*`, which
 * classes under a condition (`a && "…"`, a ternary, a `hover:` variant)
 * change together while the condition holds. A ground is composited in sRGB,
 * the way the browser paints it, over its ancestors' and the page surface
 * under them; an ink is the element's own or the nearest ancestor's,
 * `--foreground` at a component's root.
 *
 * Out of reach of the walk: a component's content mounted into another
 * component's element, which is declared (MOUNTS), and what stands on a
 * ground an element's `style` paints, whose colour is data. A
 * see-through ink is measured as it is painted, over its ground; the lint
 * refuses the class (`design-tokens/no-raw-design-value`), so none is left.
 */

const TOKENS_CSS = readFileSync(path.join(src, "tokens.css"), "utf8");

/** Tailwind compiled against `index.css`: the authority on what a utility paints. */
const TAILWIND = await __unstable__loadDesignSystem(
  readFileSync(path.join(src, "index.css"), "utf8"),
  { base: src },
);

/** Component roles that set a text colour: class → token (`.kb-md-ref` → `--primary`). */
const ROLE_TEXT: ReadonlyMap<string, string> = new Map(
  [...TOKENS_CSS.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(
    (m) => {
      const token = /(?:^|;)\s*color:\s*var\((--[\w-]+)\)/.exec(m[2] ?? "")?.[1];
      if (token === undefined) return [];
      return (m[1] ?? "")
        .split(",")
        .map((s) => /^\s*\.([\w-]+)\s*$/.exec(s)?.[1])
        .filter((c) => c !== undefined)
        .map((c): [string, string] => [c, token]);
    },
  ),
);

/** A colour one class paints: a token and its alpha. */
interface Paint {
  readonly token: string;
  readonly alpha: number;
}

/** What one look of an element paints: its ground and its ink, each left out where it sets none. */
interface Look {
  readonly ground?: Paint;
  readonly ink?: Paint;
}

/** What one element's classes paint, look by look, and its colour classes that name no token. */
interface Layer {
  readonly looks: readonly Look[];
  /** Whether its `style` paints its ground: a colour that is data, which no class says. */
  readonly byStyle: boolean;
  readonly unresolved: readonly string[];
}

/** A place ink is set: where, the least contrast it keeps, the elements it stands in, outermost first. */
interface Site {
  readonly at: string;
  readonly least: number;
  readonly chain: readonly Layer[];
}

/**
 * What a utility paints, as Tailwind compiles it: a layer-1 token at some
 * alpha, as ground (`background-color`) or ink (`color`); nothing (not a
 * colour, or `transparent` / `currentcolor` / `inherit`); or a colour that is
 * no layer-1 token — a palette value such as `text-amber-600`, which no
 * design system re-colours and this guard cannot measure, so it fails.
 */
type Resolved =
  | { readonly kind: "ground" | "ink"; readonly token: string; readonly alpha: number }
  | { readonly kind: "none" }
  | { readonly kind: "unresolved"; readonly value: string };

const RESOLVED = new Map<string, Resolved>();

function compileUtility(utility: string): Resolved {
  const role = ROLE_TEXT.get(utility);
  if (role !== undefined) return { kind: "ink", token: role, alpha: 1 };
  const css = TAILWIND.candidatesToCss([utility])[0] ?? "";
  const decl = /(?<![\w-])(background-color|color):\s*([^;]+);/.exec(css);
  if (decl === null) return { kind: "none" };
  // An important declaration (`bg-x!`) paints the same token.
  const value = (decl[2] ?? "").trim().replace(/\s*!important$/, "");
  if (/^(transparent|currentcolor|inherit)$/i.test(value)) return { kind: "none" };
  const ref =
    /^var\((--[\w-]+)\)$/.exec(value) ??
    // A ground a style sheet may name where it is not the usual one: its usual one.
    /^var\(--[\w-]+, var\((--[\w-]+)\)\)$/.exec(value) ??
    /^color-mix\(in oklab, var\((--[\w-]+)\) ([\d.]+)%, transparent\)$/.exec(value);
  const token = ref?.[1];
  if (token === undefined || !SHEETS.layer1.base.has(token)) return { kind: "unresolved", value };
  const alpha = ref?.[2] === undefined ? 1 : Number(ref[2]) / 100;
  return { kind: decl[1] === "background-color" ? "ground" : "ink", token, alpha };
}

function resolveUtility(utility: string): Resolved {
  let hit = RESOLVED.get(utility);
  if (hit === undefined) RESOLVED.set(utility, (hit = compileUtility(utility)));
  return hit;
}

/** A class's variants (`hover:`) and its utility, split at the last `:` outside brackets. */
function splitVariants(candidate: string): { utility: string; variants: string } {
  let depth = 0;
  let last = -1;
  for (let i = 0; i < candidate.length; i++) {
    const ch = candidate[i];
    if (ch === "[" || ch === "(") depth++;
    else if (ch === "]" || ch === ")") depth--;
    else if (ch === ":" && depth === 0) last = i;
  }
  return { utility: candidate.slice(last + 1), variants: candidate.slice(0, last + 1) };
}

type AstNode = { readonly type: string; readonly start: number } & Record<string, unknown>;
const isNode = (v: unknown): v is AstNode =>
  typeof v === "object" && v !== null && typeof (v as { type?: unknown }).type === "string";
const childrenOf = (node: AstNode): AstNode[] =>
  Object.entries(node).flatMap(([key, v]) =>
    key === "parent" ? [] : (Array.isArray(v) ? v : [v]).filter(isNode),
  );

/** Where a condition was taken: the ternary or `&&`, and which side of it. */
interface Turn {
  readonly at: number;
  readonly side: string;
}

/** The string literals under a `className` value, each with the turns that lead to it. */
function classLiterals(
  node: AstNode,
  turns: readonly Turn[] = [],
): { text: string; turns: readonly Turn[] }[] {
  if (node.type === "Literal" && typeof node["value"] === "string") {
    return [{ text: node["value"], turns }];
  }
  if (node.type === "TemplateElement") {
    const cooked = (node["value"] as { cooked?: string } | undefined)?.cooked ?? "";
    return [{ text: cooked, turns }];
  }
  const guards = node.type === "ConditionalExpression" || node.type === "LogicalExpression";
  return Object.entries(node).flatMap(([key, value]) => {
    if (key === "parent") return [];
    const taken = guards && !["test", "left"].includes(key);
    const under = taken ? [...turns, { at: node.start, side: key }] : turns;
    return (Array.isArray(value) ? value : [value])
      .filter(isNode)
      .flatMap((child) => classLiterals(child, under));
  });
}

/** What an element's classes paint under one condition: the turns taken and the variants met. */
interface Rule extends Look {
  readonly turns: readonly Turn[];
  readonly variants: string;
}

/** Whether both can hold at once: no ternary is taken both ways. */
const together = (a: Rule, b: Rule): boolean =>
  a.turns.every((t) => b.turns.every((u) => t.at !== u.at || t.side === u.side));

/** Whether `a` holds whenever `b` does: the same turns or fewer, met by the same variants or none. */
const holdsWith = (a: Rule, b: Rule): boolean =>
  (a.variants === "" || a.variants === b.variants) &&
  a.turns.every((t) => b.turns.some((u) => t.at === u.at && t.side === u.side));

/**
 * An element's looks: at rest, and with every condition its classes name,
 * alone and beside each other one it can meet. Of the rules that hold in a
 * look, one with a variant beats one without, as Tailwind orders them, and
 * the later written beats the earlier, as `cn` merges them.
 */
function looksOf(rules: readonly Rule[]): readonly Look[] {
  const rest: Rule = { turns: [], variants: "" };
  const states = [rest, ...rules.filter((r) => r.turns.length > 0 || r.variants !== "")];
  const looks = states.flatMap((a, i) =>
    states
      .slice(i)
      .filter((b) => together(a, b))
      .map((b): Look => {
        const held = rules.filter((r) => holdsWith(r, a) || holdsWith(r, b));
        const ranked = [
          ...held.filter((r) => r.variants === ""),
          ...held.filter((r) => r.variants !== ""),
        ];
        const ground = ranked.findLast((r) => r.ground !== undefined)?.ground;
        const ink = ranked.findLast((r) => r.ink !== undefined)?.ink;
        return { ...(ground && { ground }), ...(ink && { ink }) };
      }),
  );
  return [...new Map(looks.map((look) => [JSON.stringify(look), look])).values()];
}

/** An element's JSX attribute called `name`, if it has one. */
function attributeOf(element: AstNode, name: string): AstNode | undefined {
  const opening = element["openingElement"] as AstNode;
  return (opening["attributes"] as unknown[])
    .filter(isNode)
    .find((a) => a.type === "JSXAttribute" && (a["name"] as { name?: string }).name === name);
}

/**
 * The layer an element's class attribute paints: `className` for the element
 * itself, `textClassName` for the text column a line (`OutlineLine`) draws
 * around its `text`.
 */
function layerOf(
  element: AstNode,
  name: "className" | "textClassName" = "className",
): { layer: Layer; classes: readonly string[] } {
  const value = attributeOf(element, name)?.["value"];
  const rules: Rule[] = [];
  const unresolved: string[] = [];
  const classes: string[] = [];
  for (const { text, turns } of isNode(value) ? classLiterals(value) : []) {
    const hits = new Scanner({}).getCandidatesWithPositions({ content: text, extension: "html" });
    for (const { candidate } of hits) {
      classes.push(candidate);
      const { utility, variants } = splitVariants(candidate);
      const paint = resolveUtility(utility);
      if (paint.kind === "unresolved") unresolved.push(`${candidate} (${paint.value})`);
      if (paint.kind !== "ground" && paint.kind !== "ink") continue;
      const { kind, token, alpha } = paint;
      rules.push({ turns, variants, [kind]: { token, alpha } });
    }
  }
  const byStyle = name === "className" && paintsByStyle(element);
  return { layer: { looks: looksOf(rules), byStyle, unresolved }, classes };
}

/** The least contrast a string keeps where it is drawn: a bare symbol is a mark, anything else is words. */
function leastOfText(text: string): number | undefined {
  if (text === "") return undefined;
  return /[\p{L}\p{N}]/u.test(text) ? BODY : MARK;
}

/** The most any of `values` asks, where one is drawn as text. */
function leastAmong(values: readonly unknown[]): number | undefined {
  const asked = values
    .filter(isNode)
    .map(leastOf)
    .filter((n) => n !== undefined);
  return asked.length === 0 ? undefined : Math.max(...asked);
}

/** The least contrast a value drawn as text keeps; none for one that draws no text of its own. */
function leastOf(value: AstNode): number | undefined {
  switch (value.type) {
    case "JSXExpressionContainer":
      return leastAmong([value["expression"]]);
    case "JSXEmptyExpression":
    case "JSXElement":
    case "JSXFragment":
      return undefined;
    case "ConditionalExpression":
      return leastAmong([value["consequent"], value["alternate"]]);
    case "JSXText":
    case "Literal":
      return leastOfText(typeof value["value"] === "string" ? value["value"].trim() : "");
    default:
      return BODY;
  }
}

/** The least contrast of the text an element holds of its own (not only its child elements), if it holds any. */
function leastHeld(element: AstNode): number | undefined {
  const { name = "" } = (element["openingElement"] as AstNode)["name"] as { name?: string };
  if (name === "input" || name === "textarea") return BODY;
  return leastAmong(element["children"] as unknown[]);
}

/** Whether an element's `style` paints its ground: a colour that is data, which no class says. */
function paintsByStyle(element: AstNode): boolean {
  const value = attributeOf(element, "style")?.["value"];
  const paints = (node: AstNode): boolean =>
    node.type === "Property"
      ? /^background(?:Color)?$/.test((node["key"] as { name?: string }).name ?? "")
      : childrenOf(node).some(paints);
  return isNode(value) && paints(value);
}

/** An icon: a component that closes itself, named as one or told how big its glyph is. */
function isIcon(element: AstNode): boolean {
  const opening = element["openingElement"] as AstNode;
  const { name = "" } = opening["name"] as { name?: string };
  return (
    opening["selfClosing"] === true &&
    /^[A-Z]/.test(name) &&
    (/(?:Icon|Glyph)$/.test(name) || attributeOf(element, "weight") !== undefined)
  );
}

/**
 * One module's sites, every element's chain by class (for MOUNTS), and
 * every colour class that names no token, as `file:line: class (value)`.
 */
function scanModule(file: string, source: string) {
  const sites: Site[] = [];
  const unresolved: string[] = [];
  const hosts = new Map<string, readonly Layer[]>();
  const lineOf = (at: number) => source.slice(0, at).split("\n").length;
  const walk = (node: AstNode, chain: readonly Layer[]): void => {
    if (node.type !== "JSXElement") {
      for (const child of childrenOf(node)) walk(child, chain);
      return;
    }
    const at = `${file}:${lineOf(node.start)}`;
    const enter = (name: "className" | "textClassName", under: readonly Layer[]) => {
      const { layer, classes } = layerOf(node, name);
      const within = [...under, layer];
      for (const c of classes) if (!hosts.has(c)) hosts.set(c, within);
      for (const u of layer.unresolved) unresolved.push(`${at}: ${u}`);
      return within;
    };
    const own = enter("className", chain);
    const least = leastHeld(node) ?? (isIcon(node) ? MARK : undefined);
    if (least !== undefined) sites.push({ at, least, chain: own });
    // A line's text column is a layer inside the line, and its `text` is
    // drawn there: walked under that layer, everything else under the line.
    const text = attributeOf(node, "text");
    const column = text !== undefined && attributeOf(node, "textClassName") !== undefined;
    if (column) walk(text, enter("textClassName", own));
    const parts = childrenOf(node).flatMap((c) =>
      c === node["openingElement"] ? childrenOf(c) : [c],
    );
    for (const part of parts) if (!column || part !== text) walk(part, own);
  };
  walk(parseSync(file, source).program as unknown as AstNode, []);
  return { sites, hosts, unresolved };
}

/**
 * `renderInlineMarkdown` (`@kb/ui-sdk`'s lib/md-edit.ts) writes its elements with the DOM
 * API, which the JSX walk cannot read. Its text classes are exported, so the
 * guard scans them as one text element each — the classes the builder writes,
 * not a copy of them.
 */
const INLINE_BUILDER = "@kb/ui-sdk/lib/md-edit.inline-builder.tsx";
const INLINE_BUILDER_SOURCE = Object.values(INLINE_TEXT_CLASSES)
  .map((c) => `<span className="${c}">text</span>;`)
  .join("\n");

/**
 * Content one component mounts into another's element, which the per-module
 * walk cannot see: the guest module's sites are measured again under the
 * host element's chain. `at` is a class the host element carries.
 */
const MOUNTS: readonly { host: string; at: string; guest: string }[] = [
  // A row's content (NodeTextHost → MdView: text, refs, links) sits in the
  // row's `.node-content`, under a selected row's two primary tints.
  {
    host: "@kb/ui-sdk/components/node-row.tsx",
    at: "node-content",
    guest: "@kb/ui-sdk/components/md-view.tsx",
  },
  // The inline markdown inside it is built as DOM, not JSX, so its classes
  // are measured through INLINE_BUILDER.
  {
    host: "@kb/ui-sdk/components/node-row.tsx",
    at: "node-content",
    guest: INLINE_BUILDER,
  },
];

/**
 * Every component module of the page, keyed by its path in `@kb/ui`'s src, or
 * by its package and path for every other browser package.
 */
function uiModules(): Map<string, string> {
  const out = new Map<string, string>([[INLINE_BUILDER, INLINE_BUILDER_SOURCE]]);
  for (const { name, src: root } of browserSources()) {
    for (const entry of readdirSync(root, { recursive: true })) {
      const file = String(entry);
      if (!file.endsWith(".tsx") || /\.(test|stories)\.tsx$/.test(file)) continue;
      out.set(
        name === "@kb/ui" ? file : path.join(name, file),
        readFileSync(path.join(root, file), "utf8"),
      );
    }
  }
  return out;
}

/** Every site, mounted ones included, and every unresolved colour class; a stale mount throws. */
function scanUi(
  modules: ReadonlyMap<string, string>,
  mounts = MOUNTS,
): { sites: Site[]; unresolved: string[] } {
  const byFile = new Map([...modules].map(([file, source]) => [file, scanModule(file, source)]));
  const mounted = mounts.flatMap(({ host, at, guest }) => {
    const hostChain = byFile.get(host)?.hosts.get(at);
    const guestSites = byFile.get(guest)?.sites;
    if (hostChain === undefined || guestSites === undefined || guestSites.length === 0) {
      throw new Error(`stale mount: ${guest} into ${host} .${at}`);
    }
    return guestSites.map((s) => ({
      ...s,
      at: `${s.at} in ${host}`,
      chain: [...hostChain, ...s.chain],
    }));
  });
  const scans = [...byFile.values()];
  return {
    sites: [...scans.flatMap((f) => f.sites), ...mounted],
    unresolved: scans.flatMap((f) => f.unresolved).toSorted(),
  };
}

const over = (top: Rgb, alpha: number, under: Rgb): Rgb => [
  top[0] * alpha + under[0] * (1 - alpha),
  top[1] * alpha + under[1] * (1 - alpha),
  top[2] * alpha + under[2] * (1 - alpha),
];

/** An ink on the ground it lands on, and how that ground was made. */
interface Setting {
  readonly ink: Paint;
  readonly ground: Rgb;
  readonly how: string;
}

/** A paint by name, with its share where it is see-through: `--primary/10%`. */
const paintName = ({ token, alpha }: Paint): string =>
  alpha < 1 ? `${token}/${Math.round(alpha * 1000) / 10}%` : token;

const ROOT_INK: Paint = { token: "--foreground", alpha: 1 };

/** Every ink a site can be set in on every ground it can land on over one surface: its elements' looks, joined. */
function setsOf(chain: readonly Layer[], surface: string, rgb: (t: string) => Rgb): Setting[] {
  let sets: Setting[] = [{ ink: ROOT_INK, ground: rgb(surface), how: surface }];
  for (const { looks } of chain) {
    const next = sets.flatMap((under) =>
      looks.map(({ ground, ink = under.ink }): Setting => {
        if (ground === undefined) return { ...under, ink };
        return {
          ink,
          ground: over(rgb(ground.token), ground.alpha, under.ground),
          how: `${under.how} + ${paintName(ground)}`,
        };
      }),
    );
    const seen = new Map(
      next.map((s) => [`${s.ink.token}/${s.ink.alpha} ${s.ground.map(Math.round).join(",")}`, s]),
    );
    sets = [...seen.values()];
  }
  return sets;
}

/** Every ink on every ground it can land on, below what its site keeps, as `site: ink on ground: ratio`. */
function tintFailures(sites: readonly Site[], value: (token: string) => string): string[] {
  const cache = new Map<string, Rgb>();
  const rgb = (token: string) => {
    let hit = cache.get(token);
    if (hit === undefined) cache.set(token, (hit = rgbOf(value(token))));
    return hit;
  };
  const failures = new Set<string>();
  for (const { at, least, chain } of sites) {
    if (chain.some((l) => l.byStyle)) continue;
    for (const surface of SURFACES) {
      for (const { ink, ground, how } of setsOf(chain, surface, rgb)) {
        const ratio = contrast(over(rgb(ink.token), ink.alpha, ground), ground);
        if (ratio < least) failures.add(`${at}: ${paintName(ink)} on ${how}: ${ratio.toFixed(2)}`);
      }
    }
  }
  return [...failures].toSorted();
}

/** The default's light values, which the red cases measure against. */
const DEFAULT_ID = PAGE_DESIGN_SYSTEMS[0]?.key.id ?? "";
const KB_LIGHT = (token: string) => SHEETS.resolve(DEFAULT_ID, "light", token);

describe("design systems: contrast on composited grounds (WCAG AA)", () => {
  const { sites, unresolved } = scanUi(uiModules());
  const cases = CONTRIBUTED_IDS.flatMap((id) =>
    (["light", "dark"] as const).map((variant) => ({ id, variant })),
  );

  it("every colour class the UI writes paints a design-system token", () => {
    expect(unresolved).toEqual([]);
  });

  it("the red case: a palette colour is reported, keywords and non-colours are not", () => {
    const fixture = new Map([
      [
        "chip.tsx",
        '<span className="bg-amber-500/10 text-label text-amber-600 bg-transparent text-current hover:text-foreground/40">!</span>;',
      ],
    ]);
    expect(scanUi(fixture, []).unresolved).toEqual([
      "chip.tsx:1: bg-amber-500/10 (color-mix(in oklab, var(--color-amber-500) 10%, transparent))",
      "chip.tsx:1: text-amber-600 (var(--color-amber-600))",
    ]);
  });

  it("finds the UI's tinted text sites", () => {
    const tinted = sites.filter((s) =>
      s.chain.some((l) => l.looks.some((k) => (k.ground?.alpha ?? 1) < 1)),
    );
    expect(tinted.length).toBeGreaterThan(20);
  });

  it.each(cases)("$id/$variant text meets AA on every tint it sits on", ({ id, variant }) => {
    expect(tintFailures(sites, (t) => SHEETS.resolve(id, variant, t))).toEqual([]);
  });

  it("the red case: text under a guarded heavy tint fails, its unguarded state passes", () => {
    const fixture = new Map([
      [
        "chip.tsx",
        [
          'const a = <span className={cn("rounded", on && "bg-warning/60")}>',
          '  <i className="text-warning">!</i>',
          "</span>;",
        ].join("\n"),
      ],
    ]);
    const found = tintFailures(scanUi(fixture, []).sites, KB_LIGHT);
    expect(found.length).toBeGreaterThan(0);
    expect(
      found.every((f) => f.startsWith("chip.tsx:2: --warning on --") && f.includes("/60%")),
    ).toBe(true);
  });

  it("the red case: an ink is measured on the grounds it meets, and only on those", () => {
    const failing = (className: string, held = "Label") =>
      tintFailures(
        scanUi(new Map([["tab.tsx", `<b className={${className}}>${held}</b>;`]]), []).sites,
        KB_LIGHT,
      ).map((f) => f.replace(/^tab\.tsx:1: | on --background| on --card|: [\d.]+$/g, ""));
    // The choice turns the ink with its ground, so the resting ink never meets it.
    const turned = 'on ? "bg-foreground/40 text-foreground" : "text-faint-foreground"';
    expect(failing(`cn(${turned})`)).toEqual([]);
    // One that turns the ground alone leaves the ink on it.
    const left = 'cn("text-faint-foreground", on && "bg-foreground/40")';
    expect(failing(left)).toContain("--faint-foreground + --foreground/40%");
    // Two conditions meet: the pointer's ground under the chosen ink.
    const met = 'cn("hover:bg-foreground/40", on && "text-faint-foreground")';
    expect(failing(met)).toContain("--faint-foreground + --foreground/40%");
  });

  it("the red case: words keep 4.5:1, and a mark, an icon or a bare symbol, 3:1", () => {
    const failing = (jsx: string) =>
      new Set(
        tintFailures(scanUi(new Map([["row.tsx", `${jsx};`]]), []).sites, KB_LIGHT).map((f) =>
          f.replace(/ on .*$/, ""),
        ),
      );
    const words = new Set(["row.tsx:1: --mark-foreground"]);
    expect(failing('<i className="text-mark-foreground">3 rows</i>')).toEqual(words);
    expect(failing('<i className="text-mark-foreground">{count}</i>')).toEqual(words);
    expect(failing('<input className="text-mark-foreground" />')).toEqual(words);
    expect(failing('<i className="text-mark-foreground">×</i>')).toEqual(new Set());
    expect(failing('<XIcon size={12} className="text-mark-foreground" />')).toEqual(new Set());
    expect(failing('<XIcon size={12} className="text-border" />')).toEqual(
      new Set(["row.tsx:1: --border"]),
    );
  });

  it("the red case: a see-through ink is measured as it is painted over its ground", () => {
    const fixture = new Map([["row.tsx", '<i className="text-foreground/40">Empty</i>;']]);
    expect(tintFailures(scanUi(fixture, []).sites, KB_LIGHT)).toContain(
      "row.tsx:1: --foreground/40% on --background: 2.71",
    );
  });

  it("no style sheet sets words in a see-through ink", () => {
    const setsSeeThrough =
      /(?<![\w-])color:\s*(?:color-mix\([^;]*\btransparent\b|[^;]*\/\s*[\d.]+%?\s*\))/;
    const sheets = browserSources().flatMap(({ name, src: root }) =>
      readdirSync(root, { recursive: true })
        .map(String)
        // An art sheet draws ornaments, which say nothing.
        .filter((file) => file.endsWith(".css") && !file.includes("art/"))
        .map((file) => ({
          name: `${name}/${file}`,
          css: readFileSync(path.join(root, file), "utf8"),
        })),
    );
    expect(sheets.length).toBeGreaterThan(5);
    expect(sheets.filter(({ css }) => setsSeeThrough.test(css)).map((s) => s.name)).toEqual([]);
    expect(setsSeeThrough.test("color: color-mix(in oklch, var(--x) 40%, transparent)")).toBe(true);
  });

  it("the red case: a selected row's two guarded tints combine under a mounted link", () => {
    // node-row.tsx's shape: each layer paints its tint only while selected.
    const fixture = new Map([
      [
        "row.tsx",
        [
          '<div className={cn("node-row", isSelected && !isActive && "bg-primary/5")}>',
          '  <div className={cn("node-content", isSelected && !isActive && "bg-primary/8")}>',
          "    {content}",
          "  </div>",
          "</div>;",
        ].join("\n"),
      ],
      ["md.tsx", '<a className="kb-md-ref">{label}</a>;'],
    ]);
    const mounts = [{ host: "row.tsx", at: "node-content", guest: "md.tsx" }];
    const onPage = (primary: string) =>
      tintFailures(scanUi(fixture, mounts).sites, (t) =>
        t === "--primary" ? primary : KB_LIGHT(t),
      ).filter((f) => f.startsWith("md.tsx:1 in row.tsx: --primary on --background"));
    const both = "md.tsx:1 in row.tsx: --primary on --background + --primary/5% + --primary/8%";
    // The primary this guard replaced: the combined ground is 3.97:1.
    expect(onPage("oklch(0.57 0.135 58)")).toContain(`${both}: 3.97`);
    // A primary that clears each tint alone: only the combination fails.
    expect(onPage("oklch(0.545 0.13 58)")).toEqual([`${both}: 4.37`]);
    // The shipped primary clears it.
    expect(onPage(KB_LIGHT("--primary"))).toEqual([]);
    expect(() => scanUi(fixture, [{ host: "row.tsx", at: "gone", guest: "md.tsx" }])).toThrow(
      /stale mount/,
    );
  });
});

/*
 * Tag chips. A tag colour is data, not a token, so no class names it and the
 * JSX walk above cannot see it: a chip paints inline styles. What it paints
 * is whatever `tagChipColors` returns, so the guard evaluates exactly those
 * CSS values — `color-mix()` in oklab, `var()` resolved in each system and
 * variant — for every palette entry, on every page surface.
 *
 * That is a chip at rest. Under the pointer the pill fades to 70%, and its
 * name may stand under 4.5:1: the one exception to the floor, which is the
 * owner's choice (DESIGN-UI.md → Design tokens → Inks). It has been read by
 * then, and it is whole again as soon as the pointer leaves.
 */

/** A colour in oklab with its alpha, the space `color-mix(in oklab, …)` interpolates in. */
interface Oklab {
  readonly l: number;
  readonly a: number;
  readonly b: number;
  readonly alpha: number;
}

function hexOklab(hex: string): Oklab {
  const match = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(hex);
  if (match === null) throw new Error(`not a 6-digit hex colour: ${hex}`);
  const [r, g, b] = match.slice(1).map((byte) => linear(Number.parseInt(byte, 16)));
  const lms = [
    0.4122214708 * (r ?? 0) + 0.5363325363 * (g ?? 0) + 0.0514459929 * (b ?? 0),
    0.2119034982 * (r ?? 0) + 0.6806995451 * (g ?? 0) + 0.1073969566 * (b ?? 0),
    0.0883024619 * (r ?? 0) + 0.2817188376 * (g ?? 0) + 0.6299787005 * (b ?? 0),
  ].map(Math.cbrt);
  const [l, m, s] = [lms[0] ?? 0, lms[1] ?? 0, lms[2] ?? 0];
  return {
    l: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    alpha: 1,
  };
}

function oklchOklab(value: string): Oklab {
  const match = /^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\)$/.exec(value);
  if (match === null) throw new Error(`not an opaque oklch colour: ${value}`);
  const [l, c, h] = match.slice(1).map(Number);
  const radians = ((h ?? 0) * Math.PI) / 180;
  return { l: l ?? 0, a: (c ?? 0) * Math.cos(radians), b: (c ?? 0) * Math.sin(radians), alpha: 1 };
}

/** The top-level comma-separated arguments of a CSS function's body. */
function argsOf(body: string): string[] {
  const args: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < body.length; i++) {
    if (body[i] === "(") depth++;
    else if (body[i] === ")") depth--;
    else if (body[i] === "," && depth === 0) {
      args.push(body.slice(start, i).trim());
      start = i + 1;
    }
  }
  args.push(body.slice(start).trim());
  return args;
}

/**
 * The colour a CSS value paints, for the forms a chip writes: hex, oklch,
 * `transparent`, `var(--token)` and `color-mix(in oklab, A [p], B [q])`,
 * premultiplied as CSS Color 5 specifies.
 */
function cssOklab(value: string, token: (name: string) => string): Oklab {
  const v = value.trim();
  const ref = /^var\((--[\w-]+)\)$/.exec(v)?.[1];
  if (ref !== undefined) return cssOklab(token(ref), token);
  if (v === "transparent") return { l: 0, a: 0, b: 0, alpha: 0 };
  if (v.startsWith("#")) return hexOklab(v);
  if (v.startsWith("oklch(")) return oklchOklab(v);
  const mix = /^color-mix\(\s*in oklab\s*,(.*)\)$/s.exec(v)?.[1];
  if (mix === undefined) throw new Error(`cannot evaluate colour: ${v}`);
  const stops = argsOf(mix).map((arg) => {
    const pct = /\s((?:var\(--[\w-]+\))|(?:[\d.]+%))$/.exec(arg);
    if (pct === null) return { color: cssOklab(arg, token), weight: null };
    const raw = pct[1] ?? "";
    const amount = raw.startsWith("var(") ? token(raw.slice(4, -1)) : raw;
    return {
      color: cssOklab(arg.slice(0, pct.index), token),
      weight: Number.parseFloat(amount) / 100,
    };
  });
  const [x, y] = stops;
  if (x === undefined || y === undefined || stops.length !== 2)
    throw new Error(`color-mix takes two colours: ${v}`);
  const px = x.weight ?? 1 - (y.weight ?? 0.5);
  const py = y.weight ?? 1 - px;
  const alpha = x.color.alpha * px + y.color.alpha * py;
  const channel = (k: "l" | "a" | "b") =>
    alpha === 0 ? 0 : (x.color[k] * x.color.alpha * px + y.color[k] * y.color.alpha * py) / alpha;
  return { l: channel("l"), a: channel("a"), b: channel("b"), alpha };
}

function oklabRgb(color: Oklab): Rgb {
  const chroma = Math.hypot(color.a, color.b);
  const hue = ((Math.atan2(color.b, color.a) * 180) / Math.PI + 360) % 360;
  return rgbOf(`oklch(${color.l} ${chroma} ${hue})`);
}

/** Each palette entry on each surface whose chip ink is below AA, as `colour on surface: ratio`. */
function chipFailures(
  paint: (color: string) => { backgroundColor: string; color: string },
  token: (name: string) => string,
): string[] {
  const failures: string[] = [];
  for (const color of TAG_PALETTE) {
    const { backgroundColor, color: ink } = paint(color);
    const tint = cssOklab(backgroundColor, token);
    const inkColor = cssOklab(ink, token);
    if (inkColor.alpha < 1) throw new Error(`translucent chip ink: ${ink}`);
    for (const surface of SURFACES) {
      const ground = over(oklabRgb({ ...tint, alpha: 1 }), tint.alpha, rgbOf(token(surface)));
      const ratio = contrast(oklabRgb(inkColor), ground);
      if (ratio < BODY) failures.push(`${color} on ${surface}: ${ratio.toFixed(2)}`);
    }
  }
  return failures;
}

/** The chip this guard replaced: `${color}18` as the ground, the raw colour as ink. */
function rawChip(color: string): { backgroundColor: string; color: string } {
  return { backgroundColor: tagColorAlpha(color, 9.4), color };
}

describe("design systems: tag chips (WCAG AA)", () => {
  const cases = CONTRIBUTED_IDS.flatMap((id) =>
    (["light", "dark"] as const).map((variant) => ({ id, variant })),
  );

  // What a tint is laid on (tokens.css): what is under it, and over a backdrop the page's ground.
  const GROUNDS = ["transparent", "var(--background)"];

  it.each(cases)("$id/$variant every palette colour's chip ink meets AA", ({ id, variant }) => {
    for (const ground of GROUNDS)
      expect(
        chipFailures(tagChipColors, (t) =>
          t === "--tint-ground" ? ground : SHEETS.resolve(id, variant, t),
        ),
        ground,
      ).toEqual([]);
  });

  it("the red case: the raw tag colour on its own tint fails in a light theme", () => {
    expect(chipFailures(rawChip, KB_LIGHT).length).toBeGreaterThan(TAG_PALETTE.length);
  });

  it("evaluates color-mix the way CSS does", () => {
    const gray = cssOklab("color-mix(in oklab, #ffffff, #000000 50%)", KB_LIGHT);
    expect(gray.alpha).toBe(1);
    expect(gray.l).toBeCloseTo(0.5, 5);
    const tint = cssOklab("color-mix(in oklab, #ff0000 10%, transparent)", KB_LIGHT);
    expect(tint.alpha).toBeCloseTo(0.1, 5);
    expect(tint.l).toBeCloseTo(hexOklab("#ff0000").l, 5);
    expect(oklabRgb(hexOklab("#3b82f6"))).toEqual([59, 130, 246]);
  });
});
