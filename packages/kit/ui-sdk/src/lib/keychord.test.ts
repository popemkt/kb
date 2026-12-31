import { afterEach, describe, expect, it, vi } from "vitest";
import { commandKey, composingAfter, keyHint } from "./keychord";

const LINUX = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36";
const APPLE = [
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15",
  "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15",
];

afterEach(() => vi.unstubAllGlobals());

describe("a chord in words", () => {
  it("is Apple's symbols run into the key, on Apple's keyboards", () => {
    for (const userAgent of APPLE) {
      vi.stubGlobal("navigator", { userAgent });
      expect(commandKey("K")).toBe("⌘K");
      expect(keyHint({ mod: true, shift: true }, "G")).toBe("⌘⇧G");
      expect(keyHint({ ctrl: true }, "Num1")).toBe("⌃Num1");
      expect(keyHint({ alt: true, shift: true }, "H")).toBe("⌥⇧H");
      expect(keyHint({ mod: true })).toBe("⌘");
    }
  });

  it("is the names on the keys, apart from each other, on any other", () => {
    vi.stubGlobal("navigator", { userAgent: LINUX });
    expect(commandKey("K")).toBe("Ctrl K");
    expect(keyHint({ mod: true, shift: true }, "G")).toBe("Ctrl Shift G");
    expect(keyHint({ mod: true, ctrl: true }, "G")).toBe("Ctrl G");
    expect(keyHint({ alt: true }, "←")).toBe("Alt ←");
    expect(keyHint({ shift: true })).toBe("Shift");
    expect(keyHint({ mod: false, alt: false }, "V")).toBe("V");
  });
});

const typed = (inputType: string, isComposing: boolean) =>
  Object.assign(new Event("input"), { inputType, isComposing });

describe("what is typed says whether a word is being composed", () => {
  it("opens one no start was heard of, and lets go of one no end was heard of", () => {
    expect(composingAfter(typed("insertCompositionText", true), false)).toBe(true);
    expect(composingAfter(typed("insertCompositionText", false), true)).toBe(true);
    expect(composingAfter(typed("insertText", false), true)).toBe(false);
    expect(composingAfter(new Event("input"), true)).toBe(false);
  });

  it("opens none for the word Firefox writes once the composition is over", () => {
    expect(composingAfter(typed("insertCompositionText", false), false)).toBe(false);
  });
});
