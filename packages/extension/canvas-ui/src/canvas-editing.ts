/**
 * A canvas's document as one page edits it, over the one in the page's graph
 * (DESIGN.md → Canvas documents → Two writers). It holds the history the
 * canvas shows and what it last read or wrote in the graph, which its next
 * edit is made from. Every write goes the page's one way
 * (`PageWrites.writeDocument`), so once made it waits its turn for a server
 * that is away, and is made again on what another writer made of it there.
 */
import { CANVAS_IDS, stringifyCanvasDoc, type CanvasDoc } from "@kb/canvas";
import { browserHost, type DocumentWrite, RUN_PAUSE_MS } from "@kb/ui-sdk";
import { canvasDocOf, storedCanvas, type StoredCanvas } from "./canvas-api";
import { initHistory, pushHistory, redo, undo, type CanvasHistory } from "./canvas-history.ts";
import { rebaseCanvasDoc } from "./canvas-rebase.ts";

/**
 * How often a run of edits (a held arrow key) is written: each write is of
 * the whole document, and the page follows it. It is under the pause the
 * page takes for the end of a run, so the run is sent once.
 */
const PACE_MS = RUN_PAUSE_MS / 2;

const storedAs = (doc: CanvasDoc) => ({ t: "str", v: stringifyCanvasDoc(doc) }) as const;

/** `rebaseCanvasDoc` over what the field holds. */
const rebase: DocumentWrite["rebase"] = (from, to, theirs) =>
  storedAs(rebaseCanvasDoc(canvasDocOf(from), canvasDocOf([to]), canvasDocOf(theirs)));

/** Whether two readings of the field hold one document. */
const sameStored = (a: StoredCanvas, b: StoredCanvas) =>
  a.length === b.length && a[0]?.v === b[0]?.v;

export class CanvasEditing {
  /** What the canvas shows now, for a gesture to read. */
  readonly docRef: { current: CanvasDoc };
  private readonly canvasId: string;
  /** The field as this canvas last read or wrote it. */
  private known: StoredCanvas;
  private readonly show: (history: CanvasHistory) => void;
  /** Whether a gesture holds the canvas, which takes nothing in meanwhile. */
  private readonly isInteracting: () => boolean;
  private history: CanvasHistory;
  /** The history under a preview, which is not yet an edit. */
  private previewBase: CanvasHistory | null = null;
  /** The writes on their way into the graph, which holds an earlier document until they are in. */
  private making = 0;
  private pause: ReturnType<typeof setTimeout> | null = null;
  /** Whether an edit waits for the pause to end to be written. */
  private waits = false;

  constructor(
    canvasId: string,
    known: StoredCanvas,
    show: (history: CanvasHistory) => void,
    isInteracting: () => boolean,
  ) {
    this.canvasId = canvasId;
    this.known = known;
    this.show = show;
    this.isInteracting = isInteracting;
    this.history = initHistory(canvasDocOf(known));
    this.docRef = { current: this.history.present };
  }

  /** One edit: one step to undo, written with `also`, what it writes on another node. */
  readonly edit = (doc: CanvasDoc, also?: DocumentWrite["also"]): void =>
    this.move(pushHistory(this.previewBase ?? this.history, doc), also);

  readonly undo = (): void => this.travel(undo);
  readonly redo = (): void => this.travel(redo);

  readonly preview = (doc: CanvasDoc): void => {
    this.previewBase ??= this.history;
    this.stand({ ...this.history, present: doc });
  };

  readonly cancelPreview = (): void => {
    if (this.previewBase === null) return;
    this.stand(this.previewBase);
    this.previewBase = null;
  };

  /**
   * Take in the document as someone else left it: an edit made elsewhere, or
   * what is there once one made here was refused. It is no step to undo. It
   * waits while an edit made here is still to be written, or being made.
   */
  readonly follow = (): void => {
    if (this.waits || this.previewBase !== null || this.isInteracting()) return;
    const held = this.elsewhere();
    if (held === null) return;
    this.known = held;
    this.stand({ ...this.history, present: canvasDocOf(held) });
  };

  /** The canvas closes: write what still waits. */
  readonly close = (): void => {
    if (this.pause !== null) clearTimeout(this.pause);
    this.pause = null;
    if (this.waits) this.write();
  };

  private travel(step: (history: CanvasHistory) => CanvasHistory): void {
    const next = step(this.history);
    if (next !== this.history) this.move(next);
  }

  private stand(history: CanvasHistory): void {
    this.history = history;
    this.docRef.current = history.present;
    this.show(history);
  }

  /** Move to `next`, and write what it shows: at once, unless it is one of a run and goes alone. */
  private move(next: CanvasHistory, also?: DocumentWrite["also"]): void {
    this.previewBase = null;
    this.stand(next);
    this.waits = true;
    if (this.pause !== null && also === undefined) return;
    if (this.pause !== null) clearTimeout(this.pause);
    this.write(also);
    this.pause = setTimeout(this.paused, PACE_MS);
  }

  private readonly paused = (): void => {
    this.pause = null;
    if (!this.waits) return;
    this.write();
    this.pause = setTimeout(this.paused, PACE_MS);
  };

  /**
   * The field as someone else left it since this canvas last read or wrote
   * it; null when nobody has, or the page does not show the canvas (a scope
   * it is not in).
   */
  private elsewhere(): StoredCanvas | null {
    const node = browserHost().node(this.canvasId);
    if (node === undefined || this.making > 0) return null;
    const held = storedCanvas(node);
    return sameStored(held, this.known) ? null : held;
  }

  /** Write the document as it was last edited, made on whatever someone else made of it meanwhile. */
  private write(also?: DocumentWrite["also"]): void {
    this.waits = false;
    const held = this.elsewhere();
    if (held !== null) {
      const edited = this.previewBase ?? this.history;
      const from = canvasDocOf(this.known);
      const present = rebaseCanvasDoc(from, edited.present, canvasDocOf(held));
      this.known = held;
      this.previewBase = null;
      this.stand({ ...edited, present });
    }
    const to = storedAs((this.previewBase ?? this.history).present);
    const made = browserHost().writes.writeDocument({
      nodeId: this.canvasId,
      fieldId: CANVAS_IDS.canvasField,
      from: this.known,
      to,
      rebase,
      ...(also === undefined ? {} : { also }),
    });
    this.known = [to];
    this.making += 1;
    void made.then(() => {
      this.making -= 1;
      this.follow();
    });
  }
}
