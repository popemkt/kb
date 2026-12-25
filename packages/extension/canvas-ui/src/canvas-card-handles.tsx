import type { CanvasNode, CanvasSide } from "@kb/canvas";
import { CanvasPorts } from "./canvas-ports";
import { CanvasResizeHandles, type CanvasCorner } from "./canvas-resize-handles";

/**
 * What a card offers at its edges, whatever its face: the ports a connection
 * starts at, and while it is selected the handles that resize and turn it.
 */
export function CanvasCardHandles({
  card,
  selected,
  onPortDown,
  onResizeStart,
  onRotateStart,
}: {
  card: CanvasNode;
  selected: boolean;
  onPortDown: (side: CanvasSide, event: React.PointerEvent) => void;
  onResizeStart: (event: React.PointerEvent, corner: CanvasCorner) => void;
  onRotateStart: (event: React.PointerEvent) => void;
}) {
  return (
    <>
      <CanvasPorts onPortDown={onPortDown} />
      <CanvasResizeHandles
        card={card}
        selected={selected}
        onResizeStart={onResizeStart}
        onRotateStart={onRotateStart}
      />
    </>
  );
}
