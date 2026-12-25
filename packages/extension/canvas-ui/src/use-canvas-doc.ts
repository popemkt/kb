import { useEffect, useState } from "react";
import type { OutlineNode } from "@kb/ui-sdk";
import { readCanvasDoc, storedCanvas } from "./canvas-api";
import { CanvasEditing } from "./canvas-editing";
import { initHistory } from "./canvas-history.ts";

interface UseCanvasDocOptions {
  canvasId: string;
  canvasNode: OutlineNode | undefined;
  isInteracting: () => boolean;
}

/** The canvas's document as this page edits it (`CanvasEditing`), for as long as the canvas is open. */
export function useCanvasDoc({ canvasId, canvasNode, isInteracting }: UseCanvasDocOptions) {
  const [history, show] = useState(() => initHistory(readCanvasDoc(canvasNode)));
  const [editing] = useState(
    () => new CanvasEditing(canvasId, storedCanvas(canvasNode), show, isInteracting),
  );
  // Whatever drew the canvas again may have been an edit made elsewhere, or a gesture's end.
  useEffect(() => editing.follow());
  useEffect(() => editing.close, [editing]);
  return {
    doc: history.present,
    docRef: editing.docRef,
    editDoc: editing.edit,
    previewDoc: editing.preview,
    undo: editing.undo,
    redo: editing.redo,
    cancelPreview: editing.cancelPreview,
  };
}
