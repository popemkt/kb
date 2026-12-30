import { describe, expect, it } from "vitest";
import { present } from "@kb/model";
import {
  TEXT_HISTORY_COALESCE_MS,
  beginTextHistory,
  caretAfter,
  changeEnd,
  emptyTextHistory,
  type PageEntry,
  type PageHistory,
  recordPageStep,
  recordTextEdit,
  redoTextEdit,
  undoTextEdit,
} from "./text-history.ts";

const s = (text: string, caret = text.length) => ({ text, caret });
/** A page whose undo stack is `undo` and redo stack `redo`. */
const pageOf = (undo: PageEntry[] = [], redo: PageEntry[] = []): PageHistory => ({ undo, redo });
const none = pageOf();
const fresh = emptyTextHistory(null);

describe("text history", () => {
  it("undoes a typing burst as one step and redoes it", () => {
    let h = recordTextEdit(fresh, s("a"), 0, null);
    h = recordTextEdit(h, s("ab"), 10, null);
    h = recordTextEdit(h, s("abc"), 20, null);
    const undone = present(undoTextEdit(h, s("abcd"), none), "undo");
    expect(undone.state).toEqual(s("a"));
    const redone = present(redoTextEdit(undone.history, s("a"), none), "redo");
    expect(redone.state).toEqual(s("abcd"));
  });

  it("separates edits further apart than the coalescing window", () => {
    let h = recordTextEdit(fresh, s("a"), 0, null);
    h = recordTextEdit(h, s("ab"), TEXT_HISTORY_COALESCE_MS + 1, null);
    const first = present(undoTextEdit(h, s("abc"), none), "undo");
    expect(first.state).toEqual(s("ab"));
    expect(present(undoTextEdit(first.history, s("ab"), none), "undo").state).toEqual(s("a"));
  });

  it("ends a typing burst at a write of the page's, so the typing after it is undone first", () => {
    const write: PageEntry = {};
    let h = recordTextEdit(fresh, s("a"), 0, null);
    // The page writes mid-burst; the next keystroke, inside the window, starts a step.
    h = recordTextEdit(h, s("ab"), 10, write);
    const typing = present(undoTextEdit(h, s("abc"), pageOf([write])), "the newer typing");
    expect(typing).toMatchObject({ state: s("ab"), page: false });
    const page = present(undoTextEdit(typing.history, s("ab"), pageOf([write])), "the write");
    expect(page).toMatchObject({ state: null, page: true });
    const first = present(undoTextEdit(page.history, s("ab"), none), "the older typing");
    expect(first).toMatchObject({ state: s("a"), page: false });
  });

  it("a new edit clears what could be redone, and an empty history does nothing", () => {
    const h = recordTextEdit(fresh, s("a"), 0, null);
    const undone = present(undoTextEdit(h, s("ab"), none), "undo");
    const edited = recordTextEdit(undone.history, s("a"), 5000, null);
    expect(redoTextEdit(edited, s("ax"), none)).toBeNull();
    expect(undoTextEdit(fresh, s(""), none)).toBeNull();
  });

  it("holds a page step in its place among the typing, taken back and made again whole", () => {
    const pick: PageEntry = {};
    let h = recordTextEdit(fresh, s(""), 0, null);
    h = recordPageStep(h, s("x #ta"), s("x ", 2), pick);
    // Typing straight after the pick is its own step, never the pick's.
    h = recordTextEdit(h, s("x ", 2), 10, pick);
    const typing = present(undoTextEdit(h, s("x y"), pageOf([pick])), "undo typing");
    expect(typing).toMatchObject({ state: s("x ", 2), page: false });
    const undone = present(undoTextEdit(typing.history, s("x ", 2), pageOf([pick])), "the pick");
    expect(undone).toMatchObject({ state: s("x #ta"), page: true });
    // The page took the pick back: its undo stack is empty now.
    const first = present(undoTextEdit(undone.history, s("x #ta"), none), "the first typing");
    expect(first).toMatchObject({ state: s(""), page: false });
    const again = present(redoTextEdit(first.history, s(""), pageOf([], [pick])), "the typing");
    expect(again).toMatchObject({ state: s("x #ta"), page: false });
    const made = present(redoTextEdit(again.history, s("x #ta"), pageOf([], [pick])), "the pick");
    expect(made).toMatchObject({ state: s("x ", 2), page: true });
  });

  it("takes back first what the page wrote since the row's last step, the text as the page leaves it", () => {
    const pick: PageEntry = {};
    const tag: PageEntry = {};
    const h = recordPageStep(fresh, s("/tag"), s("", 0), pick);
    // A write of the page's made after the pick: the row takes it back first.
    const later = present(undoTextEdit(h, s("", 0), pageOf([pick, tag])), "the later write");
    expect(later).toMatchObject({ state: null, page: true });
    const undone = present(undoTextEdit(later.history, s("", 0), pageOf([pick])), "the pick");
    expect(undone).toMatchObject({ state: s("/tag"), page: true });
    // Made again in order: the pick, then the later write.
    const redone = present(
      redoTextEdit(undone.history, s("/tag"), pageOf([], [tag, pick])),
      "pick",
    );
    expect(redone).toMatchObject({ state: s("", 0), page: true });
    const last = present(redoTextEdit(redone.history, s("", 0), pageOf([pick], [tag])), "write");
    expect(last).toMatchObject({ state: null, page: true });
  });

  it("leaves alone what the page wrote before the row was edited, and passes over a pick it took back elsewhere", () => {
    const before: PageEntry = {};
    const pick: PageEntry = {};
    const h = recordPageStep(emptyTextHistory(before), s("#to"), s("", 0), pick);
    // The page's undo took the pick back already: the row's step for it is passed over.
    expect(undoTextEdit(h, s("#to"), pageOf([before], [pick]))).toBeNull();
    expect(undoTextEdit(emptyTextHistory(before), s("x"), pageOf([before]))).toBeNull();
  });
});

const spot = (nodeId: string) => ({ nodeId, at: 1 });

describe("where a row's history begins", () => {
  const older: PageEntry = {};
  const split: PageEntry = { from: spot("a"), to: spot("b") };

  it("at the page's last entry, so ⌘Z takes back nothing done before the row was opened", () => {
    expect(beginTextHistory("c", pageOf([older, split]), null).base).toBe(split);
    expect(beginTextHistory("c", pageOf(), null).base).toBeNull();
  });

  it("before the gesture that put the caret in the row, so the first ⌘Z takes it back", () => {
    const history = beginTextHistory("b", pageOf([older, split]), null);
    expect(history.base).toBe(older);
    expect(undoTextEdit(history, s(""), pageOf([older, split]))).toMatchObject({ page: true });
    expect(undoTextEdit(history, s(""), pageOf([older]))).toBeNull();
    expect(beginTextHistory("b", pageOf([split]), null).base).toBeNull();
  });

  it("where the row the gesture was made in began, when that row is the one edited until now", () => {
    const since = { row: "a", base: null, last: older };
    expect(beginTextHistory("b", pageOf([older, split]), since).base).toBeNull();
    // The gesture was made in no row edited until now, as a selected row's is.
    const elsewhere = { row: "z", base: null, last: older };
    expect(beginTextHistory("b", pageOf([older, split]), elsewhere).base).toBe(older);
  });

  it("at the last entry, when the row the gesture went to is left and clicked into again", () => {
    const itself = { row: "b", base: null, last: older };
    expect(beginTextHistory("b", pageOf([older, split]), itself).base).toBe(split);
    // By way of another row, opened after the gesture.
    const another = { row: "z", base: split, last: split };
    expect(beginTextHistory("b", pageOf([older, split]), another).base).toBe(split);
  });

  it("puts the caret back where the write was made, and forward to where it went", () => {
    expect(caretAfter("undo", pageOf([older, split]))).toEqual(spot("a"));
    expect(caretAfter("redo", pageOf([], [split]))).toEqual(spot("b"));
    // An indent hands the caret to no other row.
    expect(caretAfter("redo", pageOf([], [{ from: spot("a") }]))).toEqual(spot("a"));
    expect(caretAfter("undo", pageOf([]))).toBeUndefined();
  });

  // Enter in "a" made "b", Enter in "b", still empty, made "c", and "b" went as it was left.
  const made: PageEntry = { from: spot("a"), to: spot("b"), inverse: [] };
  const next: PageEntry = { from: spot("b"), to: spot("c"), inverse: ["delete c"] };

  it("reaches the row before a vanished blank even across a join that can still be undone", () => {
    const join: PageEntry = { from: spot("b"), to: spot("b"), inverse: ["restore words"] };
    expect(caretAfter("undo", pageOf([made, join, next]))).toEqual(spot("a"));
    expect(caretAfter("redo", pageOf([made], [next, join]))).toEqual(spot("a"));
    expect(caretAfter("redo", pageOf([], [next, join, made]))).toEqual(spot("a"));
  });

  it("goes over a write whose row is gone: neither a step nor a place for the caret", () => {
    expect(caretAfter("undo", pageOf([older, made, next]))).toEqual(spot("a"));
    const history = beginTextHistory("c", pageOf([older, made, next]), {
      row: "b",
      base: older,
      last: made,
    });
    const undone = present(undoTextEdit(history, s(""), pageOf([older, made, next])), "the row");
    expect(undone).toMatchObject({ page: true });
    // What is under the spent write was there before the first row was opened.
    expect(undoTextEdit(undone.history, s(""), pageOf([older, made], [next]))).toBeNull();
    // Passed over by another undo, it stands above the step still to be made again.
    expect(caretAfter("redo", pageOf([], [next, made]))).toEqual(spot("c"));
    expect(redoTextEdit(undone.history, s(""), pageOf([older], [next, made]))).toMatchObject({
      page: true,
    });
  });

  it.each([
    ["ab", "abcd", 4],
    ["abcd", "ab", 2],
    ["a d", "a b d", 4],
    ["aa", "aaa", 3],
    ["", "two", 3],
  ])("a text changed from %j to %j leaves the caret at %i", (before, after, at) => {
    expect(changeEnd(before, after)).toBe(at);
  });
});
