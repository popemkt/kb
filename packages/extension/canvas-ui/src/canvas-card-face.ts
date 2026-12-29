/**
 * A canvas card painted onto a 2D canvas: what the 3D projection shows as
 * the card's face, so a card in depth reads as the card it is in 2D — its
 * text, its bullet and tags, its shape and colour — rather than as a box.
 *
 * The look is read from the design-system tokens at paint time (a canvas
 * cannot hold a `var()`), with the same roles the DOM cards use: the page
 * ground for the face, `--foreground` at the opacity ladder's steps for ink
 * and hairlines, `--primary` for the selection, the palette's tokens for an
 * item's colour, and the faces and type steps its style names. An item's
 * style reaches the painter as the 2D canvas reads it (`itemPaint`): its
 * fill, its outline's width and dash, and how its words are set.
 */
import {
  isFileNode,
  isGroupNode,
  isKbNode,
  isLinkNode,
  isPathNode,
  isShapeNode,
  isTextNode,
  itemOutline,
  itemMarks,
  linkCard,
  shapeOutline,
  tracePath,
  CANVAS_PALETTE,
  type CanvasAlign,
  type CanvasFont,
  type CanvasNode,
  type CanvasPaint,
  type CanvasPaletteId,
  type CanvasPathCommand,
  type CanvasPathNode,
  type CanvasShapeNode,
  type CanvasVAlign,
  paletteToken,
  FONT_FACES,
  SELECTED_OUTLINE,
  TEXT_ALIGNS,
  TONE_TOKENS,
  TYPE_STEPS,
  TYPE_STEP_FALLBACKS,
  CARD_BODY_FALLBACK,
  CARD_BODY_STEP,
  CORNER_RADII_FALLBACKS,
  type CornerRadii,
  barePaint,
  itemPaint,
  isPictureFile,
  pictureBox,
  type CanvasTypeStep,
  type ChromePaint,
  type ItemPaint,
  type Tone,
  type ToneSource,
  type WordsPaint,
} from "@kb/canvas";
import type { FacePicture } from "./canvas-face-pictures";
import { AXIS_TOKENS, type CanvasAxis } from "./canvas-gizmo";
import {
  assetSrcUrl,
  graphLabelFont,
  hasText,
  readTokenColor,
  toRenderableColor,
  trashedOf,
  wrapGraphLabel,
  nodeTagColors,
  type OutlineNode,
  type TagBadge,
} from "@kb/ui-sdk";
import type { ColorToken } from "@kb/contracts";
import { nodeName, refStateOf, type RefState } from "@kb/model";

/** What a card shows, independent of how it is drawn; `style` is how its look paints it. */
export type CardFace =
  | {
      readonly kind: "note";
      readonly text: string;
      /** Of the node: in Trash, its words are struck through. */
      readonly state: RefState;
      readonly tags: readonly TagBadge[];
      readonly style: ItemPaint;
    }
  | { readonly kind: "text"; readonly text: string; readonly style: ItemPaint }
  | {
      readonly kind: "shape";
      readonly item: CanvasShapeNode;
      readonly label: string;
      readonly style: ItemPaint;
    }
  | { readonly kind: "group"; readonly label: string; readonly style: ItemPaint }
  /** A link item's card: its page's title over its host (`linkCard`). */
  | {
      readonly kind: "link";
      readonly title: string;
      readonly host: string;
      readonly style: ItemPaint;
    }
  /** A line: its points and the heads its ends wear, drawn across its box. */
  | { readonly kind: "path"; readonly path: CanvasPathNode; readonly style: ItemPaint }
  /** An image item's picture, from the asset its file names. */
  | {
      readonly kind: "image";
      readonly src: string;
      readonly picture: FacePicture;
      readonly style: ItemPaint;
    }
  /** A card with nothing of its own to show, saying why (`barePaint`). */
  | {
      readonly kind: "bare";
      readonly says: ReturnType<typeof barePaint>;
      readonly style: ItemPaint;
    };

/**
 * What `item` shows: a card its node's text and tags (`nodes`), an image the
 * picture at its asset's source (`picture`), anything else its own fields.
 */
// GAP [[01M540YP8CRGKHPEM3PK19MH1C]] canvas 3D-only face tones are local literals in this file
export function cardFaceOf(
  item: CanvasNode,
  nodes: ReadonlyMap<string, OutlineNode>,
  picture: (src: string) => FacePicture,
): CardFace {
  const style = itemPaint(item);
  const bare = (): CardFace => ({ kind: "bare", says: barePaint(item), style });
  if (isKbNode(item)) {
    const node = nodes.get(item.nodeId);
    if (node === undefined) return bare();
    const text = nodeName(item.nodeId, (id) => nodes.get(id)) || "Untitled";
    const state = refStateOf(item.nodeId, (id) => nodes.get(id), trashedOf(nodes));
    return { kind: "note", text, state, tags: node.tags, style };
  }
  if (isTextNode(item)) return { kind: "text", text: item.text, style };
  if (isShapeNode(item)) return { kind: "shape", item, label: item.label ?? "", style };
  if (isGroupNode(item)) return { kind: "group", label: item.label ?? "", style };
  if (isPathNode(item)) return { kind: "path", path: item, style };
  if (isLinkNode(item)) return { kind: "link", ...linkCard(item.url), style };
  if (!isFileNode(item) || !isPictureFile(item.file)) return bare();
  const src = assetSrcUrl(item.file);
  const shown = picture(src);
  return shown.state === "missing" ? bare() : { kind: "image", src, picture: shown, style };
}

/** The tokens the 3D canvas is painted with, resolved to colours and pixels: its faces, and all else it draws. */
export interface CardLook {
  readonly face: string;
  /** The inks words are set in (`TONE_TOKENS`), loudest first. */
  readonly ink: string;
  readonly muted: string;
  readonly faint: string;
  readonly primary: string;
  /** The three axes' colours (`AXIS_TOKENS`): the gizmo's handles. */
  readonly axes: Readonly<Record<CanvasAxis, string>>;
  /** The palette's colours by id (`CANVAS_PALETTE`); an entry missing is painted as no colour. */
  readonly palette: Readonly<Partial<Record<CanvasPaletteId, string>>>;
  /** The design system's faces, by the font a style names (`FONT_FACES`). */
  readonly faces: Readonly<Record<CanvasFont, string>>;
  /** The body step, a card's text: its node's words, set as the outline sets them. */
  readonly body: number;
  /** The type steps a style's sizes set words at (`TYPE_STEPS`), pixels. */
  readonly steps: Readonly<Record<CanvasTypeStep, number>>;
  /** The corner radii, a card's and a shape's (`readCornerRadii`). */
  readonly radius: number;
  readonly shapeRadius: number;
}

/** A length token resolved by the browser (calc and var included), or the fallback. */
function probeLength(property: "fontSize" | "borderTopLeftRadius", css: string, fallback: number) {
  const view = typeof document === "undefined" ? null : document.defaultView;
  if (view === null) return fallback;
  const probe = document.createElement("span");
  probe.style.position = "absolute";
  probe.style.visibility = "hidden";
  if (property === "fontSize") probe.style.fontSize = css;
  else probe.style.borderRadius = css;
  document.documentElement.appendChild(probe);
  const value = Number.parseFloat(view.getComputedStyle(probe)[property]);
  probe.remove();
  return Number.isFinite(value) ? value : fallback;
}

/**
 * A radius step as an outline is rounded by it. An outline's corner is
 * drawn round, whatever `--corner-shape` cuts a box's to, so where that
 * shape is square the outline has no radius at all.
 */
function probeRadius(step: string, fallback: number): number {
  const view = typeof document === "undefined" ? null : document.defaultView;
  const root = view?.getComputedStyle(document.documentElement);
  if (root?.getPropertyValue("--corner-shape").trim() === "square") return 0;
  return probeLength("borderTopLeftRadius", `var(${step})`, fallback);
}

let radiiRead: { readonly skin: string | null; readonly radii: CornerRadii } | undefined;

/**
 * The corner radii, as the design system that is showing sets them: read
 * once per skin (`data-theme`), since only a skin changes a radius.
 */
export function readCornerRadii(): CornerRadii {
  const skin =
    typeof document === "undefined" ? null : document.documentElement.getAttribute("data-theme");
  if (radiiRead === undefined || radiiRead.skin !== skin) {
    radiiRead = {
      skin,
      radii: {
        radius: probeRadius("--radius-xl", CORNER_RADII_FALLBACKS.radius),
        shapeRadius: probeRadius("--radius-md", CORNER_RADII_FALLBACKS.shapeRadius),
      },
    };
  }
  return radiiRead.radii;
}

/** A paint as `look` colours it (the palette through its tokens), or undefined for none. */
export function paintColor(look: CardLook, paint: CanvasPaint | undefined): string | undefined {
  if (paint === undefined) return undefined;
  return paint.kind === "palette" ? look.palette[paint.id] : paint.css;
}

/** Which of `graphLabelFont`'s faces each font's token is. */
const FONT_LABEL_FACE = { sans: "ui", serif: "serif", mono: "mono" } as const satisfies {
  readonly [F in keyof typeof FONT_FACES]: Parameters<typeof graphLabelFont>[0];
};

export function readCardLook(): CardLook {
  const palette: Partial<Record<CanvasPaletteId, string>> = {};
  for (const { id } of CANVAS_PALETTE) {
    const token: ColorToken = paletteToken(id);
    palette[id] = readTokenColor(token);
  }
  const steps = { ...TYPE_STEP_FALLBACKS };
  for (const step of Object.values(TYPE_STEPS)) {
    steps[step] = probeLength("fontSize", `var(${step})`, TYPE_STEP_FALLBACKS[step]);
  }
  return {
    face: readTokenColor(TONE_TOKENS.ground),
    ink: readTokenColor(TONE_TOKENS.ink),
    muted: readTokenColor(TONE_TOKENS.muted),
    faint: readTokenColor(TONE_TOKENS.faint),
    primary: readTokenColor(TONE_TOKENS.primary),
    axes: {
      x: readTokenColor(AXIS_TOKENS.x),
      y: readTokenColor(AXIS_TOKENS.y),
      z: readTokenColor(AXIS_TOKENS.z),
    },
    palette,
    faces: {
      sans: graphLabelFont(FONT_LABEL_FACE.sans),
      serif: graphLabelFont(FONT_LABEL_FACE.serif),
      mono: graphLabelFont(FONT_LABEL_FACE.mono),
    },
    body: probeLength("fontSize", `var(${CARD_BODY_STEP})`, CARD_BODY_FALLBACK),
    steps,
    ...readCornerRadii(),
  };
}

/** A colour at `alpha`; a colour the parser does not know is painted as it is. */
function alpha(color: string, amount: number): string {
  return toRenderableColor(color, amount) ?? color;
}

function channels(color: string): [number, number, number] | null {
  const match = /(\d+(?:\.\d+)?),\s*(\d+(?:\.\d+)?),\s*(\d+(?:\.\d+)?)/.exec(
    toRenderableColor(color) ?? "",
  );
  if (match === null) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/**
 * `color` at `amount` laid over `base`, composited in sRGB the way the DOM
 * does, and opaque. The GPU blends a translucent texel in linear light,
 * which turns a faint dark hairline fainter and a faint light wash brighter;
 * a colour that is already composited reads the same in both projections.
 */
function mixOver(base: string, color: string, amount: number): string {
  const under = channels(base);
  const top = channels(color);
  if (under === null || top === null) return alpha(color, amount);
  const mix = (i: 0 | 1 | 2) => Math.round(under[i] + (top[i] - under[i]) * amount);
  return `rgb(${mix(0)}, ${mix(1)}, ${mix(2)})`;
}

/** `color` at `amount` laid over the card face (`mixOver`). */
export function over(look: CardLook, color: string, amount: number): string {
  return mixOver(look.face, color, amount);
}

/** A tone's source as `look` colours it; a palette entry it lacks is painted in the ink. */
function sourceColor(look: CardLook, of: ToneSource): string {
  switch (of) {
    case "ink":
    case "muted":
    case "faint":
      return look[of];
    case "ground":
      return look.face;
    case "primary":
      return look.primary;
    default:
      return paintColor(look, of) ?? look.ink;
  }
}

/** A tone as `look` colours it: its share of its source laid over what it lies on (`mixOver`). */
export function toneColor(look: CardLook, tone: Tone): string {
  const of = sourceColor(look, tone.of);
  if (tone.amount >= 1) return of;
  const under = tone.over === undefined ? look.face : toneColor(look, tone.over);
  return mixOver(under, of, tone.amount);
}

/** How much room around a card its face texture keeps for the ring and the shadow, px. */
export const FACE_MARGIN = 14;

interface FaceBox {
  readonly width: number;
  readonly height: number;
  readonly selected: boolean;
}

type Ctx = CanvasRenderingContext2D;

function roundedRect(ctx: Ctx, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.roundRect(0, 0, w, h, Math.min(r, w / 2, h / 2));
}

function paintOutline(ctx: Ctx, box: FaceBox, look: CardLook, radius: number, stroke: string) {
  if (box.selected) {
    ctx.save();
    ctx.translate(-3, -3);
    roundedRect(ctx, box.width + 6, box.height + 6, radius + 3);
    ctx.lineWidth = 4;
    ctx.strokeStyle = over(look, look.primary, 0.16);
    ctx.stroke();
    ctx.restore();
  }
  roundedRect(ctx, box.width, box.height, radius);
  ctx.lineWidth = box.selected ? 1.5 : 1;
  ctx.strokeStyle = box.selected ? over(look, look.primary, 0.75) : stroke;
  ctx.stroke();
}

/** The outline a card fills its face's box with: a rectangle rounded by the card radius. */
const cardOutline = (box: FaceBox, look: CardLook) =>
  shapeOutline("rect", box.width, box.height, look.radius);

/**
 * An item's chrome as its style says (`itemPaint`, as the 2D outline draws
 * it) along `along`, the outline filling its box (`itemOutline`): its
 * ground, filled and casting when raised, and its outline at its width and
 * dash, in its tones; selected, in the primary over a soft halo.
 */
function paintChrome(
  ctx: Ctx,
  { chrome }: ItemPaint,
  box: FaceBox,
  look: CardLook,
  along: readonly CanvasPathCommand[],
) {
  const path = () => {
    ctx.beginPath();
    tracePath(ctx, along);
  };
  if (chrome.ground !== null) {
    ctx.save();
    if (chrome.raised) {
      ctx.shadowColor = alpha(look.ink, 0.1);
      ctx.shadowBlur = 10;
      ctx.shadowOffsetY = 2;
    }
    path();
    ctx.fillStyle = toneColor(look, chrome.ground);
    ctx.fill();
    ctx.restore();
  }
  const { outline } = chrome;
  if (box.selected) {
    path();
    ctx.lineWidth = SELECTED_OUTLINE.haloWidth;
    ctx.strokeStyle = toneColor(look, SELECTED_OUTLINE.halo);
    ctx.stroke();
  }
  if (outline === null && !box.selected) return;
  path();
  ctx.lineCap = chrome.round ? "round" : "butt";
  ctx.lineJoin = chrome.round ? "round" : "miter";
  ctx.setLineDash(outline?.pattern ?? []);
  const width = outline?.width ?? 0;
  ctx.lineWidth = box.selected ? Math.max(SELECTED_OUTLINE.minWidth, width) : width;
  ctx.strokeStyle = toneColor(look, lineTone(chrome, box));
  ctx.stroke();
  ctx.setLineDash([]);
}

/**
 * Lines of `text` wrapped to `width`, paragraphs kept, at most `max` lines
 * (the last one ellipsised when text is left over).
 */
function wrapText(ctx: Ctx, text: string, width: number, max: number): string[] {
  const measure = (s: string) => ctx.measureText(s).width;
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    if (paragraph.trim() === "") lines.push("");
    else lines.push(...wrapGraphLabel(paragraph, measure, width));
  }
  if (lines.length <= max) return lines;
  const kept = lines.slice(0, Math.max(1, max));
  const last = kept.length - 1;
  let tail = `${kept[last] ?? ""}…`;
  while (tail.length > 1 && measure(tail) > width) tail = `${tail.slice(0, -2)}…`;
  kept[last] = tail;
  return kept;
}

function setFont(ctx: Ctx, face: string, size: number, weight = 400): void {
  ctx.font = `${weight} ${size}px ${face}`;
}

/** A line `width` wide through `text`, set from `x` about its middle `y`, in the ink it was painted in. */
function strike(ctx: Ctx, text: string, x: number, y: number, width: number): void {
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + ctx.measureText(text).width, y);
  ctx.strokeStyle = ctx.fillStyle;
  ctx.lineWidth = Math.max(1, width);
  ctx.stroke();
}

/** Tag chips right-aligned on the first line; returns how much of the line they took. */
function paintTags(
  ctx: Ctx,
  tags: readonly TagBadge[],
  { right, top, line }: { readonly right: number; readonly top: number; readonly line: number },
  look: CardLook,
): number {
  const size = look.steps["--type-label"];
  setFont(ctx, look.faces.sans, size, 500);
  let x = right;
  const h = Math.min(line - 4, size + 7);
  for (const tag of tags.toReversed()) {
    const w = ctx.measureText(tag.name).width + 12;
    x -= w;
    ctx.beginPath();
    ctx.roundRect(x, top + (line - h) / 2, w, h, 6);
    // A tag that is gone has no colour left to wear (`TagBadge.color`): its chip is in the page's muted ink.
    const gone = tag.state === "gone";
    const ink = gone ? look.muted : tag.color;
    ctx.fillStyle = over(look, ink, 0.13);
    ctx.fill();
    ctx.fillStyle = ink;
    ctx.textBaseline = "middle";
    ctx.fillText(tag.name, x + 6, top + line / 2 + 0.5);
    if (tag.state !== "live") strike(ctx, tag.name, x + 6, top + line / 2 + 0.5, size / 14);
    x -= 4;
  }
  return right - x;
}

function paintLines(ctx: Ctx, lines: readonly string[], x: number, top: number, line: number) {
  ctx.textBaseline = "middle";
  lines.forEach((text, i) => ctx.fillText(text, x, top + line * i + line / 2));
}

/** A line through each of `lines`, painted by {@link paintLines} so. */
function strikeLines(ctx: Ctx, lines: readonly string[], x: number, top: number, line: number) {
  lines.forEach((text, i) => strike(ctx, text, x, top + line * i + line / 2, line / 21));
}

/** The tone an outline, and the heads a line wears, are drawn in: the selection's while selected. */
function lineTone(chrome: ChromePaint, box: FaceBox): Tone {
  return box.selected ? SELECTED_OUTLINE.stroke : chrome.stroke;
}

/** Where words are set inside a box: its padding across and up and down, and the most lines. */
interface WordsBox {
  readonly padX: number;
  readonly padY: number;
  readonly leading: number;
  readonly max: number;
  readonly weight?: number;
}

/**
 * `text` set in `box` as `words` says: its face at its step, aligned across
 * the line (`TEXT_ALIGNS`, as the DOM aligns it) and placed up and down it,
 * wrapped to the box.
 */
function paintWords(
  ctx: Ctx,
  text: string,
  words: WordsPaint,
  ink: string,
  { box, look, at }: { box: FaceBox; look: CardLook; at: WordsBox },
): void {
  const size = look.steps[words.step];
  setFont(ctx, look.faces[words.font], size, at.weight);
  const line = size * at.leading;
  const room = box.height - at.padY * 2;
  const max = Math.max(1, Math.min(at.max, Math.floor(room / line)));
  const lines = wrapText(ctx, text, Math.max(20, box.width - at.padX * 2), max);
  const tall = line * lines.length;
  const top =
    words.valign === "top"
      ? at.padY
      : words.valign === "bottom"
        ? box.height - at.padY - tall
        : (box.height - tall) / 2;
  const align = TEXT_ALIGNS[words.align];
  const x = align === "left" ? at.padX : align === "right" ? box.width - at.padX : box.width / 2;
  ctx.fillStyle = ink;
  ctx.textAlign = align;
  paintLines(ctx, lines, x, top, line);
  ctx.textAlign = "left";
}

const PAD = 12;

/** How tall a bare card's line is set, in steps: the page's own leading. */
const BARE_LEADING = 1.5;

function paintNote(
  ctx: Ctx,
  face: Extract<CardFace, { kind: "note" }>,
  box: FaceBox,
  look: CardLook,
) {
  paintChrome(ctx, face.style, box, look, cardOutline(box, look));
  const line = look.body * 1.6;
  const bulletX = PAD + 8;
  const textX = PAD + 20;
  const taken =
    face.tags.length > 0
      ? paintTags(ctx, face.tags, { right: box.width - PAD, top: PAD, line }, look)
      : 0;
  const tint = nodeTagColors(face)[0];
  ctx.beginPath();
  ctx.arc(bulletX, PAD + line / 2, 3, 0, Math.PI * 2);
  ctx.fillStyle = tint ?? over(look, look.ink, 0.45);
  ctx.fill();
  setFont(ctx, look.faces.sans, look.body);
  const width = box.width - textX - PAD - (taken > 0 ? taken + 6 : 0);
  const max = Math.max(1, Math.floor((box.height - PAD * 2) / line));
  const text = hasText(face.text) ? face.text : "untitled";
  const { ink } = face.style;
  ctx.fillStyle = toneColor(look, hasText(face.text) ? ink.words : ink.hint);
  const lines = wrapText(ctx, text, Math.max(20, width), max);
  paintLines(ctx, lines, textX, PAD, line);
  if (face.state !== "live") strikeLines(ctx, lines, textX, PAD, line);
}

/** A link's card: its title over its host, with a card's chrome, in its words' and its hint's ink. */
function paintLink(
  ctx: Ctx,
  face: Extract<CardFace, { kind: "link" }>,
  box: FaceBox,
  look: CardLook,
) {
  paintChrome(ctx, face.style, box, look, cardOutline(box, look));
  const line = look.body * 1.6;
  const width = Math.max(20, box.width - PAD * 2);
  const { ink } = face.style;
  setFont(ctx, look.faces.sans, look.body, 500);
  ctx.fillStyle = toneColor(look, ink.words);
  paintLines(ctx, wrapText(ctx, face.title, width, 1), PAD, PAD, line);
  if (face.host === "") return;
  setFont(ctx, look.faces.sans, look.steps["--type-label"]);
  ctx.fillStyle = toneColor(look, ink.hint);
  paintLines(ctx, wrapText(ctx, face.host, width, 1), PAD, PAD + line, line);
}

/**
 * The words of an item that owns them, set by its style in its words' ink,
 * or `hint` standing in for none in its placeholder's; nothing for an item
 * whose words are not its own.
 */
function paintOwnWords(
  ctx: Ctx,
  text: string,
  style: ItemPaint,
  hint: string | null,
  { box, look, at }: { box: FaceBox; look: CardLook; at: WordsBox },
): void {
  if (style.words === null) return;
  const shown = hasText(text) || hint === null ? text : hint;
  const ink = toneColor(look, shown === text ? style.ink.words : style.ink.hint);
  paintWords(ctx, shown, style.words, ink, { box, look, at });
}

function paintText(
  ctx: Ctx,
  face: Extract<CardFace, { kind: "text" }>,
  box: FaceBox,
  look: CardLook,
) {
  paintChrome(ctx, face.style, box, look, cardOutline(box, look));
  paintOwnWords(ctx, face.text, face.style, null, {
    box,
    look,
    at: { padX: PAD, padY: PAD, leading: 1.5, max: Infinity },
  });
}

function paintShape(
  ctx: Ctx,
  face: Extract<CardFace, { kind: "shape" }>,
  box: FaceBox,
  look: CardLook,
) {
  const outline = shapeOutline(face.item.shape, box.width, box.height, look.shapeRadius);
  paintChrome(ctx, face.style, box, look, outline);
  paintMarks(ctx, face.item, face.style, box, look);
  paintOwnWords(ctx, face.label, face.style, "Label", {
    box,
    look,
    at: { padX: PAD * 1.25, padY: 8, leading: 1.4, max: 3 },
  });
}

function paintGroup(
  ctx: Ctx,
  face: Extract<CardFace, { kind: "group" }>,
  box: FaceBox,
  look: CardLook,
) {
  const outline = shapeOutline("rect", box.width, box.height, look.shapeRadius);
  paintChrome(ctx, face.style, box, look, outline);
  if (!hasText(face.label)) return;
  paintOwnWords(ctx, face.label, face.style, null, {
    box,
    look,
    at: { padX: 8, padY: 4, leading: 1.8, max: 1, weight: 500 },
  });
}

/**
 * The marks `item` wears (`itemMarks`), in the ink its outline is drawn in,
 * as the DOM inks them.
 */
function paintMarks(ctx: Ctx, item: CanvasNode, style: ItemPaint, box: FaceBox, look: CardLook) {
  const { chrome } = style;
  const color = toneColor(look, lineTone(chrome, box));
  const width = Math.max(chrome.outline?.width ?? 0, 1);
  for (const mark of itemMarks(item, box.width, box.height, style)) {
    ctx.beginPath();
    tracePath(ctx, mark.path);
    if (mark.filled) {
      ctx.fillStyle = color;
      ctx.fill();
    } else {
      ctx.setLineDash([]);
      ctx.lineWidth = width;
      ctx.strokeStyle = color;
      ctx.stroke();
    }
  }
}

/**
 * A line: its outline the line through its points (`itemOutline`), stroked
 * as its look says, and the marks it wears: its ends' heads.
 */
function paintPath(
  ctx: Ctx,
  face: Extract<CardFace, { kind: "path" }>,
  box: FaceBox,
  look: CardLook,
) {
  paintChrome(ctx, face.style, box, look, itemOutline(face.path, box.width, box.height, 0));
  paintMarks(ctx, face.path, face.style, box, look);
}

/**
 * An image: its picture covering its card inside the outline
 * (`pictureBox`) and rounded with it, cropped as the 2D `<img>` is
 * (`object-cover`); a card with nothing on it while it loads.
 */
function paintImage(
  ctx: Ctx,
  { picture, style }: Extract<CardFace, { kind: "image" }>,
  box: FaceBox,
  look: CardLook,
) {
  paintChrome(ctx, style, box, look, cardOutline(box, look));
  if (picture.state !== "ready") return;
  const room = pictureBox(box, look.radius);
  const { naturalWidth: width, naturalHeight: height } = picture.image;
  const scale = Math.max(room.width / Math.max(1, width), room.height / Math.max(1, height));
  const [w, h] = [width * scale, height * scale];
  ctx.save();
  ctx.translate(room.x, room.y);
  roundedRect(ctx, room.width, room.height, room.radius);
  ctx.clip();
  ctx.drawImage(picture.image, (room.width - w) / 2, (room.height - h) / 2, w, h);
  ctx.restore();
}

/** A card with nothing of its own to show: why, on one line where a card's words start. */
function paintBare(
  ctx: Ctx,
  face: Extract<CardFace, { kind: "bare" }>,
  box: FaceBox,
  look: CardLook,
) {
  paintChrome(ctx, face.style, box, look, cardOutline(box, look));
  const size = look.steps["--type-label"];
  setFont(ctx, look.faces.sans, size);
  const { words, ink, state } = face.says;
  ctx.fillStyle = toneColor(look, ink);
  const [line = ""] = wrapText(ctx, words, Math.max(20, box.width - PAD * 2), 1);
  const leading = size * BARE_LEADING;
  paintLines(ctx, [line], PAD, PAD, leading);
  if (state !== "live") strikeLines(ctx, [line], PAD, PAD, leading);
}

/** The words a face shows, as a standing label says them; an image says none. */
export function faceWords(face: CardFace): string {
  switch (face.kind) {
    case "note":
    case "text":
      return face.text;
    case "image":
    case "path":
      return "";
    case "link":
      return face.title;
    case "shape":
    case "group":
      return face.label;
    case "bare":
      return face.says.words;
    default:
      return "";
  }
}

/** How a label sets words its look says nothing of: the UI step and face, centred. */
const LABEL_WORDS: WordsPaint = {
  step: "--type-ui",
  face: FONT_FACES.sans,
  font: "sans",
  align: "middle",
  valign: "middle",
};

/** Where a span of `length` sits along a run of `room` when placed `at` its start, middle or end. */
function placed(at: CanvasAlign | CanvasVAlign, room: number, length: number): number {
  if (at === "start" || at === "top") return 0;
  if (at === "end" || at === "bottom") return room - length;
  return (room - length) / 2;
}

/**
 * A standing face's label (`faceStands`): `words` set as its look's words
 * are (`itemPaint`: their face and step, aligned across and placed up and
 * down a box of the face's size) in its words' ink, on a pill of card stock
 * so it reads over whatever is behind it — a solid's body is its surface,
 * so the label paints no card. Words that are not the item's own are set
 * at the UI step, centred. Selected, the pill wears the selection ring.
 * Nothing at all for no words.
 */
export function paintLabel(
  ctx: Ctx,
  words: string,
  box: FaceBox,
  look: CardLook,
  style: ItemPaint,
): void {
  if (!hasText(words)) return;
  const set = style.words ?? LABEL_WORDS;
  const size = look.steps[set.step];
  setFont(ctx, look.faces[set.font], size, 500);
  const line = size * 1.4;
  const lines = wrapText(ctx, words, box.width - PAD * 2, 3);
  const wide = Math.max(...lines.map((l) => ctx.measureText(l).width));
  const pill = { width: Math.min(box.width, wide + PAD * 2), height: line * lines.length + PAD };
  const left = placed(set.align, box.width, pill.width);
  const top = placed(set.valign, box.height, pill.height);
  ctx.save();
  ctx.translate(left, top);
  roundedRect(ctx, pill.width, pill.height, pill.height / 2);
  ctx.fillStyle = alpha(look.face, 0.92);
  ctx.fill();
  paintOutline(
    ctx,
    { ...pill, selected: box.selected },
    look,
    pill.height / 2,
    over(look, look.ink, 0.14),
  );
  ctx.restore();
  ctx.fillStyle = toneColor(look, style.ink.words);
  const align = TEXT_ALIGNS[set.align];
  ctx.textAlign = align;
  const x =
    align === "left"
      ? left + PAD
      : align === "right"
        ? left + pill.width - PAD
        : left + pill.width / 2;
  paintLines(ctx, lines, x, top + PAD / 2, line);
  ctx.textAlign = "left";
}

/** Paint `face` for a card of `box`'s size into `ctx`, whose origin is the card's corner. */
export function paintCardFace(ctx: Ctx, face: CardFace, box: FaceBox, look: CardLook): void {
  switch (face.kind) {
    case "note":
      paintNote(ctx, face, box, look);
      break;
    case "text":
      paintText(ctx, face, box, look);
      break;
    case "shape":
      paintShape(ctx, face, box, look);
      break;
    case "group":
      paintGroup(ctx, face, box, look);
      break;
    case "path":
      paintPath(ctx, face, box, look);
      break;
    case "link":
      paintLink(ctx, face, box, look);
      break;
    case "image":
      paintImage(ctx, face, box, look);
      break;
    case "bare":
      paintBare(ctx, face, box, look);
      break;
    default:
      break;
  }
}
