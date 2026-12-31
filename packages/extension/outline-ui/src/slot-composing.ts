import { createContext, type InputEvent, type RefObject, useLayoutEffect, useRef } from "react";
import { composingAfter } from "@kb/ui-sdk";

/**
 * Whether a word is being composed in the value being edited. It is the
 * slot's to say ({@link useSlotComposing}), so the key that ends a word is no
 * command of the slot's while it is still typing in the editor.
 */
export const SlotComposing = createContext<RefObject<boolean>>({ current: false });

/** A slot's {@link SlotComposing}, and how it follows it: each event before the editor hears it. */
export function useSlotComposing(editing: boolean) {
  const composing = useRef(false);
  // An editor that closes takes its word with it, whether or not the browser said it ended.
  useLayoutEffect(() => {
    if (!editing) composing.current = false;
  }, [editing]);
  const heard = {
    onCompositionStartCapture: () => {
      composing.current = true;
    },
    onCompositionEndCapture: () => {
      composing.current = false;
    },
    onInputCapture: (e: InputEvent) => {
      composing.current = composingAfter(e.nativeEvent, composing.current);
    },
  };
  return { composing, heard };
}
