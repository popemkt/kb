import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { Effect } from "effect";
import { definePlugin } from "@kb/plugin";
import { commandKey, keyHint, syncUiPlugins } from "@kb/ui-sdk";
import { KeybindingPoint } from "@kb/contracts";
import { provideKeybinding } from "@kb/keybindings";
import { testBrowserHost, testHostPlugin } from "@kb/ui-test-kit";
import {
  CANVAS_SHORTCUTS,
  CANVAS_VIEW_COMMANDS,
  type CanvasIntent,
  type CanvasKeyEvent,
  type CanvasMenuName,
  ZOOM_STEP,
} from "@kb/canvas";
import {
  canvasKeymap,
  chordHint,
  heldChords,
  hintOf,
  menuRows,
  mapCanvasKey,
  withHint,
} from "./canvas-keymap";

import { canvasKeysPlugin } from "./test-support/canvas-keys";

beforeAll(() => syncUiPlugins([canvasKeysPlugin]));
afterAll(() => syncUiPlugins([]));

const withSelection = { selectionEmpty: false, transforming: false };
const empty = { selectionEmpty: true, transforming: false };
const transforming = { selectionEmpty: false, transforming: true };

const chord = (key: string, extra: Partial<CanvasKeyEvent> = {}): CanvasKeyEvent => ({
  key,
  ...extra,
});

describe("with something selected", () => {
  const table: [CanvasKeyEvent, CanvasIntent][] = [
    [chord("z", { metaKey: true }), { type: "undo" }],
    [chord("z", { metaKey: true, shiftKey: true }), { type: "redo" }],
    [chord("Z", { metaKey: true }), { type: "redo" }],
    [chord("y", { ctrlKey: true }), { type: "redo" }],
    [chord("Delete"), { type: "delete" }],
    [chord("Backspace"), { type: "delete" }],
    [chord("a", { metaKey: true }), { type: "selectAll" }],
    [chord("c", { metaKey: true }), { type: "copy" }],
    [chord("x", { metaKey: true }), { type: "cut" }],
    [chord("Enter"), { type: "edit" }],
    [chord("d", { metaKey: true }), { type: "duplicate" }],
    [chord("Escape"), { type: "escape" }],
    [chord(" ", { physicalKey: "Space" }), { type: "panModifier" }],
    [chord("ArrowLeft"), { type: "nudge", dx: -1, dy: 0 }],
    [chord("ArrowRight"), { type: "nudge", dx: 1, dy: 0 }],
    [chord("ArrowUp"), { type: "nudge", dx: 0, dy: -1 }],
    [chord("ArrowDown"), { type: "nudge", dx: 0, dy: 1 }],
    [chord("ArrowDown", { shiftKey: true }), { type: "nudge", dx: 0, dy: 10 }],
    [chord("v"), { type: "tool", tool: "select" }],
    [chord("T"), { type: "tool", tool: "text" }],
    [chord("3"), { type: "tool", tool: "rect" }],
    [chord("c"), { type: "tool", tool: "ellipse" }],
    [chord("d"), { type: "tool", tool: "diamond" }],
    [chord("p"), { type: "tool", tool: "draw" }],
    [chord("D", { shiftKey: true }), { type: "tool", tool: "highlight" }],
    [chord("f"), { type: "tool", tool: "group" }],
    [chord("g"), { type: "transform", act: { kind: "begin", mode: "grab" } }],
    [chord("s"), { type: "transform", act: { kind: "begin", mode: "scale" } }],
    [chord("e"), { type: "transform", act: { kind: "begin", mode: "extrude" } }],
    [chord("n"), { type: "tool", tool: "kb-node" }],
    [chord("b"), { type: "tool", tool: "solid" }],
    [chord("8"), { type: "tool", tool: "solid" }],
    [chord("=", { metaKey: true }), { type: "zoomBy", factor: ZOOM_STEP }],
    [chord("+", { metaKey: true }), { type: "zoomBy", factor: ZOOM_STEP }],
    [chord("-", { metaKey: true }), { type: "zoomBy", factor: 1 / ZOOM_STEP }],
    [chord("0", { metaKey: true }), { type: "zoomTo", zoom: 1 }],
    [chord("!", { shiftKey: true }), { type: "frame", scope: "all" }],
    [chord("@", { physicalKey: "Digit2", shiftKey: true }), { type: "frame", scope: "selection" }],
    [chord("Delete", { physicalKey: "NumpadDecimal" }), { type: "frame", scope: "selection" }],
    [chord("Home", { physicalKey: "Numpad7" }), { type: "look", preset: "top" }],
    [chord("End", { physicalKey: "Numpad1", ctrlKey: true }), { type: "look", preset: "back" }],
    [chord("5", { physicalKey: "Numpad5" }), { type: "toggleLens" }],
    [chord("`", { physicalKey: "Backquote" }), { type: "viewMenu" }],
    [chord("?", { shiftKey: true }), { type: "shortcuts" }],
    [chord("L", { shiftKey: true }), { type: "lock" }],
    [chord("h"), { type: "tool", tool: "hand" }],
    [chord("l"), { type: "tool", tool: "line" }],
    [chord("]", { physicalKey: "BracketRight" }), { type: "order", order: "front" }],
    [chord("[", { physicalKey: "BracketLeft" }), { type: "order", order: "back" }],
    [
      chord("‘", { physicalKey: "BracketRight", altKey: true }),
      { type: "order", order: "forward" },
    ],
    [
      chord("“", { physicalKey: "BracketLeft", altKey: true }),
      { type: "order", order: "backward" },
    ],
    [chord("H", { shiftKey: true }), { type: "flip", axis: "x" }],
    [chord("V", { shiftKey: true }), { type: "flip", axis: "y" }],
    // ⌥ makes another character of a letter on a Mac: the place on the keyboard decides.
    [chord("å", { physicalKey: "KeyA", altKey: true }), { type: "align", edge: "left" }],
    [chord("˙", { physicalKey: "KeyH", altKey: true }), { type: "align", edge: "centre" }],
    [chord("∂", { physicalKey: "KeyD", altKey: true }), { type: "align", edge: "right" }],
    [chord("∑", { physicalKey: "KeyW", altKey: true }), { type: "align", edge: "top" }],
    [chord("√", { physicalKey: "KeyV", altKey: true }), { type: "align", edge: "middle" }],
    [chord("ß", { physicalKey: "KeyS", altKey: true }), { type: "align", edge: "bottom" }],
    [
      chord("Ó", { physicalKey: "KeyH", altKey: true, shiftKey: true }),
      { type: "distribute", axis: "x" },
    ],
    [
      chord("◊", { physicalKey: "KeyV", altKey: true, shiftKey: true }),
      { type: "distribute", axis: "y" },
    ],
  ];

  test.each(table)("%o maps to %o", (event, intent) => {
    expect(mapCanvasKey(event, withSelection)?.intent).toEqual(intent);
  });

  test("the canvas claims nothing it has no binding for", () => {
    expect(mapCanvasKey(chord("q", { metaKey: true }), withSelection)).toBeNull();
    expect(mapCanvasKey(chord("F5"), withSelection)).toBeNull();
  });
});

describe("order between the chord maps", () => {
  test("a modifier turns a tool key into its command", () => {
    expect(mapCanvasKey(chord("c", { metaKey: true }), withSelection)?.intent).toEqual({
      type: "copy",
    });
    expect(mapCanvasKey(chord("d", { metaKey: true }), withSelection)?.intent).toEqual({
      type: "duplicate",
    });
    // A tool is a plain key: ⌘1 and ⌘V stay the browser's.
    expect(mapCanvasKey(chord("1", { metaKey: true }), withSelection)).toBeNull();
    expect(mapCanvasKey(chord("v", { metaKey: true }), withSelection)).toBeNull();
  });

  test("⌘0 falls past the tool keys to the zoom reset", () => {
    expect(mapCanvasKey(chord("0", { metaKey: true }), withSelection)?.intent).toEqual({
      type: "zoomTo",
      zoom: 1,
    });
  });
});

describe("a modal transform (G, S, E)", () => {
  test("G, S and E need a selection, and G no longer picks the group tool", () => {
    expect(mapCanvasKey(chord("g"), empty)).toEqual({ intent: null, preventDefault: true });
    expect(mapCanvasKey(chord("e", { shiftKey: true }), withSelection)).toBeNull();
  });

  const table: [CanvasKeyEvent, CanvasIntent | null][] = [
    [
      chord("x"),
      { type: "transform", act: { kind: "key", key: { kind: "axis", axis: "x", plane: false } } },
    ],
    [
      chord("Z", { shiftKey: true }),
      { type: "transform", act: { kind: "key", key: { kind: "axis", axis: "z", plane: true } } },
    ],
    [
      chord("r"),
      { type: "transform", act: { kind: "key", key: { kind: "mode", mode: "rotate" } } },
    ],
    [chord("s"), { type: "transform", act: { kind: "key", key: { kind: "mode", mode: "scale" } } }],
    [chord("3"), { type: "transform", act: { kind: "key", key: { kind: "type", key: "3" } } }],
    [chord("."), { type: "transform", act: { kind: "key", key: { kind: "type", key: "." } } }],
    [chord("-"), { type: "transform", act: { kind: "key", key: { kind: "type", key: "-" } } }],
    [
      chord("Backspace"),
      { type: "transform", act: { kind: "key", key: { kind: "type", key: "Backspace" } } },
    ],
    [
      chord("4", { physicalKey: "Numpad4" }),
      { type: "transform", act: { kind: "key", key: { kind: "type", key: "4" } } },
    ],
    [chord("Enter"), { type: "transform", act: { kind: "confirm" } }],
    [chord("Escape"), { type: "transform", act: { kind: "cancel" } }],
    [chord("Meta"), { type: "transform", act: { kind: "free" } }],
    // Everything else does nothing mid-transform: no tool, no delete, no undo.
    [chord("t"), null],
    [chord("Delete"), null],
    [chord("z", { metaKey: true }), null],
  ];

  test.each(table)("during one, %o maps to %o", (event, intent) => {
    expect(mapCanvasKey(event, transforming)?.intent).toEqual(intent);
  });

  test("a held key acts once (no axis cycling, no run of digits); Backspace repeats", () => {
    expect(mapCanvasKey(chord("x", { repeat: true }), transforming)?.intent).toBeNull();
    expect(mapCanvasKey(chord("7", { repeat: true }), transforming)?.intent).toBeNull();
    expect(mapCanvasKey(chord("Backspace", { repeat: true }), transforming)?.intent).toEqual({
      type: "transform",
      act: { kind: "key", key: { kind: "type", key: "Backspace" } },
    });
  });
});

describe("what the browser still gets", () => {
  test("Escape is claimed but not prevented", () => {
    expect(mapCanvasKey(chord("Escape"), withSelection)).toEqual({
      intent: { type: "escape" },
      preventDefault: false,
    });
  });

  test("an empty selection swallows Delete, copy and duplicate", () => {
    for (const event of [
      chord("Delete"),
      chord("Backspace"),
      chord("c", { metaKey: true }),
      chord("d", { metaKey: true }),
    ]) {
      expect(mapCanvasKey(event, empty)).toEqual({ intent: null, preventDefault: true });
    }
  });

  test("an empty selection swallows the arrange keys, and flip is not the hand", () => {
    for (const event of [
      chord("]", { physicalKey: "BracketRight" }),
      chord("H", { shiftKey: true }),
      chord("å", { physicalKey: "KeyA", altKey: true }),
    ]) {
      expect(mapCanvasKey(event, empty)).toEqual({ intent: null, preventDefault: true });
    }
    expect(mapCanvasKey(chord("h"), empty)?.intent).toEqual({ type: "tool", tool: "hand" });
  });

  test("an empty selection swallows an arrow without preventing it", () => {
    expect(mapCanvasKey(chord("ArrowLeft"), empty)).toEqual({
      intent: null,
      preventDefault: false,
    });
  });

  test("⌘G groups and ⌘⇧G ungroups the selection, and the browser's find-next never runs", () => {
    expect(mapCanvasKey(chord("g", { metaKey: true }), withSelection)).toEqual({
      intent: { type: "group" },
      preventDefault: true,
    });
    expect(mapCanvasKey(chord("G", { ctrlKey: true, shiftKey: true }), withSelection)).toEqual({
      intent: { type: "ungroup" },
      preventDefault: true,
    });
    expect(mapCanvasKey(chord("g", { metaKey: true }), empty)).toEqual({
      intent: null,
      preventDefault: true,
    });
  });

  test("while frames are presented their keys come first; a modal transform's still before them", () => {
    const presenting = { ...withSelection, presenting: true };
    const act = (event: CanvasKeyEvent) => mapCanvasKey(event, presenting)?.intent;
    expect(act(chord("ArrowRight"))).toEqual({ type: "present", act: "next" });
    expect(act(chord("ArrowUp"))).toEqual({ type: "present", act: "previous" });
    expect(act(chord(" ", { shiftKey: true }))).toEqual({ type: "present", act: "previous" });
    expect(mapCanvasKey(chord("Escape"), presenting)).toEqual({
      intent: { type: "present", act: "stop" },
      preventDefault: false,
    });
    // Anything else means what it always does, and ⌘ chords are never the deck's.
    expect(act(chord("r"))).toEqual({ type: "tool", tool: "rect" });
    expect(act(chord("ArrowRight", { metaKey: true }))).not.toEqual({
      type: "present",
      act: "next",
    });
    expect(mapCanvasKey(chord("Escape"), { ...transforming, presenting: true })?.intent).toEqual({
      type: "transform",
      act: { kind: "cancel" },
    });
  });

  test("the view menu's table can start presenting", () => {
    expect(CANVAS_VIEW_COMMANDS.map((c) => c.intent)).toContainEqual({
      type: "present",
      act: "start",
    });
  });

  test("⌘⇧ is a chord of its own: ⌘⇧A, ⌘⇧C and ⌘⇧D are not select-all, copy and duplicate", () => {
    for (const key of ["a", "c", "d", "A", "C", "D"]) {
      const shifted = mapCanvasKey(chord(key, { metaKey: true, shiftKey: true }), withSelection);
      expect(shifted?.intent, `⌘⇧${key}`).not.toEqual(
        expect.objectContaining({ type: expect.stringMatching(/^(selectAll|copy|duplicate)$/) }),
      );
    }
    // A chord that names no ⌘ still takes Shift either way: ? is ⇧/ on most layouts.
    expect(mapCanvasKey(chord("?", { shiftKey: true }), withSelection)?.intent).toEqual({
      type: "shortcuts",
    });
  });

  test("⌘V is not claimed, so the browser raises its paste; select-all needs no selection", () => {
    expect(mapCanvasKey(chord("v", { metaKey: true }), empty)).toBeNull();
    expect(mapCanvasKey(chord("a", { metaKey: true }), empty)?.intent).toEqual({
      type: "selectAll",
    });
  });
});

const labels = (menu: CanvasMenuName) =>
  menuRows(menu).map((row) => row.map((command) => command.label));

describe("the command menus", () => {
  test("list the table's own commands, every row it names found, with their keys", () => {
    expect(labels("selection")).toEqual([
      ["Edit its words", "Follow link"],
      ["Cut", "Copy", "Duplicate", "Delete"],
      ["Group into a frame", "Ungroup", "Lock or unlock"],
      ["Bring to front", "Send to back"],
      ["Flip left for right", "Flip top for bottom"],
      ["Frame selection"],
    ]);
    expect(labels("canvas")).toEqual([
      ["Undo", "Redo"],
      ["Select all"],
      ["Frame all", "Zoom to 100%"],
    ]);
    expect(labels("zoom")).toEqual([
      ["Zoom in", "Zoom out", "Zoom to 100%"],
      ["Frame all", "Frame selection"],
    ]);
    // Every place a shortcut claims in a menu is its own: none stands over another.
    for (const menu of ["selection", "canvas", "zoom"] as const) {
      const places = CANVAS_SHORTCUTS.flatMap((s) => s.menus?.[menu]?.join(":") ?? []);
      expect(new Set(places).size).toBe(places.length);
    }
    const cut = menuRows("selection")[1]?.[0];
    expect(cut?.intent).toEqual({ type: "cut" });
    expect(cut?.hint).toBe(commandKey("X"));
  });
});

/** What tooltips say on a machine whose browser names itself `userAgent`. */
function saysOn(userAgent: string): string[] {
  vi.stubGlobal("navigator", { userAgent });
  try {
    return [
      withHint("Ungroup", { type: "ungroup" }),
      withHint("Follow", { type: "followLink" }),
      withHint("Open", { type: "page", step: -1 }, { type: "page", step: 1 }),
      withHint("Back view", { type: "look", preset: "back" }),
      withHint("Move here"),
    ];
  } finally {
    vi.unstubAllGlobals();
  }
}

describe("the canvas's key contexts", () => {
  test.each(["rest", "transform", "present"] as const)(
    "%s holds every chord kb binds in it: none overlaps another",
    (name) => {
      const keymap = canvasKeymap(name);
      expect(keymap.refused).toEqual([]);
      const bound = CANVAS_SHORTCUTS.filter(({ context }) => context === name).flatMap(
        ({ chords }) => chords,
      );
      expect(keymap.held.map(({ value }) => value.chord)).toEqual(bound);
    },
  );

  test("a numpad digit looks from a view, by its place, before the tool its character picks", () => {
    expect(mapCanvasKey(chord("7", { physicalKey: "Numpad7" }), withSelection)?.intent).toEqual({
      type: "look",
      preset: "top",
    });
    expect(mapCanvasKey(chord("7", { physicalKey: "Digit7" }), withSelection)?.intent).toEqual({
      type: "tool",
      tool: "group",
    });
  });
});

/** A plugin binding `bindings`, beside the canvas's own. */
const keys = (...bindings: ReturnType<typeof provideKeybinding>[]) =>
  definePlugin({
    name: "keys",
    apply: (ctx) =>
      Effect.all(
        bindings.map((binding) => ctx.contribute(KeybindingPoint, binding)),
        { discard: true },
      ),
  });

/** The canvas's keys with `plugin`'s beside them, while `run` runs, under a host that approves replacements. */
function withKeys(plugin: ReturnType<typeof keys>, run: () => void): void {
  syncUiPlugins([testHostPlugin(testBrowserHost()), canvasKeysPlugin, plugin]);
  try {
    run();
  } finally {
    syncUiPlugins([canvasKeysPlugin]);
  }
}

describe("another plugin's canvas keys", () => {
  test("bind a free chord to an action, which the key runs", () => {
    withKeys(
      keys(
        provideKeybinding("stamp", {
          context: "canvas.rest",
          chord: "Mod-Shift-y",
          run: { action: "keys.stamp" },
        }),
      ),
      () => {
        expect(canvasKeymap("rest").refused).toEqual([]);
        expect(mapCanvasKey(chord("Y", { metaKey: true, shiftKey: true }), withSelection)).toEqual({
          intent: null,
          call: { type: "runAction", action: "keys.stamp", input: {} },
          preventDefault: true,
        });
      },
    );
  });

  test("take a held chord only by naming its holder, and the hints follow the keymap", () => {
    const copy = CANVAS_SHORTCUTS.find(({ name }) => name === "copy");
    expect(copy && hintOf(copy)).toBe(commandKey("C"));
    withKeys(
      keys(
        provideKeybinding("draw", {
          context: "canvas.rest",
          chord: "Alt-p",
          run: { intent: "tool.draw" },
        }),
        provideKeybinding("copy", {
          context: "canvas.rest",
          chord: "Mod-c",
          run: { action: "keys.copy-as-link" },
          replaces: "canvas.rest.copy",
        }),
      ),
      () => {
        expect(canvasKeymap("rest").refused).toEqual([
          {
            id: "keys.draw",
            reason:
              'Alt-p in canvas.rest is held by canvas.rest.tool.draw; a binding that takes it says replaces: "canvas.rest.tool.draw"',
          },
        ]);
        expect(mapCanvasKey(chord("c", { metaKey: true }), withSelection)?.call).toEqual({
          type: "runAction",
          action: "keys.copy-as-link",
          input: {},
        });
        // Copy holds no chord now, so no menu or tooltip names one for it.
        expect(copy && hintOf(copy)).toBe("");
      },
    );
  });

  test("a tooltip names the keys that ask for what it does, as this machine writes them", () => {
    expect(saysOn("Macintosh; Intel Mac OS X 10_15_7")).toEqual([
      "Ungroup (⌘⇧G)",
      "Follow (⌘↵)",
      "Open (⌥← · ⌥→)",
      "Back view (⌃Num1)",
      "Move here",
    ]);
    expect(saysOn("X11; Linux x86_64")).toEqual([
      "Ungroup (Ctrl Shift G)",
      "Follow (Ctrl ↵)",
      "Open (Alt ← · Alt →)",
      "Back view (Ctrl Num1)",
      "Move here",
    ]);
  });

  test("a chord's hint is what to press: a capital with Shift, a modifier by its own name", () => {
    const redo = CANVAS_SHORTCUTS.find(({ name }) => name === "redo");
    const hints = new Set(redo && heldChords(redo).map(chordHint));
    expect([...hints]).toEqual([keyHint({ mod: true, shift: true }, "Z"), commandKey("Y")]);
    expect(chordHint({ key: "Control" })).toBe(keyHint({ ctrl: true }));
    expect(chordHint({ key: "Meta" })).toBe(keyHint({ meta: true }));
  });

  test("a chord replaced by its place and its character takes its hint with it (the hint probe)", () => {
    // Pan holds Space by its place alone; the replacement names the place and
    // the character a press of it carries, as a recorded chord does.
    const pan = CANVAS_SHORTCUTS.find(({ name }) => name === "pan");
    expect(pan && hintOf(pan)).toBe("Space");
    withKeys(
      keys({
        id: "pan",
        value: {
          context: "canvas.rest",
          chord: { physicalKey: "Space", key: " " },
          run: { action: "keys.pan" },
          replaces: "canvas.rest.pan",
        },
      }),
      () => {
        expect(canvasKeymap("rest").refused).toEqual([]);
        expect(pan && hintOf(pan)).toBe("");
      },
    );
  });

  test("may not take Escape, so no key traps a person in a transform", () => {
    withKeys(
      keys(
        provideKeybinding("out", {
          context: "canvas.transform",
          chord: "Escape",
          run: { intent: "transform.confirm" },
        }),
      ),
      () => {
        expect(canvasKeymap("transform").refused).toEqual([
          { id: "keys.out", reason: "Escape is reserved in canvas.transform" },
        ]);
      },
    );
  });
});

for (const name of ["nudge", "nudge.ten"]) {
  for (const all of [false, true]) {
    test(`${name} hints follow ${all ? "full" : "partial"} replacement`, () => {
      const entry = CANVAS_SHORTCUTS.find((e) => e.name === name);
      if (entry === undefined) throw new Error("missing shortcut");
      const replacements = entry.chords.flatMap((bindingChord, index) =>
        all || bindingChord.key === "ArrowUp"
          ? [
              {
                id: `nudge-${index}`,
                value: {
                  context: "canvas.rest",
                  chord: bindingChord,
                  run: { action: "keys.nudge" },
                  replaces: `canvas.rest.${name}${index === 0 ? "" : `.${index + 1}`}`,
                },
              },
            ]
          : [],
      );
      withKeys(keys(...replacements), () => {
        expect(canvasKeymap("rest").refused).toEqual([]);
        expect(hintOf(entry)).toBe(all ? "" : keyHint({ shift: name === "nudge.ten" }, "←→↓"));
      });
    });
  }
}
