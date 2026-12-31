import { useLayoutEffect, useRef, useSyncExternalStore, type RefObject } from "react";
import { getCaretSerializedOffset, insertAtSelection, serializeEditable } from "./md-edit";

type Direction = "undo" | "redo";

/**
 * What the text being edited lets a control beside it do, as a key would. The
 * keys over an on-screen keyboard (DESIGN-UI.md → Keys over the keyboard)
 * have no key of their own to press.
 */
export interface EditedText {
  /** The element it is edited in, while that has the focus: what a control acts on. */
  readonly element: () => HTMLElement | null;
  /**
   * End the composition a word is typed in, the word kept as it stands. What
   * redraws or moves the text asks this first: the browser would lose track
   * of the word and write it twice.
   */
  readonly settle: () => void;
  /** The row instance whose text it is; undefined for a page's title or a value. */
  readonly instanceKey: string | undefined;
  /** The text as typed so far. */
  readonly text: string;
  /** Whether `opener`, typed here, would open one of the text's triggers. */
  readonly opens: (opener: string) => boolean;
  /** Type `opener` at the caret, past a word with a space before it. */
  readonly type: (opener: string) => void;
  /** Take the trigger being picked from, and its query, out of the text; null while none is open. */
  readonly drop: (() => void) | null;
  /** Take back or make again the last step, as ⌘Z does in the text. */
  readonly step: (direction: Direction) => void;
  /** Whether there is a step to take that way. */
  readonly steps: (direction: Direction) => boolean;
}

/** One value the page shares, and the hook that follows it. */
function sharedValue<T>() {
  let value: T | null = null;
  const told = new Set<() => void>();
  const subscribe = (tell: () => void) => {
    told.add(tell);
    return () => void told.delete(tell);
  };
  return {
    now: () => value,
    set: (next: T | null) => {
      value = next;
      for (const tell of told) tell();
    },
    use: () =>
      useSyncExternalStore(
        subscribe,
        () => value,
        () => null,
      ),
  };
}

const edited = sharedValue<EditedText>();

/** The text being edited on the page, or null while none is. */
export const useEditedText = edited.use;

/** End what is being composed in the text being edited ({@link EditedText.settle}). */
export const settleEdited = (): void => edited.now()?.settle();

/**
 * Where an open trigger's picks stand while the keys are over the keyboard:
 * among them, in the element set here. Null: at the text.
 */
export const keysPlace = sharedValue<HTMLElement>();

/** The browser's own undo, for a text that keeps no history of its own. */
const NATIVE: Pick<EditedText, "step" | "steps"> = {
  // oxlint-disable-next-line typescript/no-deprecated -- nothing else runs the browser's own undo
  step: (direction) => void document.execCommand(direction),
  // oxlint-disable-next-line typescript/no-deprecated -- nor says whether it has a step
  steps: (direction) => document.queryCommandEnabled(direction),
};

/** What the browser tells of the focus going and coming back. */
const FOCUS_EVENTS = ["blur", "focusout", "focus", "focusin"] as const;

const hush = (e: Event): void => e.stopImmediatePropagation();

/**
 * End the composition open in `el`. A browser ends one only as its text loses
 * the focus, so `el` lets go of it and takes it back at once, which no one is
 * told of: for the person the text was never left.
 */
function endComposition(el: HTMLElement): void {
  const page = el.ownerDocument.defaultView;
  for (const kind of FOCUS_EVENTS) page?.addEventListener(kind, hush, true);
  try {
    el.blur();
    el.focus({ preventScroll: true });
  } finally {
    for (const kind of FOCUS_EVENTS) page?.removeEventListener(kind, hush, true);
  }
}

/**
 * Say the text in `editorRef` is the one being edited, while it is and has
 * the focus. A tap that carries the caret to another text takes the focus
 * away before it gives it, so what is said stands until the tap is over.
 */
export function useShareText({
  editorRef,
  editing = true,
  text,
  instanceKey,
  triggers: { opens, drop, leave },
  history: { step, steps } = NATIVE,
  composing,
  read,
}: {
  readonly editorRef: RefObject<HTMLElement | null>;
  readonly editing?: boolean;
  readonly triggers: Pick<EditedText, "opens" | "drop"> & {
    /** The text was left with the focus, or has it again: only what is written in offers picks. */
    readonly leave: (left: boolean) => void;
  };
  readonly history?: Pick<EditedText, "step" | "steps">;
  /** Whether a word is being composed in it. */
  readonly composing: RefObject<boolean>;
  /** Read the text back once something is typed for the person. */
  readonly read: () => void;
  readonly text: string;
  readonly instanceKey?: string | undefined;
}): void {
  const typed = useRef(read);
  useLayoutEffect(() => {
    typed.current = read;
  });
  useLayoutEffect(() => {
    const host = editorRef.current;
    if (!editing || host === null) return undefined;
    const element = () => (host.ownerDocument.activeElement === host ? host : null);
    const type = (opener: string) => {
      const el = editorRef.current;
      if (el === null) return;
      const before = serializeEditable(el).slice(0, getCaretSerializedOffset(el));
      const apart = before === "" || /\s$/u.test(before) ? "" : " ";
      if (insertAtSelection(el, apart + opener)) typed.current();
    };
    const settle = () => {
      const el = element();
      if (el !== null && composing.current) endComposition(el);
    };
    const shared = { element, settle, instanceKey, text, opens, drop, step, steps, type };
    const share = () => {
      leave(false);
      edited.set(shared);
    };
    const withdraw = () => {
      if (edited.now() === shared) edited.set(null);
    };
    let left: ReturnType<typeof setTimeout> | undefined;
    const blurred = () => {
      left = setTimeout(() => {
        if (element() !== null) return;
        leave(true);
        withdraw();
      });
    };
    if (element() !== null) share();
    host.addEventListener("focus", share);
    host.addEventListener("blur", blurred);
    return () => {
      clearTimeout(left);
      host.removeEventListener("focus", share);
      host.removeEventListener("blur", blurred);
      withdraw();
    };
  }, [editorRef, editing, text, instanceKey, composing, opens, drop, leave, step, steps]);
}
