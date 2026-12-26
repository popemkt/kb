import { memo, useState, type CSSProperties, type ReactNode } from "react";
import type { CanvasClip, CanvasDoc, CanvasGroupNode, CanvasNode, CanvasSide } from "@kb/canvas";
import {
  canvasDepth,
  canvasTop,
  hasSurface,
  isFileNode,
  isGroupNode,
  isKbNode,
  isLinkNode,
  itemClips,
  isPathNode,
  isShapeNode,
  isTextNode,
  itemShape,
  paintOrder,
  styleOf,
  svgPathData,
  topView,
  paintCss,
  itemPaint,
  isPictureFile,
} from "@kb/canvas";
import { KbNodeCard, TextCard } from "./canvas-card";
import { BareCard, CardFrame, type CardHold } from "./canvas-card-frame";
import { ImageCard } from "./canvas-image-card";
import { LinkCard } from "./canvas-link-card";
import { ShapeCard } from "./shape-card";
import type { CanvasSelection } from "./canvas-selection";
import type { ResizeCorner } from "./canvas-pointer";
import { cardBoxStyle } from "./canvas-card-box";
import type { FaceLayout } from "./canvas-face";
import { hasText, useAppearance } from "@kb/ui-sdk";
import { inkStyle, outlineRadius, wordsStyle } from "./canvas-dom-paint";
import { itemInWindow, type FloorWindow } from "./canvas-visible";
import { liftShadow } from "./canvas-chrome";

/**
 * What an item's face does when it is pressed and changed, by the page: one
 * object for the life of the stage (`useStableActions`), so a face is drawn
 * again only when what it draws changes.
 */
interface CanvasItemActions {
  onCardSelect: (card: CanvasNode) => void;
  onCardChange: (card: CanvasNode) => void;
  onResizeStart: (cardId: string, corner: ResizeCorner, screen: { x: number; y: number }) => void;
  /** A press on a card's rotate handle, which turns the selection about its centre. */
  onRotateStart: (cardId: string, screen: { x: number; y: number }) => void;
  onPortDown: (cardId: string, side: CanvasSide, screen: { x: number; y: number }) => void;
  onCardPointerDown: (card: CanvasNode, event: React.PointerEvent) => void;
  /** An item's editor opened or closed. */
  onEdit: (id: string, editing: boolean) => void;
}

interface CanvasCardLayerProps {
  doc: CanvasDoc;
  selection: CanvasSelection;
  /** The item being edited, or null. */
  editing: string | null;
  /** The floor drawn (`floorWindow`): what lies outside it is not drawn, but for the selection and the item edited. Null draws everything. */
  window: FloorWindow | null;
  actions: CanvasItemActions;
}

/** What an item's face is drawn from: the card, whether it is selected, the page's actions, and where it is laid. */
type CanvasFaceProps = {
  card: CanvasNode;
  selected: boolean;
  actions: Omit<CanvasItemActions, "onEdit">;
} & FaceLayout;

/** Polygons as one SVG path's data in canvas units, a closed subpath each. */
function polygonsPath(polygons: readonly (readonly (readonly [number, number])[])[]): string {
  return polygons
    .flatMap(([first, ...rest]) =>
      first === undefined
        ? []
        : [svgPathData([["M", ...first], ...rest.map(([x, y]) => ["L", x, y] as const), ["Z"]])],
    )
    .join(" ");
}

/** An item's top view (`topView`) as path data: its pieces, filled nonzero to their union, and its rims. */
function topViewPaths(card: CanvasNode): { readonly pieces: string; readonly rims: string } {
  const view = topView({ ...card, shape: itemShape(card) }, outlineRadius(card));
  return { pieces: polygonsPath(view.pieces), rims: polygonsPath(view.rims) };
}

/**
 * What tells height from the top: an item whose top stands off the floor —
 * raised, or a solid — casts its top view as a soft shadow, further and
 * softer the higher its top, as the 3D projection casts it on the floor. A
 * line casts none (`hasSurface`).
 */
function CanvasLiftShadow({ card }: { card: CanvasNode }) {
  const top = canvasTop(card);
  if (top <= 0 || !hasSurface(card)) return null;
  const { drop, blur } = liftShadow(top);
  return (
    <svg
      aria-hidden
      className="pointer-events-none absolute top-0 left-0 overflow-visible opacity-15 dark:opacity-50"
      width={1}
      height={1}
      style={{ transform: `translateY(${drop}px)` }}
    >
      <path
        d={topViewPaths(card).pieces}
        fill="rgb(0 0 0)"
        fillRule="nonzero"
        style={{ filter: `blur(${blur}px)` }}
      />
    </svg>
  );
}

/**
 * A solid's body as the top view sees it: everything it fills, seen from
 * straight above (`topView`), in its body's tint, under its face. Unturned,
 * the face covers it exactly; tilted, its sides show round the face, and
 * the pointer takes hold of the item there as on the face.
 */
// GAP [[01M540YKDP4WQPSJR41GH0Q90V]] canvas solid body tones are still set per projection
function CanvasItemBody({
  card,
  onPointerDown,
}: {
  card: CanvasNode;
  onPointerDown: (event: React.PointerEvent) => void;
}) {
  if (canvasDepth(card) <= 0) return null;
  const color = paintCss(styleOf(card).color) ?? "var(--foreground)";
  const { pieces, rims } = topViewPaths(card);
  return (
    <svg
      aria-hidden
      data-body
      className="pointer-events-none absolute top-0 left-0 overflow-visible"
      width={1}
      height={1}
    >
      <path
        d={pieces}
        className="pointer-events-auto"
        fill={`color-mix(in oklab, ${color} 22%, var(--background))`}
        fillRule="nonzero"
        onPointerDown={onPointerDown}
      />
      <path
        d={rims}
        fill="none"
        stroke={`color-mix(in oklab, ${color} 45%, transparent)`}
        strokeWidth={1}
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** A frame's face: its name set in its corner, or where its style places it. */
function GroupCard({
  card,
  box,
  hold,
}: {
  card: CanvasGroupNode;
  box: CSSProperties;
  hold: CardHold;
}) {
  const paint = itemPaint(card);
  return (
    <CardFrame card={card} box={box} hold={hold}>
      {hasText(card.label) && (
        <div
          data-words
          className="relative h-full px-2 py-1"
          style={{ ...wordsStyle(paint.words, true), ...inkStyle(paint.ink.words) }}
        >
          {card.label}
        </div>
      )}
    </CardFrame>
  );
}

/** Where a pointer event is, in the window. */
const at = (event: React.PointerEvent) => ({ x: event.clientX, y: event.clientY });

/** Keeps the pointer on the handle pressed until it lifts. */
const keep = (event: React.PointerEvent) => event.currentTarget.setPointerCapture(event.pointerId);

/** What a press on `card` does (`CardHold`), said to the page's actions. */
function holdOf(
  card: CanvasNode,
  selected: boolean,
  actions: CanvasFaceProps["actions"],
): CardHold {
  return {
    selected,
    onSelect: () => {
      if (!selected) actions.onCardSelect(card);
    },
    onMoveStart: (event) => actions.onCardPointerDown(card, event),
    onResizeStart: (event, corner) => {
      actions.onResizeStart(card.id, corner, at(event));
      keep(event);
    },
    onRotateStart: (event) => {
      actions.onRotateStart(card.id, at(event));
      keep(event);
    },
    onPortDown: (side, event) => {
      actions.onPortDown(card.id, side, at(event));
      keep(event);
    },
  };
}

/** An item's face: the card of its kind, laid out where its projection says (`box`). */
export function CanvasCardFace({
  card,
  projection,
  box,
  editing,
  onEdit,
  selected,
  actions,
}: CanvasFaceProps) {
  const hold = holdOf(card, selected, actions);
  const layout = { projection, box, editing, onEdit, hold };

  if (isGroupNode(card)) return <GroupCard card={card} box={box} hold={hold} />;
  if (isTextNode(card)) {
    return <TextCard {...layout} card={card} onChange={actions.onCardChange} />;
  }
  if (isShapeNode(card)) {
    const label = (words: string) => actions.onCardChange({ ...card, label: words });
    return <ShapeCard {...layout} card={card} onLabelChange={label} />;
  }
  // A line is its frame: its outline is the line, and what its ends wear.
  if (isPathNode(card)) return <CardFrame card={card} box={box} hold={hold} />;
  if (isFileNode(card) && isPictureFile(card.file)) {
    return <ImageCard card={card} box={box} hold={hold} />;
  }
  if (isLinkNode(card)) return <LinkCard card={card} box={box} hold={hold} />;
  if (isKbNode(card)) return <KbNodeCard {...layout} card={card} />;
  return <BareCard card={card} box={box} hold={hold} />;
}

/** What one item is drawn from: it, its clip, whether it is selected or edited, and the page's actions. */
interface CanvasItemProps {
  card: CanvasNode;
  clip: CanvasClip | undefined;
  selected: boolean;
  editing: boolean;
  actions: CanvasItemActions;
}

/**
 * One item: its shadow, and its body (a solid's top view) under its face,
 * both taking the pointer for it, drawn at its style's opacity and cut to
 * its clip. Drawn again only when one of those changes, or the design system
 * its corners are measured in (`outlineRadius`): an item another gesture or
 * another node moved is left as it is. It is drawn again where it stands, so
 * an editor open in it stays open.
 */
const CanvasItem = memo(function CanvasItem({
  card,
  clip,
  selected,
  editing,
  actions,
}: CanvasItemProps) {
  const { opacity } = itemPaint(card);
  useAppearance();
  return (
    <CanvasClipped clip={clip}>
      <CanvasLiftShadow card={card} />
      <div
        data-card-id={card.id}
        data-selected={selected ? "" : undefined}
        style={opacity < 1 ? { opacity } : undefined}
      >
        <CanvasItemBody
          card={card}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.stopPropagation();
            actions.onCardPointerDown(card, e);
          }}
        />
        <CanvasCardFace
          card={card}
          selected={selected}
          actions={actions}
          box={cardBoxStyle(card)}
          projection="2d"
          editing={editing}
          onEdit={(on) => actions.onEdit(card.id, on)}
        />
      </div>
    </CanvasClipped>
  );
});

/** A clip (`itemClips`) as CSS: its polygon in canvas units, where the stage lays items out. */
function clipPathOf(clip: CanvasClip): string {
  const corners = clip.length < 3 ? [[0, 0] as const, [0, 0] as const, [0, 0] as const] : clip;
  return `polygon(${corners.map(([x, y]) => `${x}px ${y}px`).join(", ")})`;
}

/**
 * An item and its shadow, cut to where its frames reach (`itemClips`): a
 * frame clips what it holds. An item no frame holds is drawn whole.
 */
// GAP [[01M556WN27H5RAH0JSHERPAW82]] a clipped frame member's 2D selection handles are cut with it
function CanvasClipped({ clip, children }: { clip: CanvasClip | undefined; children: ReactNode }) {
  if (clip === undefined) return children;
  return (
    <div data-item-clip className="absolute top-0 left-0" style={{ clipPath: clipPathOf(clip) }}>
      {children}
    </div>
  );
}

/** The item `target` lies in, if any: the one holding the focus when it lands there. */
const itemOf = (target: EventTarget | null) =>
  target instanceof HTMLElement
    ? (target.closest<HTMLElement>("[data-card-id]")?.dataset.cardId ?? null)
    : null;

/**
 * The items, back to front (`paintOrder`): those the floor drawn meets, and
 * wherever they are the selection, the item edited and the item holding
 * the focus, so a pan never takes the focus or the edit away with an item.
 */
export const CanvasCardLayer = memo(function CanvasCardLayer({
  doc,
  selection,
  editing,
  window,
  actions,
}: CanvasCardLayerProps) {
  const [focused, setFocused] = useState<string | null>(null);
  const clips = itemClips(doc.nodes);
  return (
    <div
      data-canvas-stage
      className="contents"
      onFocus={(e) => setFocused(itemOf(e.target))}
      onBlur={(e) => {
        if (itemOf(e.relatedTarget) === null) setFocused(null);
      }}
    >
      {paintOrder(doc.nodes).map((card) => {
        const selected = selection.nodeIds.has(card.id);
        const edited = editing === card.id;
        const held = selected || edited || focused === card.id;
        if (window !== null && !held && !itemInWindow(window, card)) return null;
        return (
          <CanvasItem
            key={card.id}
            card={card}
            clip={clips.get(card.id)}
            selected={selected}
            editing={edited}
            actions={actions}
          />
        );
      })}
    </div>
  );
});
