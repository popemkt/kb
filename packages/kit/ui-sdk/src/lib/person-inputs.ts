/**
 * What a person does that may move the focus: a key, and a press from its
 * start to its end. A drag the browser takes the press for ends it too: a
 * `pointercancel` says so in Chromium and Firefox, and nothing but the
 * `dragstart` does in WebKit.
 */
import { isPrintableKey } from "@kb/keybindings";

const INPUTS = ["keydown", "pointerdown", "pointerup", "pointercancel", "dragstart"] as const;

/** What to do as one comes in, and once the page has answered it. */
interface PersonInputs {
  readonly began?: (input: Event) => void;
  readonly answered?: () => void;
}

/**
 * Follow them on `view`. `answering` says whether one is being answered now,
 * so that what moved the focus was its answer: from a press's start to its
 * end, and as a key is heard. A letter being typed moves it nowhere and is
 * none of them.
 */
export function followPersonInputs(
  view: Window & typeof globalThis,
  { began, answered }: PersonInputs = {},
): { readonly answering: () => boolean; readonly stop: () => void } {
  let answering = false;
  let done: number | undefined;
  const heard = (e: Event) => {
    if (e instanceof view.KeyboardEvent && isPrintableKey(e.key) && !e.ctrlKey && !e.metaKey)
      return;
    view.clearTimeout(done);
    began?.(e);
    answering = true;
    if (e.type === "pointerdown") return;
    done = view.setTimeout(() => {
      answering = false;
      answered?.();
    });
  };
  for (const input of INPUTS) view.addEventListener(input, heard, true);
  return {
    answering: () => answering,
    stop: () => {
      view.clearTimeout(done);
      for (const input of INPUTS) view.removeEventListener(input, heard, true);
    },
  };
}
