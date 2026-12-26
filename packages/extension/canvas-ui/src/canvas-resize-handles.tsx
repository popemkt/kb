import { isFreeItem, type CanvasNode } from "@kb/canvas";
import { keyHint } from "@kb/ui-sdk";
import { CORNER_HANDLE_SIZE, ROTATE_HANDLE } from "./canvas-chrome";
import type { ResizeCorner } from "./canvas-pointer";
export type CanvasCorner = ResizeCorner;

// GAP [[01M53H6Z5WQACGQ8ZR14HX5EDT]] a canvas path's points have no drag handles
/**
 * A selected card's handles, inside its face so they turn with it: a resize
 * handle at each corner, and tldraw's rotate handle on a stem above the
 * middle of its top edge, which turns the selection about its centre. A
 * locked card has none, since neither would move it (`isFreeItem`).
 */
export function CanvasResizeHandles({
  card,
  selected,
  onResizeStart,
  onRotateStart,
}: {
  card: CanvasNode;
  selected: boolean;
  onResizeStart: (event: React.PointerEvent, corner: CanvasCorner) => void;
  onRotateStart: (event: React.PointerEvent) => void;
}) {
  if (!selected || !isFreeItem(card)) return null;
  return (
    <>
      {(["nw", "ne", "se", "sw"] as const).map((corner) => (
        <div
          key={corner}
          data-resize={corner}
          className="pointer-events-auto absolute z-30 flex items-center justify-center"
          style={{
            width: CORNER_HANDLE_SIZE,
            height: CORNER_HANDLE_SIZE,
            top: corner.startsWith("n") ? -CORNER_HANDLE_SIZE / 2 : undefined,
            bottom: corner.startsWith("s") ? -CORNER_HANDLE_SIZE / 2 : undefined,
            left: corner.endsWith("w") ? -CORNER_HANDLE_SIZE / 2 : undefined,
            right: corner.endsWith("e") ? -CORNER_HANDLE_SIZE / 2 : undefined,
            cursor: corner === "nw" || corner === "se" ? "nwse-resize" : "nesw-resize",
          }}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            event.stopPropagation();
            onResizeStart(event, corner);
          }}
        >
          <span className="h-2 w-2 rounded-xs border border-primary/70 bg-background shadow-raised" />
        </div>
      ))}
      <div
        data-rotate
        title={`Rotate (${keyHint({ mod: true })} for free angles)`}
        className="pointer-events-auto absolute left-1/2 z-30 flex -translate-x-1/2 cursor-grab flex-col items-center"
        style={{
          top: -ROTATE_HANDLE.height,
          width: ROTATE_HANDLE.width,
          height: ROTATE_HANDLE.height,
        }}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          event.stopPropagation();
          onRotateStart(event);
        }}
      >
        <span className="h-3 w-3 rounded-full border border-primary/70 bg-background shadow-raised" />
        <span className="h-6 w-px bg-primary/50" />
      </div>
    </>
  );
}
