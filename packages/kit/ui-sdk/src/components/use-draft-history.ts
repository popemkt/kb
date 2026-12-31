import { useCallback, useMemo, useRef, type RefObject } from "react";
import { isCompositionKey } from "../lib/keychord";
import {
  getCaretSerializedOffset,
  renderInlineMarkdown,
  serializeEditable,
  setCaretSerializedOffset,
  type RefLook,
} from "../lib/md-edit";
import {
  emptyTextHistory,
  type PageHistory,
  recordTextEdit,
  redoTextEdit,
  type TextState,
  undoTextEdit,
} from "../lib/text-history";
import { historyChord, useHistoryInput } from "./use-text-history";

type Direction = "undo" | "redo";

/** A draft is no write of the page's until it is kept, so no step of the page's is among its own. */
const NO_PAGE: PageHistory = { undo: [], redo: [] };

const moveOf = (direction: Direction) => (direction === "undo" ? undoTextEdit : redoTextEdit);

/**
 * Text undo for a draft (a value being edited, written when its edit is
 * kept): the row's own history (`lib/text-history`) with no page beside it.
 * The browser's cannot do it, as a pick, an opener typed for the person and
 * formatting re-formed all rebuild the tree it recorded.
 */
export function useDraftHistory({
  editorRef,
  editing,
  draft,
  refs,
  onRestore,
}: {
  readonly editorRef: RefObject<HTMLElement | null>;
  readonly editing: boolean;
  /** What the draft begins as. */
  readonly draft: TextState;
  readonly refs: RefLook | null;
  /** The text a step restored, laid into the element already. */
  readonly onRestore: (state: TextState) => void;
}): {
  readonly step: (direction: Direction) => void;
  readonly steps: (direction: Direction) => boolean;
  /** The draft as it is after an edit, or with the caret elsewhere; a `pick` is a step no typing joins. */
  readonly record: (state: TextState, pick?: "pick") => void;
  /** A key pressed in the draft: true when it was a step's. */
  readonly keyDown: (e: React.KeyboardEvent) => boolean;
} {
  const history = useRef(emptyTextHistory(null));
  const last = useRef(draft);

  const record = useCallback((state: TextState, pick?: "pick") => {
    const before = last.current;
    last.current = state;
    if (before.text === state.text) return;
    const now = pick === undefined ? Date.now() : Number.POSITIVE_INFINITY;
    const next = recordTextEdit(history.current, before, now, null);
    history.current = pick === undefined ? next : { ...next, at: Number.NEGATIVE_INFINITY };
  }, []);

  const step = useCallback(
    (direction: Direction) => {
      const el = editorRef.current;
      if (el === null || refs === null) return;
      const current = { text: serializeEditable(el), caret: getCaretSerializedOffset(el) };
      const moved = moveOf(direction)(history.current, current, NO_PAGE);
      if (moved === null || moved.state === null) return;
      history.current = moved.history;
      last.current = moved.state;
      renderInlineMarkdown(el, moved.state.text, refs);
      setCaretSerializedOffset(el, moved.state.caret);
      onRestore(moved.state);
    },
    [editorRef, refs, onRestore],
  );
  const steps = useCallback(
    (direction: Direction) => moveOf(direction)(history.current, last.current, NO_PAGE) !== null,
    [],
  );
  const keyDown = useCallback(
    (e: React.KeyboardEvent) => {
      const direction = editing && !isCompositionKey(e.nativeEvent) ? historyChord(e) : null;
      if (direction === null) return false;
      e.preventDefault();
      step(direction);
      return true;
    },
    [editing, step],
  );

  useHistoryInput(editorRef, editing, step);
  return useMemo(() => ({ step, steps, record, keyDown }), [step, steps, record, keyDown]);
}
