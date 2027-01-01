/**
 * The outline host a point of the tree belongs to, and which of the outlines
 * on screen leads. Several outlines can be on screen at once, one per pane:
 * each keys its rows under its pane's host (`outlineHostOfPane`), and the
 * page-wide parts of editing — the selection keymap, undo, the node palette —
 * exist once, owned by the outline that leads: the first one mounted that is
 * still on screen.
 */
import { useContext, useEffect, useState, useSyncExternalStore } from "react";
import { matchesChord, TEXT_HISTORY_CHORD } from "@kb/keybindings";
import { isTextEntry, outlineHostOfPane, usePane } from "@kb/ui-sdk";
import { SectionHost } from "./section-host";

/** The outline host the caller is drawn in: its section's, else its pane's. */
export function useOutlineHost(): string {
  const pane = outlineHostOfPane(usePane());
  return useContext(SectionHost) ?? pane;
}

const mounted: symbol[] = [];
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function changed(): void {
  for (const listener of listeners) listener();
}

/** Whether the calling outline leads: true for exactly one mounted outline. */
export function useLeadsOutlines(): boolean {
  const [me] = useState(() => Symbol("outline"));
  useEffect(() => {
    mounted.push(me);
    changed();
    return () => {
      mounted.splice(mounted.indexOf(me), 1);
      changed();
    };
  }, [me]);
  return useSyncExternalStore(
    subscribe,
    () => mounted[0] === me,
    () => false,
  );
}

/** D19: a dialog takes the chord on document before it can reach the
 * outline on window. Text editors keep their own undo in either place. */
export function useUndoRedoKeymap(
  target: Record<
    "addEventListener" | "removeEventListener",
    (type: "keydown", handle: (event: KeyboardEvent) => void) => void
  >,
  history: Record<"undo" | "redo", () => unknown>,
) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!matchesChord(event, TEXT_HISTORY_CHORD) || isTextEntry(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      void history[event.shiftKey ? "redo" : "undo"]();
    };
    target.addEventListener("keydown", onKey);
    return () => target.removeEventListener("keydown", onKey);
  }, [target, history]);
}
