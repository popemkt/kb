/**
 * An Escape something else took (DESIGN-UI.md → One Escape is enough): the
 * page hears it where the person was typing, and hears none it was not meant.
 */
import { isCompositionKey } from "@kb/ui-sdk";
import { installDomGlobals, type InstalledDom } from "@kb/ui-test-kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startEscape } from "./escape";

let dom: InstalledDom;
let stop: () => void;
let row: HTMLDivElement;
/** The text a person is in, in its row. */
let text: HTMLInputElement;
let heard: number;
/** Whether the page's window is the one the person is in. */
let inFront: boolean;

beforeEach(() => {
  dom = installDomGlobals();
  inFront = true;
  vi.spyOn(document, "hasFocus").mockImplementation(() => inFront);
  stop = startEscape();
  text = document.createElement("input");
  row = document.createElement("div");
  row.append(text);
  document.body.append(document.createElement("div"), row);
  heard = 0;
  text.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !isCompositionKey(e)) heard += 1;
  });
  text.focus();
});
afterEach(() => {
  stop();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  dom.restore();
});

/** What marks a key the input method handled, in WebKit. */
const IME = 229;
/** All that was asked for is done. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 5));

function key(type: "keydown" | "keyup", name: string, isComposing = false, keyCode = 0): void {
  // oxlint-disable-next-line typescript/no-deprecated -- WebKit tells the key that ended a composition by nothing else
  const event = new window.KeyboardEvent(type, { key: name, bubbles: true, isComposing, keyCode });
  text.dispatchEvent(event);
}
function composed(word: string): void {
  const event = new window.CompositionEvent("compositionend", { bubbles: true });
  // happy-dom reads no word as null, where a browser says "".
  Object.defineProperty(event, "data", { value: word });
  text.dispatchEvent(event);
}

describe("an Escape that ended a composition", () => {
  /** Escape ends it, as each engine tells it. */
  const ENDS: Record<string, (word: string) => void> = {
    "as Chromium and Firefox tell it": (word) => {
      key("keydown", "Escape", true, IME);
      composed(word);
      key("keyup", "Escape");
    },
    "as WebKit tells it": (word) => {
      composed(word);
      key("keydown", "Escape", false, IME);
      key("keyup", "Escape");
    },
  };
  describe.each(Object.entries(ENDS))("%s", (_name, end) => {
    it("is the page's when the word stays", async () => {
      end("chào");
      await settled();
      expect(heard).toBe(1);
    });

    it("has done its work when the word is thrown away", async () => {
      end("");
      await settled();
      expect(heard).toBe(0);
    });
  });

  it("is none when another key ended it", async () => {
    key("keydown", "Escape", true, IME);
    key("keyup", "Escape");
    key("keydown", "Enter", true, IME);
    composed("chào");
    await settled();
    expect(heard).toBe(0);
  });

  it("is the page's no more once the focus has moved", async () => {
    const other = document.createElement("input");
    document.body.append(other);
    composed("chào");
    key("keydown", "Escape", false, IME);
    other.focus();
    await settled();
    expect(heard).toBe(0);
  });
});

describe("a text the focus is taken out of", () => {
  it("hears an Escape when nobody on the page did it", async () => {
    text.blur();
    await settled();
    expect(heard).toBe(1);
  });

  it.each<[string, () => void]>([
    ["a key the page heard moved it", () => (key("keydown", "Tab"), text.blur())],
    [
      "a press did",
      () => {
        document.body.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true }));
        text.blur();
      },
    ],
    [
      "something else has it now",
      () => {
        const other = document.createElement("input");
        document.body.append(other);
        other.focus();
      },
    ],
    ["the text is gone", () => (text.blur(), text.remove())],
    [
      "the page draws the text at another place, and gives it the focus back",
      () => {
        // A browser takes the focus away as the row is taken out; happy-dom does not.
        text.blur();
        document.body.prepend(row);
        text.focus();
      },
    ],
    [
      "the person left the window",
      () => {
        inFront = false;
        text.blur();
      },
    ],
  ])("hears none when %s", async (_name, leave) => {
    leave();
    await settled();
    expect(heard).toBe(0);
  });

  it("hears none on a device used by finger, whose keyboard has a Done of its own", async () => {
    vi.spyOn(window, "matchMedia").mockImplementation(
      (query) => ({ matches: query === "(hover: none)" }) as MediaQueryList,
    );
    text.blur();
    await settled();
    expect(heard).toBe(0);
  });
});
