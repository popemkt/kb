import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  CANVAS_SHAPES,
  canvasDepth,
  type CanvasShapeNode,
  type CanvasVolume,
  itemPaint,
} from "@kb/canvas";
import type { FaceLayout } from "./canvas-face";
import { hasText, textOr, useHeldDraft } from "@kb/ui-sdk";
import { CardFrame, type CardHold } from "./canvas-card-frame";
import { inkStyle, outlinePath, wordsStyle } from "./canvas-dom-paint";
import {
  cancelLabelEdit,
  commitLabelEdit,
  startLabelEdit,
  typeLabelDraft,
  type LabelEditState,
} from "./shape-label-edit.ts";

interface ShapeCardProps extends FaceLayout {
  card: CanvasShapeNode;
  hold: CardHold;
  onLabelChange: (label: string) => void;
}

/**
 * How a solid's top view marks what fills it, by volume: a prism's top is
 * flat, so nothing; an ellipsoid's top is a dome, lit from the upper left;
 * a cone's rises to a point over its centre.
 */
const TOP_VIEW_MARKS: { readonly [V in CanvasVolume]: (id: string) => React.ReactNode } = {
  prism: () => null,
  // Light and shade are amounts of white and black, the same in every theme.
  ellipsoid: (id) => (
    <radialGradient id={id} cx="38%" cy="32%" r="75%">
      <stop offset="0%" stopColor="rgb(255 255 255)" stopOpacity={0.45} />
      <stop offset="50%" stopColor="rgb(255 255 255)" stopOpacity={0} />
      <stop offset="100%" stopColor="rgb(0 0 0)" stopOpacity={0.22} />
    </radialGradient>
  ),
  cone: (id) => (
    <radialGradient id={id} cx="50%" cy="50%" r="50%">
      <stop offset="0%" stopColor="rgb(255 255 255)" stopOpacity={0.4} />
      <stop offset="4%" stopColor="rgb(255 255 255)" stopOpacity={0.2} />
      <stop offset="100%" stopColor="rgb(0 0 0)" stopOpacity={0.16} />
    </radialGradient>
  ),
};

/** What a solid's top view wears over its outline's ground (`TOP_VIEW_MARKS`), drawn along `d`; nothing for a flat shape. */
function TopViewMark({ card, d }: { card: CanvasShapeNode; d: string }) {
  const id = useId();
  const mark = canvasDepth(card) > 0 ? TOP_VIEW_MARKS[CANVAS_SHAPES[card.shape].volume](id) : null;
  if (mark === null) return null;
  return (
    <>
      <defs>{mark}</defs>
      <path d={d} fill={`url(#${id})`} />
    </>
  );
}

/**
 * The label's editor: a draft the page opens and closes (`editing`), which
 * starts from the label each time it opens; Enter or a blur commits it,
 * Escape drops it, and either tells the page it closed. The shape deleted
 * meanwhile, a toast holds it.
 */
function useLabelEditor(
  { id, label = "" }: CanvasShapeNode,
  editing: boolean,
  onEdit: (editing: boolean) => void,
  onLabelChange: (label: string) => void,
  inputRef: React.RefObject<HTMLInputElement | null>,
) {
  const [edit, setEdit] = useState<LabelEditState>(() =>
    editing ? startLabelEdit(label) : cancelLabelEdit(startLabelEdit(label)),
  );
  const [opened, setOpened] = useState(editing);
  if (opened !== editing) {
    setOpened(editing);
    setEdit(editing ? startLabelEdit(label) : cancelLabelEdit(edit));
  }
  const editRef = useRef(edit);
  editRef.current = edit;
  /** Guards blur after Enter commit / Escape cancel (input unmount). */
  const endEditRef = useRef<"idle" | "committing" | "canceling">("idle");

  useEffect(() => {
    if (!editing) return;
    endEditRef.current = "idle";
    inputRef.current?.focus();
  }, [editing, inputRef]);

  const commit = useCallback(() => {
    if (endEditRef.current !== "idle") {
      setEdit((s) => ({ ...s, editing: false }));
      return;
    }
    endEditRef.current = "committing";
    const result = commitLabelEdit(editRef.current);
    setEdit(result.state);
    if (result.persist !== null) onLabelChange(result.persist);
    onEdit(false);
  }, [onLabelChange, onEdit]);

  const cancel = useCallback(() => {
    if (endEditRef.current !== "idle") return;
    endEditRef.current = "canceling";
    setEdit(cancelLabelEdit(editRef.current));
    onEdit(false);
  }, [onEdit]);

  useHeldDraft(id, "Text", () => {
    const { draft, baseline } = editRef.current;
    return editing && endEditRef.current === "idle" && draft !== baseline ? draft : null;
  });

  const type = (draft: string) => setEdit((s) => typeLabelDraft(s, draft));
  return { open: editing && edit.editing, draft: edit.draft, type, commit, cancel };
}

/**
 * A shape item in 2D: its top view, and its footprint as what the pointer
 * hits — the outline as a clip path, so the corners of an ellipse's or a
 * sphere's box are open canvas, exactly as the camera model's `hitTest`
 * says.
 */
export function ShapeCard({ card, box, editing, onEdit, hold, onLabelChange }: ShapeCardProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const editor = useLabelEditor(card, editing, onEdit, onLabelChange, inputRef);
  const d = outlinePath(card);
  const paint = itemPaint(card);
  return (
    // The box is only a frame: the footprint inside it is what the pointer hits.
    <CardFrame
      card={card}
      box={box}
      hold={hold}
      openEditor={editor.open ? "input" : undefined}
      className="pointer-events-none"
      marks={<TopViewMark card={card} d={d} />}
      onDoubleClick={(e) => {
        e.stopPropagation();
        hold.onSelect();
        onEdit(true);
      }}
    >
      <div
        data-footprint
        data-words
        className="pointer-events-auto absolute inset-0 px-4 py-2"
        style={{ clipPath: `path("${d}")`, ...wordsStyle(paint.words, true) }}
      >
        {editor.open ? (
          <input
            ref={inputRef}
            data-testid="shape-label-input"
            className="w-full truncate bg-transparent outline-none"
            style={{ ...wordsStyle(paint.words), ...inkStyle(paint.ink.words) }}
            value={editor.draft}
            onChange={(e) => editor.type(e.target.value)}
            onBlur={editor.commit}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                editor.commit();
              } else if (e.key === "Escape") {
                e.preventDefault();
                editor.cancel();
              }
              e.stopPropagation();
            }}
            onPointerDown={(e) => e.stopPropagation()}
          />
        ) : (
          <span
            className="max-w-full truncate"
            style={inkStyle(hasText(card.label) ? paint.ink.words : paint.ink.hint)}
          >
            {textOr(card.label, "Label")}
          </span>
        )}
      </div>
    </CardFrame>
  );
}
