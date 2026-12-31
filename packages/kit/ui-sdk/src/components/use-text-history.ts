import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import { matchesChord, TEXT_HISTORY_CHORD } from "@kb/keybindings";
import {
  getCaretSerializedOffset,
  renderInlineMarkdown,
  serializeEditable,
  setCaretSerializedOffset,
  type RefLook,
} from "../lib/md-edit.ts";
import {
  beginTextHistory,
  caretAfter,
  type CaretSpot,
  changeEnd,
  type EditingSince,
  type PageEntry,
  type PageHistory,
  recordPageStep,
  recordTextEdit,
  redoTextEdit,
  type TextHistory,
  undoTextEdit,
  type TextState,
} from "../lib/text-history.ts";

/** The row's history, as its host drives it. */
export interface TextHistoryControl {
  /** Answer an undo or redo chord. */
  readonly step: (direction: "undo" | "redo") => void;
  /** Whether `step` has one to take that way. */
  readonly steps: (direction: "undo" | "redo") => boolean;
  /**
   * The text the host has just laid into the row itself (a pick's): its
   * arrival as `content` is not typing.
   */
  readonly shown: (state: TextState) => void;
  /**
   * Record a pick (`TextTrigger`): the page's undo entry `entry`, one write
   * of the page's, which took the text from `before` to `after`.
   */
  readonly recordPick: (before: TextState, after: TextState, entry: PageEntry) => void;
}

/** The page's side of the row's history: its stacks, and its own undo and redo. */
export interface PageSide {
  readonly history: () => PageHistory;
  /**
   * Take back, or make again, the page's last write, the text then being
   * `state` (null: as the page leaves it); answers the row's text after it.
   */
  readonly step: (direction: "undo" | "redo", state: TextState | null) => Promise<string | null>;
  /**
   * Take back, or make again, the page's last write and go to `spot`, where
   * the write was made or put the caret; false when it was refused.
   */
  readonly follow: (direction: "undo" | "redo", spot: CaretSpot) => Promise<boolean>;
}

/** A history that goes on in another host: the row it is, and its text then (null: as the page leaves it). */
interface Carried {
  readonly row: string;
  readonly history: TextHistory;
  readonly text: string | null;
}

/**
 * The history the next host takes up. A write that draws the row at another
 * instance (an indent) unmounts its host as it applies, and the row's
 * editing goes on in the host drawn there (`keepEditing`), which takes the
 * history up, so ⌘Z still reaches what was done before, the write included.
 * An undo of a gesture made in another row goes on in that row (`follow`).
 * Leaving the row (Escape, a click elsewhere) ends its history instead, and
 * the next row to be edited takes up only its own.
 */
let carried: Carried | null = null;

/** The row edited last, and what its history reached back to. */
let since: EditingSince | null = null;

/** The history row `row` begins with, its text being `text`: the one handed to it, or a new one. */
function begin(row: string, text: string, page: PageHistory): TextHistory {
  const held = carried;
  carried = null;
  const history =
    held?.row === row && (held.text === null || held.text === text)
      ? held.history
      : beginTextHistory(row, page, since);
  since = { row, base: history.base, last: page.undo.at(-1) ?? null };
  return history;
}

/** The step a chord asks for: ⌘Z undoes, ⇧⌘Z redoes. */
export function historyChord(e: React.KeyboardEvent): "undo" | "redo" | null {
  if (!matchesChord(e, TEXT_HISTORY_CHORD)) return null;
  return e.shiftKey ? "redo" : "undo";
}

/** Hand the browser's own undo and redo of the text (the Edit menu) to `step`. */
export function useHistoryInput(
  editorRef: RefObject<HTMLElement | null>,
  editing: boolean,
  step: TextHistoryControl["step"],
): void {
  useEffect(() => {
    const el = editorRef.current;
    if (!editing || !el) return undefined;
    const onBeforeInput = (e: InputEvent) => {
      if (e.inputType !== "historyUndo" && e.inputType !== "historyRedo") return;
      e.preventDefault();
      step(e.inputType === "historyUndo" ? "undo" : "redo");
    };
    el.addEventListener("beforeinput", onBeforeInput);
    return () => el.removeEventListener("beforeinput", onBeforeInput);
  }, [editorRef, editing, step]);
}

/**
 * The host drawn away while the row is edited: hand its history on, by its
 * own text, or by the page's when a page step it is taking drew it away.
 * When editing stops first, the history has ended already (null).
 */
function useHandOn(
  row: string,
  history: RefObject<TextHistory | null>,
  last: RefObject<TextState | null>,
  followed: RefObject<boolean>,
): void {
  useLayoutEffect(
    () => () => {
      if (history.current !== null && !followed.current) {
        carried = { row, history: history.current, text: last.current?.text ?? null };
      }
    },
    [row, history, last, followed],
  );
}

/** Whether `history` has a step to take that way from `current`. */
function hasStep(
  direction: "undo" | "redo",
  history: TextHistory | null,
  current: TextState | null,
  page: PageSide,
): boolean {
  if (history === null || current === null) return false;
  const move = direction === "undo" ? undoTextEdit : redoTextEdit;
  return move(history, current, page.history()) !== null;
}

/**
 * Text undo for the row being edited (`lib/text-history`).
 *
 * It records the row's text as it arrives — every write reaches the host as
 * `content`, whether it was typed or broken with Shift+Enter — so no typing
 * path has to remember to record itself. Each step marks the page's last
 * undo entry then, so an undo reaches the page's writes in their place (a
 * pick, which the host records, or a write made on the row since). `step`
 * answers an undo or redo chord; `beforeinput`'s `historyUndo` /
 * `historyRedo` (the Edit menu) route to it too. The history belongs to the
 * row `row`, not to this host: a host drawn away while the row is edited
 * hands it on (`carried`), so a redraw at another instance keeps it.
 */
export function useTextHistory({
  row,
  editorRef,
  editing,
  content,
  refs,
  onRestore,
  page,
}: {
  /** The node whose text is edited. */
  row: string;
  editorRef: RefObject<HTMLDivElement | null>;
  editing: boolean;
  content: string;
  /** How the restored text's references are inked (`RefLook`). */
  refs: RefLook;
  /** The text a step restored, for the surface to write. */
  onRestore: (state: TextState) => void;
  page: PageSide;
}): TextHistoryControl {
  const history = useRef<TextHistory | null>(null);
  const last = useRef<TextState | null>(null);
  const mark = useCallback(() => page.history().undo.at(-1) ?? null, [page]);
  /** The history has gone on to another row (`follow`), so this host hands none on. */
  const followed = useRef(false);

  useLayoutEffect(() => {
    const el = editorRef.current;
    if (!editing || !el) {
      history.current = null;
      last.current = null;
      followed.current = false;
      return;
    }
    if (history.current === null) history.current = begin(row, content, page.history());
    const state = { text: content, caret: getCaretSerializedOffset(el) };
    const prev = last.current;
    last.current = state;
    if (prev !== null && prev.text !== content) {
      history.current = recordTextEdit(history.current, prev, Date.now(), mark());
    }
  }, [editorRef, editing, content, mark, row, page]);

  useHandOn(row, history, last, followed);

  /** Lay `state` into the row, as the text it now holds. */
  const lay = useCallback(
    (el: HTMLDivElement, state: TextState) => {
      last.current = state;
      renderInlineMarkdown(el, state.text, refs);
      setCaretSerializedOffset(el, state.caret);
    },
    [refs],
  );

  const step = useCallback(
    (direction: "undo" | "redo") => {
      const el = editorRef.current;
      if (!el || history.current === null || followed.current) return;
      const current = { text: serializeEditable(el), caret: getCaretSerializedOffset(el) };
      const stacks = page.history();
      const result =
        direction === "undo"
          ? undoTextEdit(history.current, current, stacks)
          : redoTextEdit(history.current, current, stacks);
      if (!result) return;
      const spot = result.page ? caretAfter(direction, stacks) : undefined;
      if (spot !== undefined && spot.nodeId !== row) {
        followed.current = true;
        // A row it goes back to select is not edited, so no history goes on there.
        carried =
          spot.at === undefined ? null : { row: spot.nodeId, history: result.history, text: null };
        void page.follow(direction, spot).then((taken) => {
          if (taken) return;
          followed.current = false;
          carried = null;
        });
        return;
      }
      history.current = result.history;
      // The restored text arrives back as `content`; it is not a new edit.
      if (result.state !== null) lay(el, result.state);
      else last.current = null;
      if (!result.page) {
        onRestore(result.state);
        return;
      }
      void page.step(direction, result.state).then((text) => {
        if (result.state !== null || text === null || editorRef.current !== el) return;
        const ended = text === current.text ? current.caret : changeEnd(current.text, text);
        lay(el, { text, caret: spot?.at ?? ended });
      });
    },
    [editorRef, onRestore, page, lay, row],
  );

  const steps = useCallback(
    (direction: "undo" | "redo") => hasStep(direction, history.current, last.current, page),
    [page],
  );
  const shown = useCallback((state: TextState) => void (last.current = state), []);

  const recordPick = useCallback((before: TextState, after: TextState, entry: PageEntry) => {
    if (history.current !== null) {
      history.current = recordPageStep(history.current, before, after, entry);
    }
  }, []);

  useHistoryInput(editorRef, editing, step);
  return useMemo(() => ({ step, steps, shown, recordPick }), [step, steps, shown, recordPick]);
}
