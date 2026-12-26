/**
 * An Escape pressed for the page that the page did not get (DESIGN-UI.md →
 * "One Escape is enough"). Two things take the first one, and the person
 * then has to press it again:
 *
 * - an input method, to end a composition. When it threw the word away, the
 *   Escape has done its work. When the word stays, there was nothing to
 *   cancel and the Escape was meant for the page;
 * - something outside the page, such as an extension that drives pages from
 *   the keyboard. It keeps the key and takes the focus out of the text, which
 *   is all the page sees of it.
 *
 * Either way the page hears an Escape where the person was typing, and what
 * answers a pressed one answers it.
 */
import {
  asInstance,
  focusIsFree,
  followPersonInputs,
  isCompositionKey,
  isTextEntry,
  nothingHovers,
} from "@kb/ui-sdk";

/** Hear an Escape at `at`, once what is going on there now is over, if `still`. */
function hearEscape(at: HTMLElement, still: () => boolean): void {
  setTimeout(() => {
    if (!still() || !at.isConnected) return;
    at.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        code: "Escape",
        bubbles: true,
        cancelable: true,
        composed: true,
      }),
    );
  });
}

/** An Escape the input method took to end a composition, and left the word. */
function followCompositions(): () => void {
  // Whether the Escape held down now went to an open composition.
  let ending = false;
  let word = "";
  const ended = (at: EventTarget | null) => {
    const text = asInstance(at, HTMLElement);
    if (word !== "" && text !== undefined) hearEscape(text, () => document.activeElement === text);
    word = "";
  };
  const onKey = (e: KeyboardEvent) => {
    const taken = e.type === "keydown" && e.key === "Escape" && isCompositionKey(e);
    ending = taken && e.isComposing;
    // WebKit ends the composition first and then says which key did.
    if (taken && !e.isComposing) ended(e.target);
  };
  const onEnd = (e: CompositionEvent) => {
    word = e.data;
    if (ending) ended(e.target);
    ending = false;
  };
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("keyup", onKey, true);
  window.addEventListener("compositionend", onEnd, true);
  return () => {
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("keyup", onKey, true);
    window.removeEventListener("compositionend", onEnd, true);
  };
}

/**
 * Follow whether the page draws `text` at another place, from now until what
 * this answers is asked. A row that is drawn elsewhere, as when a table's
 * order changes, is taken out and put in again, and the browser takes the
 * focus out of its text on the way.
 */
function followRedrawn(text: HTMLElement): () => boolean {
  let redrawn = false;
  const read = (records: readonly MutationRecord[]) => {
    redrawn ||= records.some(({ addedNodes }) => [...addedNodes].some((el) => el.contains(text)));
  };
  const drawn = new window.MutationObserver(read);
  drawn.observe(document, { childList: true, subtree: true });
  return () => {
    read(drawn.takeRecords());
    drawn.disconnect();
    return redrawn;
  };
}

/**
 * A text the focus was taken out of, to nothing, with no key and no press the
 * page heard, the text where it was and the window still the person's. A
 * screen keyboard's own "Done" looks the same and is no Escape, so a device
 * used by finger has none.
 */
function followTakenFocus(): () => void {
  const inputs = followPersonInputs(window);
  const onFocusOut = (e: FocusEvent) => {
    const text = asInstance(e.target, HTMLElement);
    const left = document.activeElement !== text;
    if (text === undefined || !isTextEntry(text) || e.relatedTarget !== null || !left) return;
    if (inputs.answering() || nothingHovers()) return;
    const redrawn = followRedrawn(text);
    hearEscape(text, () => {
      const now = document.activeElement;
      if (redrawn() || !document.hasFocus()) return false;
      return isTextEntry(text) && (now === text || focusIsFree(now));
    });
  };
  window.addEventListener("focusout", onFocusOut, true);
  return () => {
    inputs.stop();
    window.removeEventListener("focusout", onFocusOut, true);
  };
}

/** Hear every Escape pressed for the page, from now until what this answers is called. */
export function startEscape(): () => void {
  const stops = [followCompositions(), followTakenFocus()];
  return () => {
    for (const stop of stops) stop();
  };
}
