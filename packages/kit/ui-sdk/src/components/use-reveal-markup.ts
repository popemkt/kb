import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { getCaretSerializedOffset, revealMarkupAtSelection } from "../lib/md-edit";

/**
 * While `editing`, the markup under the caret shows, wherever the caret moved
 * it from: a click, an arrow, a caret the host placed. Shared by every
 * live-preview surface (node text, a text field's value), which `onCaret`
 * tells where the caret is then: a press moves it with no key let go.
 */
export function useRevealMarkup(
  editorRef: RefObject<HTMLElement | null>,
  editing: boolean,
  onCaret?: (caret: number) => void,
): void {
  const told = useRef(onCaret);
  useLayoutEffect(() => {
    told.current = onCaret;
  });
  useEffect(() => {
    const el = editorRef.current;
    if (!editing || !el) return undefined;
    const reveal = () => {
      revealMarkupAtSelection(el);
      if (el.contains(document.getSelection()?.focusNode ?? null)) {
        told.current?.(getCaretSerializedOffset(el));
      }
    };
    document.addEventListener("selectionchange", reveal);
    return () => document.removeEventListener("selectionchange", reveal);
  }, [editorRef, editing]);
}
