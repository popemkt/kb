/**
 * The page's one keyboard boundary: a browser press becomes the shared chord
 * model's event (`@kb/keybindings`) here, once, and a chord becomes the
 * words a person reads it by (`keyHint`).
 */
import type { Chord, KeyChordEvent } from "@kb/keybindings";

/** Translate a browser press once at the page/surface keyboard boundary. */
export function keyChordEvent(
  event: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">,
): KeyChordEvent {
  return {
    key: event.key,
    physicalKey: event.code,
    metaKey: event.metaKey,
    ctrlKey: event.ctrlKey,
    shiftKey: event.shiftKey,
    altKey: event.altKey,
  };
}

/** The modifiers in the order a hint names them: as Apple's keyboard writes each, and as any other does. */
const MODIFIERS = [
  ["ctrl", "⌃", "Ctrl"],
  ["mod", "⌘", "Ctrl"],
  ["meta", "⌘", "Meta"],
  ["alt", "⌥", "Alt"],
  ["shift", "⇧", "Shift"],
] as const satisfies readonly (readonly [keyof Chord, string, string])[];

/** The modifiers a hint names, as a chord holds them. */
type HeldModifiers = Pick<Chord, (typeof MODIFIERS)[number][0]>;

/**
 * `key` pressed with `held` down, as this machine's keyboard writes it:
 * `⌘⇧G` on Apple's, `Ctrl Shift G` on any other. With no key, the modifiers
 * alone. Every chord the page shows a person is written here.
 */
export function keyHint(held: HeldModifiers, key = ""): string {
  const apple = navigator.userAgent.includes("Mac OS X");
  const words = MODIFIERS.filter(([modifier]) => held[modifier] === true).map(([, symbol, word]) =>
    apple ? symbol : word,
  );
  return [...new Set(words), key].filter((word) => word !== "").join(apple ? "" : " ");
}

/** `key` held with the command modifier: `⌘K` on Apple's keyboard, `Ctrl K` on any other. */
export const commandKey = (key: string): string => keyHint({ mod: true }, key);

/**
 * Whether a composition is open after what was typed (`input`), where one
 * `was` before it. A text drawn anew under one hears no `compositionstart`
 * or `compositionend`, so what is typed says it too. Firefox writes the word
 * a composition ended with once it is over: that opens none.
 */
export const composingAfter = (
  event: Event & Partial<Pick<InputEvent, "isComposing" | "inputType">>,
  was: boolean,
): boolean =>
  event.isComposing === true || (was && event.inputType?.includes("Composition") === true);

/** WebKit's keyCode for a key the IME handled. */
const IME_KEY_CODE = 229;

/**
 * Whether a press belongs to an IME composition, and so is never a command
 * (DESIGN-UI.md → "IME composition is never interrupted"). That is every key
 * while one is open (`composing`, the surface's `compositionstart`/`end`
 * flag, or the event's own `isComposing`), and the key that ends one, which
 * WebKit sends after `compositionend` with keyCode 229: Enter that commits a
 * Vietnamese or CJK word commits it and does nothing more.
 */
export function isCompositionKey(
  event: Pick<KeyboardEvent, "isComposing" | "keyCode">,
  composing = false,
): boolean {
  return (
    composing ||
    event.isComposing ||
    // oxlint-disable-next-line typescript/no-deprecated -- WebKit marks the key that ends a composition only by keyCode 229; no current property carries it
    event.keyCode === IME_KEY_CODE
  );
}
