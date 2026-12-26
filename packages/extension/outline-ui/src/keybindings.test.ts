import { describe, expect, it } from "vitest";
import {
  admitKeybindings,
  type Keymap,
  type KeyChordEvent,
  provideKeybinding,
} from "@kb/keybindings";
import { EDITING_BINDINGS, SELECTION_BINDINGS } from "@kb/outline";

import {
  EDITING_KEY_CONTEXT,
  outlineKeybindings,
  SELECTION_KEY_CONTEXT,
} from "./test-support/keybindings";

/** A host that approves every owner replacing what another holds. */
const ANYONE = () => true;

/** A host that approves only the outline, kb's own, replacing. */
const onlyKbs = (owner: string) => owner === "outline";

/** The intent `press` runs in `keymap`, or null. */
function intentOf(keymap: Keymap, press: KeyChordEvent): string | null {
  const run = keymap.resolve(press)?.value.run;
  return run !== undefined && "intent" in run ? run.intent : null;
}

/**
 * The outline's keys are bindings like any plugin's, held by the page's one
 * keymap. Its own chords never overlap, so every one is admitted and the
 * order they are listed in means nothing.
 */
describe("the outline's keybindings", () => {
  it.each([
    [EDITING_KEY_CONTEXT, EDITING_BINDINGS],
    [SELECTION_KEY_CONTEXT, SELECTION_BINDINGS],
  ] as const)("admits every binding of $id, refusing none", (context, bindings) => {
    const keymap = admitKeybindings(context, outlineKeybindings(), ANYONE);
    expect(keymap.refused).toEqual([]);
    const reversed = admitKeybindings(context, outlineKeybindings().toReversed(), ANYONE);
    expect(reversed.refused).toEqual([]);
    expect(bindings.length).toBeGreaterThan(0);
  });

  // DESIGN-UI.md → Outline editor: ⌘⌥↑/↓ (Ctrl+Alt) the subtree, ⌘↑/↓ one
  // level, ⇧Enter a line break, ⌘⇧Enter a row before, ⌘. in and ⌘, out.
  it.each([
    [EDITING_KEY_CONTEXT, { key: "ArrowDown", metaKey: true, altKey: true }, "expand-subtree"],
    [EDITING_KEY_CONTEXT, { key: "ArrowDown", ctrlKey: true, altKey: true }, "expand-subtree"],
    [EDITING_KEY_CONTEXT, { key: "ArrowUp", metaKey: true, altKey: true }, "collapse-subtree"],
    [EDITING_KEY_CONTEXT, { key: "ArrowUp", ctrlKey: true, altKey: true }, "collapse-subtree"],
    [EDITING_KEY_CONTEXT, { key: "ArrowDown", metaKey: true }, "expand"],
    [EDITING_KEY_CONTEXT, { key: "ArrowDown", ctrlKey: true }, "expand"],
    [EDITING_KEY_CONTEXT, { key: "ArrowUp", metaKey: true }, "collapse-or-leave"],
    [EDITING_KEY_CONTEXT, { key: "ArrowUp", ctrlKey: true }, "collapse-or-leave"],
    [EDITING_KEY_CONTEXT, { key: "ArrowUp", metaKey: true, shiftKey: true }, "move-up"],
    [EDITING_KEY_CONTEXT, { key: "ArrowUp", ctrlKey: true, shiftKey: true }, "move-up"],
    [EDITING_KEY_CONTEXT, { key: "ArrowDown", ctrlKey: true, shiftKey: true }, "move-down"],
    [EDITING_KEY_CONTEXT, { key: "Enter", shiftKey: true }, "soft-break"],
    [EDITING_KEY_CONTEXT, { key: "Enter", metaKey: true, shiftKey: true }, "create-before"],
    [EDITING_KEY_CONTEXT, { key: "Enter", ctrlKey: true, shiftKey: true }, "create-before"],
    [EDITING_KEY_CONTEXT, { key: ".", metaKey: true }, "zoom"],
    [EDITING_KEY_CONTEXT, { key: ",", ctrlKey: true }, "zoom-out"],
    [SELECTION_KEY_CONTEXT, { key: "ArrowDown", metaKey: true, altKey: true }, "expand-subtree"],
    [SELECTION_KEY_CONTEXT, { key: "ArrowUp", ctrlKey: true, altKey: true }, "collapse-subtree"],
    [SELECTION_KEY_CONTEXT, { key: ".", ctrlKey: true }, "zoom"],
    [SELECTION_KEY_CONTEXT, { key: ",", metaKey: true }, "zoom-out"],
    [SELECTION_KEY_CONTEXT, { key: ",", shiftKey: false }, "append"],
  ] as const)("chord %# runs the intent its binding names", (context, event, intent) => {
    const binding = admitKeybindings(context, outlineKeybindings(), ANYONE).resolve(event);
    expect(binding !== undefined && "intent" in binding.value.run && binding.value.run.intent).toBe(
      intent,
    );
  });

  // One row, two modes: a press that means a shared intent in one means it in
  // the other, or nothing there. A press each mode reads its own way (Enter
  // splits a row's text, and edits a selected row) runs an intent only it has.
  it("reads a press of an intent both modes have the same way in both", () => {
    const editing = admitKeybindings(EDITING_KEY_CONTEXT, outlineKeybindings(), ANYONE);
    const selection = admitKeybindings(SELECTION_KEY_CONTEXT, outlineKeybindings(), ANYONE);
    const shared = new Set(
      EDITING_KEY_CONTEXT.intents.filter((intent) =>
        SELECTION_KEY_CONTEXT.intents.includes(intent),
      ),
    );
    expect([...shared]).toEqual(expect.arrayContaining(["move-up", "move-down", "indent", "zoom"]));
    const keys = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Enter", "Tab", ".", ","];
    const differing = keys.flatMap((key) =>
      Array.from({ length: 16 }, (_, bits) => ({
        key,
        metaKey: (bits & 1) !== 0,
        ctrlKey: (bits & 2) !== 0,
        shiftKey: (bits & 4) !== 0,
        altKey: (bits & 8) !== 0,
      })).flatMap((press) => {
        const [a, b] = [intentOf(editing, press), intentOf(selection, press)];
        const agree = a === null || b === null || a === b || !(shared.has(a) || shared.has(b));
        return agree ? [] : [{ ...press, editing: a, selection: b }];
      }),
    );
    expect(differing).toEqual([]);
  });

  it("runs only intents its context names", () => {
    for (const [context, bindings] of [
      [EDITING_KEY_CONTEXT, EDITING_BINDINGS],
      [SELECTION_KEY_CONTEXT, SELECTION_BINDINGS],
    ] as const) {
      for (const { value } of bindings) {
        expect("intent" in value.run && context.intents.includes(value.run.intent)).toBe(true);
      }
    }
  });

  it("refuses another plugin's binding over a held or reserved chord, by name", () => {
    const keymap = admitKeybindings(
      SELECTION_KEY_CONTEXT,
      outlineKeybindings({
        name: "keys",
        bindings: [
          {
            id: "down",
            value: {
              context: "outline.selection",
              chord: { key: "ArrowDown", mod: false, shift: false, alt: true },
              run: { intent: "move-down" },
            },
          },
          {
            id: "quit",
            value: {
              context: "outline.selection",
              chord: { key: "Escape" },
              run: { intent: "clear" },
            },
          },
          {
            id: "nothing",
            value: {
              context: "outline.selection",
              chord: { key: "j", mod: true },
              run: { intent: "fly" },
            },
          },
          {
            id: "next",
            value: {
              context: "outline.selection",
              chord: { key: "j", mod: true, shift: false, alt: false },
              run: { intent: "down" },
            },
          },
        ],
      }),
      ANYONE,
    );
    expect(keymap.refused).toEqual([
      {
        id: "keys.down",
        reason:
          'Alt-ArrowDown in outline.selection is held by outline.selection.down; a binding that takes it says replaces: "outline.selection.down"',
      },
      { id: "keys.quit", reason: "Escape is reserved in outline.selection" },
      { id: "keys.nothing", reason: 'outline.selection has no intent "fly"' },
    ]);
    expect(keymap.resolve({ key: "j", ctrlKey: true })?.id).toBe("keys.next");
  });
});

/** Another plugin's binding of `chord` in the selection, replacing `replaces`. */
const replace = (id: string, chord: string, replaces: string) => ({
  name: "more",
  bindings: [
    provideKeybinding(id, {
      context: "outline.selection",
      chord,
      run: { intent: "zoom" },
      replaces,
    }),
  ],
});

describe("a binding that replaces a held one", () => {
  const moveWithAlt = {
    name: "keys",
    bindings: [
      provideKeybinding("move-up", {
        context: "outline.selection",
        chord: "Alt-ArrowUp",
        run: { intent: "move-up" },
        replaces: "outline.selection.up",
      }),
    ],
  };

  it("takes exactly its own chord, and the holder keeps the rest", () => {
    const keymap = admitKeybindings(SELECTION_KEY_CONTEXT, outlineKeybindings(moveWithAlt), ANYONE);
    expect(keymap.refused).toEqual([]);
    expect(keymap.resolve({ key: "ArrowUp", altKey: true })?.id).toBe("keys.move-up");
    expect(keymap.resolve({ key: "ArrowUp" })?.id).toBe("outline.selection.up");
    // With Shift held, the chord is extend-up's, which it does not replace.
    expect(keymap.resolve({ key: "ArrowUp", altKey: true, shiftKey: true })?.id).toBe(
      "outline.selection.extend-up",
    );
  });

  it("is refused while its owner may not replace unapproved, and the holder keeps its chord", () => {
    // The host approves only kb's own here: `keys` is an installed extension.
    const keymap = admitKeybindings(
      SELECTION_KEY_CONTEXT,
      outlineKeybindings({
        name: "keys",
        bindings: [
          ...moveWithAlt.bindings,
          provideKeybinding("free", {
            context: "outline.selection",
            chord: "Mod-Shift-y",
            run: { intent: "down" },
          }),
        ],
      }),
      onlyKbs,
    );
    expect(keymap.refused).toEqual([
      {
        id: "keys.move-up",
        reason:
          "it replaces outline.selection.up, which waits for replacement approval: keys may bind free chords, and taking a held one needs a person to approve it",
      },
    ]);
    expect(keymap.resolve({ key: "ArrowUp", altKey: true })?.id).toBe("outline.selection.up");
    expect(keymap.resolve({ key: "y", metaKey: true, shiftKey: true })?.id).toBe("keys.free");
  });

  it("is refused when it names no holder of its chord, or a second takes the same chord", () => {
    const keymap = admitKeybindings(
      SELECTION_KEY_CONTEXT,
      outlineKeybindings(moveWithAlt, {
        name: "more",
        bindings: [
          provideKeybinding("again", {
            context: "outline.selection",
            chord: "Alt-ArrowUp",
            run: { intent: "zoom" },
            replaces: "outline.selection.up",
          }),
          provideKeybinding("stray", {
            context: "outline.selection",
            chord: "Mod-j",
            run: { intent: "down" },
            replaces: "outline.selection.up",
          }),
        ],
      }),
      ANYONE,
    );
    expect(keymap.refused).toEqual([
      {
        id: "more.again",
        reason:
          'Alt-ArrowUp in outline.selection is held by keys.move-up; a binding that takes it says replaces: "keys.move-up"',
      },
      {
        id: "more.stray",
        reason:
          "it replaces outline.selection.up, which holds no chord overlapping Mod-j in outline.selection",
      },
    ]);
  });

  it("is itself replaced by a binding that names it, and each it stands on keeps the rest", () => {
    const keymap = admitKeybindings(
      SELECTION_KEY_CONTEXT,
      outlineKeybindings(moveWithAlt, replace("again", "Alt-ArrowUp", "keys.move-up")),
      ANYONE,
    );
    expect(keymap.refused).toEqual([]);
    expect(keymap.resolve({ key: "ArrowUp", altKey: true })?.id).toBe("more.again");
    expect(keymap.resolve({ key: "ArrowUp" })?.id).toBe("outline.selection.up");
  });

  it("names the binding that holds the part of the chord it takes", () => {
    const wrong = admitKeybindings(
      SELECTION_KEY_CONTEXT,
      outlineKeybindings(moveWithAlt, replace("wide", "Alt-Shift-ArrowUp", "keys.move-up")),
      ANYONE,
    );
    expect(wrong.refused).toEqual([
      {
        id: "more.wide",
        reason:
          "it replaces keys.move-up, which holds no chord overlapping Shift-Alt-ArrowUp in outline.selection",
      },
    ]);
    const right = admitKeybindings(
      SELECTION_KEY_CONTEXT,
      outlineKeybindings(
        moveWithAlt,
        replace("wide", "Alt-Shift-ArrowUp", "outline.selection.extend-up"),
      ),
      ANYONE,
    );
    expect(right.refused).toEqual([]);
    expect(right.resolve({ key: "ArrowUp", altKey: true, shiftKey: true })?.id).toBe("more.wide");
    expect(right.resolve({ key: "ArrowUp", altKey: true })?.id).toBe("keys.move-up");
    expect(right.resolve({ key: "ArrowUp" })?.id).toBe("outline.selection.up");
  });

  it("is refused once the binding it replaces leaves, and the key goes back to the holder", () => {
    const keymap = admitKeybindings(
      SELECTION_KEY_CONTEXT,
      outlineKeybindings(replace("again", "Alt-ArrowUp", "keys.move-up")),
      ANYONE,
    );
    expect(keymap.refused).toEqual([
      {
        id: "more.again",
        reason:
          "it replaces keys.move-up, which holds no chord overlapping Alt-ArrowUp in outline.selection",
      },
    ]);
    expect(keymap.resolve({ key: "ArrowUp", altKey: true })?.id).toBe("outline.selection.up");
  });

  it("may not take a reserved chord, even by replacing its holder", () => {
    const keymap = admitKeybindings(
      EDITING_KEY_CONTEXT,
      outlineKeybindings({
        name: "keys",
        bindings: [
          provideKeybinding("stay", {
            context: "outline.editing",
            chord: "Escape",
            run: { intent: "split" },
            replaces: "outline.editing.select",
          }),
        ],
      }),
      ANYONE,
    );
    expect(keymap.refused).toEqual([
      { id: "keys.stay", reason: "Escape is reserved in outline.editing" },
    ]);
  });
});
