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
  triggers: { opens, drop },
  history: { step, steps } = NATIVE,
  read,
}: {
  readonly editorRef: RefObject<HTMLElement | null>;
  readonly editing?: boolean;
  readonly triggers: Pick<EditedText, "opens" | "drop">;
  readonly history?: Pick<EditedText, "step" | "steps">;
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
    const shared = { element, instanceKey, text, opens, drop, step, steps, type };
    const share = () => edited.set(shared);
    const withdraw = () => {
      if (edited.now() === shared) edited.set(null);
    };
    let left: ReturnType<typeof setTimeout> | undefined;
    const leave = () => {
      left = setTimeout(() => element() ?? withdraw());
    };
    if (element() !== null) share();
    host.addEventListener("focus", share);
    host.addEventListener("blur", leave);
    return () => {
      clearTimeout(left);
      host.removeEventListener("focus", share);
      host.removeEventListener("blur", leave);
      withdraw();
    };
  }, [editorRef, editing, text, instanceKey, opens, drop, step, steps]);
}
