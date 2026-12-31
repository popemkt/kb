/**
 * The page's keyboard while no row of the outline has it (DESIGN-UI.md → The
 * outline holds the keyboard): the outline's column takes the focus that
 * would otherwise fall to nowhere, and answers it, so a page just opened is
 * written by typing and the arrows find its rows again.
 */
import { useEffect, useRef } from "react";
import {
  asElement,
  declined,
  asInstance,
  currentKeymap,
  focusPage,
  getCaretSerializedOffset,
  holdKeyboard,
  ingestedOf,
  isCompositionKey,
  isProjectedRow,
  keyChordEvent,
  nodeOfInstance,
  outlineInstanceKey,
  PAGE_KEYBOARD,
  pageTitleInstanceKey,
  useFrameView,
  usePageGraph,
  usePaneFocused,
} from "@kb/ui-sdk";
import { SELECTION_CONTEXT_ID } from "@kb/outline";
import { drawnAt } from "./drawn-at";
import { createLastChild, splitRow } from "./editing-writes";
import { useIngestAt } from "./ingest";
import { useOutlineHost } from "./outline-host";
import { outlineHostOfInstance } from "./outline-hosts";
import {
  outlineNodes,
  releaseOutlineKeyboard,
  restingRow,
  useOutlineNode,
  useOutlineStore,
} from "./outline.store";
import { firstSectionLine } from "./section-lines";
import { mapPageKey } from "./selection-keymap";
import { applySelectionAction } from "./selection-actions";
import { takesRows } from "./takes-rows";

/** An outline's row, which the selection can be on. */
const ROW = "[data-node-row='true'][data-instance-key]";

/** Edit row `id` of host `host`, `text` typed at its end, where it is open already or at its own place. */
function writeIn(id: string, host: string, text: string): void {
  const { activeNodeId, activeInstanceKey, activateNode } = useOutlineStore.getState();
  const open = activeNodeId === id ? activeInstanceKey : null;
  activateNode(id, "end", open ?? outlineInstanceKey(id, outlineNodes(), host), text);
}

/**
 * The row page `pageId` is written on from, focused: below the row the
 * keyboard was last on, as Enter at its end opens one, else the page's last.
 * A projected row (a query's result) has no place of its own to go on below:
 * beside its node is another page, which the person is not looking at.
 */
async function openRow(pageId: string, host: string): Promise<string | null> {
  const last = restingRow(host);
  const below =
    last === null || isProjectedRow(last.instanceKey)
      ? null
      : await splitRow(last.nodeId, "end", last.instanceKey);
  return below ?? createLastChild(pageId);
}

/** A text the focus left while it was edited, and where its caret was. */
interface LeftText {
  readonly text: HTMLElement;
  readonly caret: number;
}

/**
 * Give the row drawn at `key` in `column` the keyboard back: the row, or,
 * `edited`, its text, the caret where it was. A press elsewhere takes the
 * caret with it, so `left` says where that was; a text drawn anew has none
 * until whoever drew it puts it there (`keepEditing`).
 */
function giveBack(key: string, edited: boolean, column: HTMLElement, left: LeftText | null): void {
  const row = drawnAt(key, column);
  if (!edited) return row?.focus({ preventScroll: true });
  const text = row?.querySelector<HTMLElement>("[contenteditable='true']") ?? null;
  if (text === null) return;
  const caret = column.ownerDocument.getSelection()?.anchorNode ?? null;
  if (text.contains(caret)) text.focus({ preventScroll: true });
  else if (left?.text === text) useOutlineStore.getState().placeCaret(key, left.caret);
}

/** What the column of the outline rooted at `root` (absent: at the zoom) takes to hold its page's keyboard. */
export function usePageKeyboard(root: string | undefined) {
  const host = useOutlineHost();
  const zoomRoot = usePageGraph((s) => s.rootNodeId);
  const pageId = root ?? zoomRoot;
  const node = useOutlineNode(pageId);
  const view = useFrameView(node)?.key ?? null;
  const writable = node !== undefined && takesRows(node, view);
  const column = useRef<HTMLDivElement>(null);
  const ingestAt = useIngestAt();
  /** What is typed for the row being made, which is no editor yet; null while none is. */
  const typed = useRef<string | null>(null);
  const leftText = useRef<LeftText | null>(null);

  // A row has it: the selected one, or the one being edited.
  const held = useOutlineStore(
    (s) => s.selectedInstanceKey !== null && outlineHostOfInstance(s.selectedInstanceKey) === host,
  );
  const drawn = node?.id;
  const drawnBefore = useRef(drawn);
  // What the focus stays on is no longer what the keys are for: the row just
  // let go of, which would answer Enter, or a control of the page before, such
  // as the crumb that opened this one.
  useEffect(() => {
    const el = column.current;
    const moved = drawnBefore.current !== drawn;
    drawnBefore.current = drawn;
    if (drawn === undefined || held || el === null) return;
    const focused = el.ownerDocument.activeElement;
    if (focused === null || !el.contains(focused)) return;
    if (moved || focused.matches(ROW)) focusPage(el);
  }, [held, drawn]);
  // The focus is on nothing: a page just drawn, a pane entered, what had it taken away.
  const paneFocused = usePaneFocused();
  useEffect(() => {
    const el = column.current;
    return drawn === undefined || !paneFocused || el === null ? undefined : holdKeyboard(el);
  }, [drawn, paneFocused]);

  const write = async (text: string): Promise<void> => {
    if (typed.current !== null) {
      typed.current += text;
      return;
    }
    typed.current = text;
    const id = await openRow(pageId, host);
    const words = typed.current;
    typed.current = null;
    if (id !== null && words !== "") writeIn(id, host, words);
  };

  const onFocus = (e: React.FocusEvent<HTMLDivElement>): void => {
    if (e.target !== e.currentTarget) return;
    const { selectedInstanceKey: key, activeInstanceKey, selectNode } = useOutlineStore.getState();
    if (key === null) return;
    const from = asElement(e.relatedTarget);
    const left = from !== undefined && e.currentTarget.contains(from);
    // A click on the page's own space lets go of the row, and so does this
    // page's pane being entered from the one the row is in; the focus coming
    // back from elsewhere (a palette that closed), or from what was taken
    // away, is the row's.
    if (left) selectNode(null);
    else if (outlineHostOfInstance(key) !== host) releaseOutlineKeyboard(nodeOfInstance(key));
    else giveBack(key, activeInstanceKey === key, e.currentTarget, leftText.current);
  };

  const onBlur = (e: React.FocusEvent<HTMLDivElement>): void => {
    const text = asInstance(e.target, HTMLElement);
    leftText.current =
      text?.isContentEditable === true ? { text, caret: getCaretSerializedOffset(text) } : null;
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.target !== e.currentTarget || e.defaultPrevented) return;
    if (isCompositionKey(e.nativeEvent)) return;
    const rows = () => useOutlineStore.getState().getVisibleInstances(host);
    const action = mapPageKey(
      keyChordEvent(e.nativeEvent),
      {
        titleKey: pageTitleInstanceKey(pageId, host),
        restingRow: () => restingRow(host) ?? rows()[0] ?? null,
        sectionLine: () => firstSectionLine(e.currentTarget),
        lastRow: () => rows().at(-1) ?? null,
        takesRows: writable !== false,
      },
      currentKeymap(SELECTION_CONTEXT_ID),
    );
    if (action === null) return;
    e.preventDefault();
    if (action.type === "write") {
      if (!declined(writable)) void write(action.text);
    } else if (typed.current === null) applySelectionAction(action);
  };

  const onPaste = async (e: React.ClipboardEvent<HTMLDivElement>): Promise<void> => {
    if (e.target !== e.currentTarget || writable === false) return;
    if (declined(writable)) {
      e.preventDefault();
      return;
    }
    const ingested = ingestedOf("paste", e.clipboardData);
    e.preventDefault();
    const id = await openRow(pageId, host);
    if (id !== null) ingestAt(id, "").offer(ingested, (text) => writeIn(id, host, text));
  };

  return {
    ...PAGE_KEYBOARD,
    ref: column,
    onFocus,
    onBlur,
    onKeyDown,
    onPaste: (e: React.ClipboardEvent<HTMLDivElement>) => void onPaste(e),
  };
}
