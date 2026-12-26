/**
 * Undo and redo of a canvas's edits (DESIGN-UI.md → Undo/redo), as steps
 * over the document as it stands: a step takes back what its edit changed,
 * and leaves what someone else changed since.
 * Pure — no React deps; unit-tested standalone.
 */
import type { CanvasDoc } from "@kb/canvas";
import { UNDO_DEPTH } from "@kb/ui-sdk";
import { rebaseCanvasDoc } from "./canvas-rebase.ts";

/** One edit made here: the document it was made on, and the one it left. */
interface CanvasStep {
  readonly from: CanvasDoc;
  readonly to: CanvasDoc;
}

export interface CanvasHistory {
  past: readonly CanvasStep[];
  present: CanvasDoc;
  future: readonly CanvasStep[];
}

export function initHistory(doc: CanvasDoc): CanvasHistory {
  return { past: [], present: doc, future: [] };
}

/**
 * Push a new snapshot. Clears future (redo) stack.
 * Skips if `next` is reference-equal to `present` (avoids identity pushes).
 */
export function pushHistory(h: CanvasHistory, next: CanvasDoc): CanvasHistory {
  if (next === h.present) return h;
  const past = [...h.past, { from: h.present, to: next }].slice(-UNDO_DEPTH);
  return { past, present: next, future: [] };
}

/** `present` with the edit from `from` to `to` made on it. */
const edited = (present: CanvasDoc, from: CanvasDoc, to: CanvasDoc): CanvasDoc =>
  present === from ? to : rebaseCanvasDoc(from, to, present);

export function undo(h: CanvasHistory): CanvasHistory {
  const step = h.past.at(-1);
  if (step === undefined) return h;
  const present = edited(h.present, step.to, step.from);
  return { past: h.past.slice(0, -1), present, future: [step, ...h.future] };
}

export function redo(h: CanvasHistory): CanvasHistory {
  const [step, ...future] = h.future;
  if (step === undefined) return h;
  return { past: [...h.past, step], present: edited(h.present, step.from, step.to), future };
}
export function canUndo(h: CanvasHistory): boolean {
  return h.past.length > 0;
}

export function canRedo(h: CanvasHistory): boolean {
  return h.future.length > 0;
}
