/**
 * Undo history for one row's text while it is being edited.
 *
 * The editor rebuilds its DOM whenever typing re-forms the formatting (the
 * second `*` of `**`), and a browser's native undo stack does not survive a
 * script rewriting the nodes it recorded. So the editor answers
 * `historyUndo` / `historyRedo` itself from this record of the text and the
 * caret, which a rebuild cannot invalidate. Structural undo (split, merge,
 * indent …) is the page's and is not this; this is the text of the row
 * under the caret, for as long as the caret stays in it.
 *
 * The page's writes are where the two meet. A pick from the text's
 * triggers is one write of the page's, the text with what the pick made:
 * the row holds it as a `page` step in its place among the typing, tied to
 * the page's undo entry it made. Every step remembers the page's last entry
 * when it was taken (its mark), so ⌘Z in the row takes back first whatever
 * the page wrote since (a command run on the row, a pick in the palette),
 * through the page's undo, and the row then shows the text the page holds.
 * ⌘Z in the row takes back the last thing done while it is edited.
 *
 * A gesture may hand the caret on: Enter to the row it makes, Backspace to
 * the row above. Editing goes on there, so the new row's history begins where
 * the first row's did ({@link beginTextHistory}), and an undo of the gesture
 * puts the caret back where it was made ({@link caretAfter}).
 */

import { UNDO_DEPTH } from "./undo-depth";

export interface TextState {
  readonly text: string;
  readonly caret: number;
}

/**
 * Where a person is: the row, the instance it is drawn at when that is known,
 * and the caret's offset in its text (absent: the row is selected, not edited).
 */
export interface CaretSpot {
  readonly nodeId: string;
  readonly instanceKey?: string | undefined;
  readonly at?: number | undefined;
}

/**
 * One write in the page's history, as a row's own reads it: an identity, where
 * the person was when the write was made (absent: in no row), where the
 * write put the caret, when it handed it to a row (Enter's new row), and what
 * taking it back writes, of which this reads only whether anything is left
 * ({@link isSpent}).
 */
export interface PageEntry {
  readonly from?: CaretSpot | undefined;
  readonly to?: CaretSpot | undefined;
  readonly inverse?: readonly unknown[];
}

/**
 * Whether nothing is left of `entry` to take back or make again: its rows
 * are gone, as an empty row goes when it is left. It keeps its place in the
 * history, which others mark theirs by, and a press goes on past it.
 */
export const isSpent = (entry: PageEntry): boolean => entry.inverse?.length === 0;

/** The page's undo and redo stacks: newest last (`PageWrites.history`). */
export interface PageHistory {
  readonly undo: readonly PageEntry[];
  readonly redo: readonly PageEntry[];
}

/**
 * One step of the row's history: the text an undo returns to (`text`), or
 * the page's undo entry `entry` (`page`), which the page's own undo and redo
 * take back and make again, leaving the text `before` or `after`, or, where
 * null, as the page leaves it. A text step marks the page's last entry when
 * it was taken; a page step's mark is its entry.
 */
type TextStep =
  | { readonly kind: "text"; readonly state: TextState; readonly mark: PageEntry | null }
  | {
      readonly kind: "page";
      readonly entry: PageEntry;
      readonly before: TextState | null;
      readonly after: TextState | null;
    };

export interface TextHistory {
  readonly undo: readonly TextStep[];
  readonly redo: readonly TextStep[];
  /** When the last entry was recorded, for coalescing a typing burst. */
  readonly at: number;
  /** The page's last undo entry when the row began to be edited (null: none). */
  readonly base: PageEntry | null;
}

/**
 * What an undo or a redo did: the history after it, the text it left (null
 * where the page's step leaves it), and whether the page's undo or redo
 * makes it.
 */
export type TextHistoryMove =
  | { readonly history: TextHistory; readonly state: TextState; readonly page: false }
  | { readonly history: TextHistory; readonly state: TextState | null; readonly page: true };

/** Keystrokes closer together than this undo as one step. */
export const TEXT_HISTORY_COALESCE_MS = 800;

/** The history of a row that began to be edited when the page's last undo entry was `base`. */
export const emptyTextHistory = (base: PageEntry | null): TextHistory => ({
  undo: [],
  redo: [],
  at: Number.NEGATIVE_INFINITY,
  base,
});

/** The row edited last: what its history reaches back to, and the page's last entry when it began. */
export interface EditingSince {
  readonly row: string;
  readonly base: PageEntry | null;
  readonly last: PageEntry | null;
}

/**
 * The history of `row`, which begins to be edited now, `since` being the row
 * edited last. It reaches back to the page's last entry and no further,
 * unless that entry is the gesture that put the caret here: then it reaches
 * as far as the row the gesture was made in did, the gesture included. An
 * entry older than the row edited last put the caret nowhere since, so a row
 * clicked into starts afresh, the one a gesture went to included.
 */
export function beginTextHistory(
  row: string,
  page: PageHistory,
  since: EditingSince | null,
): TextHistory {
  const last = lastOf(page.undo);
  if (last?.to?.nodeId !== row || since?.row === row || since?.last === last) {
    return emptyTextHistory(last);
  }
  const handedOn = since !== null && since.row === last.from?.nodeId;
  return emptyTextHistory(handedOn ? since.base : (page.undo.at(-2) ?? null));
}

/**
 * A blank's first gesture may be spent even though a later gesture in it
 * still has work to undo. Follow the caret back through every earlier
 * spent handoff, including the ones travelling with a redo.
 */
export function caretAfter(direction: "undo" | "redo", page: PageHistory): CaretSpot | undefined {
  const stack = page[direction];
  const at = stack.findLastIndex((entry) => !isSpent(entry));
  const entry = stack[at];
  if (entry === undefined) return undefined;
  let spot = direction === "redo" ? (entry.to ?? entry.from) : entry.from;
  const earlier =
    direction === "undo"
      ? stack.slice(0, at).toReversed()
      : [...stack.slice(at + 1), ...page.undo.toReversed()];
  for (const under of earlier) {
    if (spot === undefined) break;
    if (isSpent(under) && under.to?.nodeId === spot.nodeId) spot = under.from;
  }
  return spot;
}

/** Where the change of a text from `before` to `after` ended: past what it put in, or where it took text out. */
export function changeEnd(before: string, after: string): number {
  const most = Math.min(before.length, after.length);
  let same = 0;
  while (same < most && before[same] === after[same]) same += 1;
  let tail = 0;
  while (tail < most - same && before.at(-1 - tail) === after.at(-1 - tail)) tail += 1;
  return after.length - tail;
}

const textStep = (state: TextState, mark: PageEntry | null): TextStep => ({
  kind: "text",
  state,
  mark,
});

const pageStep = (
  entry: PageEntry,
  before: TextState | null,
  after: TextState | null,
): TextStep => ({
  kind: "page",
  entry,
  before,
  after,
});

/** The page's last entry when `step` was taken. */
const markOf = (step: TextStep): PageEntry | null =>
  step.kind === "page" ? step.entry : step.mark;

/** The page's last entry in `stack` now, or null when it has none. */
const lastOf = (stack: readonly PageEntry[]): PageEntry | null => stack.at(-1) ?? null;

/** The entry the page's undo or redo takes next from `stack`, or null when none has anything left. */
const nextOf = (stack: readonly PageEntry[]): PageEntry | null =>
  stack.findLast((entry) => !isSpent(entry)) ?? null;

/**
 * Whether the page's undo stack `undo` holds an entry to take back that was
 * made after `mark`: above `mark` in it, or in it at all when it was empty then.
 */
function wroteSince(undo: readonly PageEntry[], mark: PageEntry | null): boolean {
  const at = mark === null ? -1 : undo.indexOf(mark);
  if (mark !== null && at === -1) return false;
  return undo.slice(at + 1).some((entry) => !isSpent(entry));
}

/**
 * Record that the text is about to leave `before`, the page's last entry
 * being `mark`. A burst of typing records only its first state, so one undo
 * takes the burst back; a write of the page's made during it ends the
 * burst, so the typing after it is a step of its own, undone first.
 */
export function recordTextEdit(
  history: TextHistory,
  before: TextState,
  now: number,
  mark: PageEntry | null,
): TextHistory {
  const last = history.undo.at(-1);
  if (now - history.at < TEXT_HISTORY_COALESCE_MS && last?.kind === "text" && last.mark === mark) {
    return { ...history, redo: [], at: now };
  }
  return {
    ...history,
    undo: [...history.undo, textStep(before, mark)].slice(-UNDO_DEPTH),
    redo: [],
    at: now,
  };
}

/**
 * Record the page's undo entry `entry`, a write made from the row, which
 * took its text from `before` to `after`: one step, which no typing joins.
 */
export function recordPageStep(
  history: TextHistory,
  before: TextState,
  after: TextState,
  entry: PageEntry,
): TextHistory {
  return {
    ...history,
    undo: [...history.undo, pageStep(entry, before, after)].slice(-UNDO_DEPTH),
    redo: [],
    at: Number.NEGATIVE_INFINITY,
  };
}

/**
 * Step back from `current`, the page's stacks being `page`; null when there
 * is nothing to undo. What the page wrote since the row's last step goes
 * first, through the page's undo; a page step whose entry the page took back
 * elsewhere is passed over.
 */
export function undoTextEdit(
  history: TextHistory,
  current: TextState,
  page: PageHistory,
): TextHistoryMove | null {
  const step = history.undo.at(-1);
  const top = nextOf(page.undo);
  if (top !== null && wroteSince(page.undo, step === undefined ? history.base : markOf(step))) {
    // The page's own write, made since: it takes it back, and the text is as it leaves it.
    const redo = [...history.redo, pageStep(top, null, null)];
    return { history: { ...history, redo, at: Number.NEGATIVE_INFINITY }, state: null, page: true };
  }
  if (step === undefined) return null;
  const undo = history.undo.slice(0, -1);
  if (step.kind === "text") {
    const redo = [...history.redo, textStep(current, lastOf(page.undo))];
    return {
      history: { ...history, undo, redo, at: Number.NEGATIVE_INFINITY },
      state: step.state,
      page: false,
    };
  }
  if (step.entry === top) {
    const redo = [...history.redo, step];
    return {
      history: { ...history, undo, redo, at: Number.NEGATIVE_INFINITY },
      state: step.before,
      page: true,
    };
  }
  return undoTextEdit({ ...history, undo }, current, page);
}

/**
 * Step forward from `current`, the page's stacks being `page`; null when
 * there is nothing to redo. A page step is made again when its entry is
 * the page's next redo; one the page made again elsewhere is passed over.
 */
export function redoTextEdit(
  history: TextHistory,
  current: TextState,
  page: PageHistory,
): TextHistoryMove | null {
  const step = history.redo.at(-1);
  if (step === undefined) return null;
  const redo = history.redo.slice(0, -1);
  if (step.kind === "text") {
    const undo = [...history.undo, textStep(current, lastOf(page.undo))];
    return {
      history: { ...history, undo, redo, at: Number.NEGATIVE_INFINITY },
      state: step.state,
      page: false,
    };
  }
  if (step.entry === nextOf(page.redo)) {
    const undo = [...history.undo, step];
    return {
      history: { ...history, undo, redo, at: Number.NEGATIVE_INFINITY },
      state: step.after,
      page: true,
    };
  }
  // Other writes the page took back sit above it: the page's redo is theirs.
  if (page.redo.includes(step.entry) && !isSpent(step.entry)) return null;
  return redoTextEdit({ ...history, redo }, current, page);
}
