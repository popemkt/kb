import fc from "fast-check";
import { describe, expect, it } from "bun:test";
import {
  chordIncludes,
  chordsOverlap,
  describeChord,
  lookupChord,
  matchesChord,
  parseChord,
  representativeKey,
  type Chord,
  type KeyChordEvent,
} from "../src/chord.ts";

/** A chord by place: the key `KeyboardEvent.code` names, and the modifiers it asks about. */
const at = (place: string, modifiers: Omit<Chord, "key" | "physicalKey"> = {}): Chord => ({
  ...modifiers,
  physicalKey: place,
});

/** A key event: the character it types, the key's place, and the modifiers held. */
const pressed = (
  key: string,
  place: string,
  held: Omit<KeyChordEvent, "key" | "physicalKey"> = {},
): KeyChordEvent => ({ ...held, key, physicalKey: place });

describe("parseChord", () => {
  it.each([
    ["Alt-ArrowUp", { key: "ArrowUp", meta: false, ctrl: false, shift: false, alt: true }],
    ["Mod-Shift-k", { key: ["k", "K"], mod: true, shift: true, alt: false }],
    ["Mod-K", { key: ["k", "K"], mod: true, shift: false, alt: false }],
    ["Ctrl--", { key: "-", meta: false, ctrl: true, shift: false, alt: false }],
    ["Enter", { key: "Enter", meta: false, ctrl: false, shift: false, alt: false }],
  ])("reads %s as an exact chord", (text, chord) => {
    expect(parseChord(text)).toEqual(chord);
  });

  it.each(["", "Alt-", "Hyper-x", "Shift-Shift-x", "Mod-Ctrl-x"])("refuses %j", (text) => {
    expect(parseChord(text)).toBeNull();
  });

  it("matches a letter in either case, Shift being its flag", () => {
    const chord = parseChord("Mod-Shift-s") as Chord;
    expect(matchesChord({ key: "s", metaKey: true, shiftKey: true }, chord)).toBe(true);
    expect(matchesChord({ key: "S", ctrlKey: true, shiftKey: true }, chord)).toBe(true);
    expect(matchesChord({ key: "S", ctrlKey: true }, chord)).toBe(false);
    expect(describeChord(chord)).toBe("Mod-Shift-s");
  });

  it("matches only the modifiers it names", () => {
    const chord = parseChord("Alt-ArrowUp") as Chord;
    expect(matchesChord({ key: "ArrowUp", altKey: true }, chord)).toBe(true);
    expect(matchesChord({ key: "ArrowUp", altKey: true, shiftKey: true }, chord)).toBe(false);
    expect(matchesChord({ key: "ArrowUp" }, chord)).toBe(false);
  });
});

const KEYS = ["a", "A", "Enter", "ArrowUp", "Escape", " "] as const;
const flag = fc.option(fc.boolean(), { nil: undefined });
const chordArb: fc.Arbitrary<Chord> = fc.record({
  key: fc.option(fc.subarray([...KEYS], { minLength: 1 }), { nil: undefined }),
  mod: flag,
  meta: flag,
  ctrl: flag,
  shift: flag,
  alt: flag,
});
const events: readonly KeyChordEvent[] = KEYS.flatMap((key) =>
  Array.from({ length: 16 }, (_, bits) => ({
    key,
    metaKey: (bits & 1) !== 0,
    ctrlKey: (bits & 2) !== 0,
    shiftKey: (bits & 4) !== 0,
    altKey: (bits & 8) !== 0,
  })),
);

describe("chordsOverlap", () => {
  it("is exactly whether some key event matches both", () => {
    fc.assert(
      fc.property(chordArb, chordArb, (a, b) => {
        const both = events.some((ev) => matchesChord(ev, a) && matchesChord(ev, b));
        expect(chordsOverlap(a, b)).toBe(both);
      }),
    );
  });
});

describe("chordIncludes", () => {
  it("is whether every key event the part matches is matched by the whole", () => {
    fc.assert(
      fc.property(chordArb, chordArb, (whole, part) => {
        const presses = events.filter((ev) => matchesChord(ev, part));
        const covered = presses.every((ev) => matchesChord(ev, whole));
        if (chordIncludes(whole, part)) expect(covered).toBe(true);
        // A part that names no key is included by no chord that names one.
        else if (part.key !== undefined && presses.length > 0) expect(covered).toBe(false);
      }),
    );
  });
});

describe("a chord by place", () => {
  const numpad7 = at("Numpad7", { mod: false });
  const seven: Chord = { key: "7", mod: false };

  it("matches the key at its place, whatever character it types", () => {
    expect(matchesChord(pressed("7", "Numpad7"), numpad7)).toBe(true);
    expect(matchesChord(pressed("Home", "Numpad7"), numpad7)).toBe(true);
    expect(matchesChord(pressed("7", "Digit7"), numpad7)).toBe(false);
    expect(matchesChord({ key: "7" }, numpad7)).toBe(false);
  });

  it("protects a shared press across representations, and distinguishes physical places", () => {
    expect(chordsOverlap(numpad7, seven)).toBe(true);
    expect(chordsOverlap(numpad7, at("Numpad7"))).toBe(true);
    expect(chordsOverlap(numpad7, at("Numpad1", { mod: false }))).toBe(false);
    expect(chordsOverlap(numpad7, at("Numpad7", { mod: true }))).toBe(false);
  });

  it("is asked before a chord by character, wherever it is listed", () => {
    const rows = [
      { chord: seven, name: "frame tool" },
      { chord: numpad7, name: "look from the top" },
    ];
    expect(lookupChord(pressed("7", "Numpad7"), rows)?.name).toBe("look from the top");
    expect(lookupChord(pressed("7", "Digit7"), rows)?.name).toBe("frame tool");
  });

  it("reads as its place", () => {
    expect(describeChord(at("KeyH", { alt: true, shift: true }))).toBe("Shift-Alt-[KeyH]");
  });
});

describe("chordIncludes", () => {
  it("proves every modifier and character admitted by the part belongs to the whole", () => {
    fc.assert(
      fc.property(chordArb, chordArb, (whole, part) => {
        if (chordIncludes(whole, part)) {
          expect(events.every((ev) => !matchesChord(ev, part) || matchesChord(ev, whole))).toBe(
            true,
          );
        }
      }),
    );
  });
  it("requires the same physical place when the whole constrains it", () => {
    expect(chordIncludes(at("NumpadEnter"), at("NumpadEnter", { mod: false }))).toBe(true);
    expect(chordIncludes(at("NumpadEnter"), { key: "Enter" })).toBe(false);
    expect(chordIncludes(at("NumpadEnter"), at("Enter"))).toBe(false);
  });
});

describe("representativeKey", () => {
  it("is the key a press of the chord carries, which the chord itself matches", () => {
    const cases: readonly [Chord, string][] = [
      [{ key: ["k", "K"], mod: true }, "k"],
      [{ physicalKey: "Space" }, " "],
      [{ physicalKey: "Numpad7" }, "7"],
      [{ physicalKey: "Escape" }, "Escape"],
      [{ physicalKey: "KeyH" }, "h"],
      [{ physicalKey: "Digit3" }, "3"],
      [{ physicalKey: "BracketLeft" }, "["],
      [{ physicalKey: "MediaPlayPause" }, ""],
      [{ mod: true }, ""],
    ];
    for (const [chord, key] of cases) {
      expect(representativeKey(chord)).toBe(key);
      if (key !== "")
        expect(
          matchesChord(
            { key, ...(chord.physicalKey === undefined ? {} : { physicalKey: chord.physicalKey }) },
            { ...chord, mod: undefined },
          ),
        ).toBe(true);
    }
  });

  it("meets a chord that names both the place and its character", () => {
    const byPlace: Chord = { physicalKey: "Space" };
    const both: Chord = { physicalKey: "Space", key: " " };
    const press: KeyChordEvent = { key: representativeKey(byPlace), physicalKey: "Space" };
    expect(matchesChord(press, both)).toBe(true);
  });
});
