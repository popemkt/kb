import type { CSSProperties, ReactNode } from "react";
import { bareWords, isKbNode, itemPaint, type CanvasNode, type CanvasSide } from "@kb/canvas";
import { cn } from "@kb/ui-sdk";
import { CanvasCardHandles } from "./canvas-card-handles";
import { inkStyle, outlineRadius } from "./canvas-dom-paint";
import { ItemOutline } from "./canvas-item-outline";
import type { CanvasCorner } from "./canvas-resize-handles";
import { pressCardBody } from "./card-pointer";

/** What a card is taken hold of by, whatever it shows: how it stands, and what a press on it does. */
export interface CardHold {
  readonly selected: boolean;
  /** A press in its open editor, which selects the card and leaves the press to the editor. */
  readonly onSelect: () => void;
  /** Any other press on it, which selects it as the scope and the modifiers say and may carry it. */
  readonly onMoveStart: (e: React.PointerEvent) => void;
  readonly onResizeStart: (e: React.PointerEvent, corner: CanvasCorner) => void;
  readonly onRotateStart: (e: React.PointerEvent) => void;
  readonly onPortDown: (side: CanvasSide, e: React.PointerEvent) => void;
}

interface CardFrameProps extends Pick<
  React.HTMLAttributes<HTMLDivElement>,
  "onClickCapture" | "onDoubleClick"
> {
  readonly card: CanvasNode;
  /** Where it is laid (`FaceLayout`). */
  readonly box: CSSProperties;
  readonly hold: CardHold;
  /** Its open editor, as a selector (`classifyCardPointer`); none while it is closed. */
  readonly openEditor?: string | undefined;
  readonly className?: string | undefined;
  readonly style?: CSSProperties | undefined;
  /** What it draws in its outline: a solid's top-view mark. */
  readonly marks?: ReactNode;
  readonly children?: ReactNode;
}

/**
 * The frame every item's face is drawn in: its box, its outline as its look
 * draws it (`ItemOutline`), the card's soft shadow where it stands off the
 * page, the press that selects and carries it, and the handles at its edges.
 * What a kind shows is the frame's content, so a card that shows nothing —
 * its node gone, its picture missing — is still selected, moved and resized
 * as any other.
 */
export function CardFrame({
  card,
  box,
  hold,
  openEditor,
  className,
  style,
  marks,
  children,
  ...events
}: CardFrameProps) {
  const { selected, onSelect, onMoveStart, onResizeStart, onRotateStart, onPortDown } = hold;
  const paint = itemPaint(card);
  return (
    <div
      className={cn("group/card absolute", paint.chrome.raised && "shadow-raised", className)}
      // Rounded as its outline is, by the same length: a `rounded-*` step's corner is cut to the look's shape.
      style={{ borderRadius: paint.chrome.raised ? outlineRadius(card) : 0, ...box, ...style }}
      onPointerDown={(e) => pressCardBody(e, openEditor, onSelect, onMoveStart)}
      {...events}
    >
      <ItemOutline item={card} paint={paint} selected={selected}>
        {marks}
      </ItemOutline>
      {children}
      <CanvasCardHandles
        card={card}
        selected={selected}
        onPortDown={onPortDown}
        onResizeStart={onResizeStart}
        onRotateStart={onRotateStart}
      />
    </div>
  );
}

/** A card with nothing of its own to show, saying why (`bareWords`): a node card's node is gone, which is an error. */
export function BareCard({ card, box, hold }: Pick<CardFrameProps, "card" | "box" | "hold">) {
  const gone = isKbNode(card);
  return (
    <CardFrame card={card} box={box} hold={hold}>
      <div
        className={cn("relative truncate p-3 text-label", gone && "text-destructive")}
        style={gone ? undefined : inkStyle(itemPaint(card).ink.words)}
      >
        {bareWords(card)}
      </div>
    </CardFrame>
  );
}
