/**
 * The page's keyboard while no row of the outline has it (DESIGN-UI.md → The
 * outline holds the keyboard): the outline's column takes the focus that
 * would otherwise fall to nowhere, and answers it, so a page just opened is
 * written by typing and the arrows find its rows again.
 */
import { useEffect, useRef } from "react";
import {
  asElement,
  currentKeymap,
  focusIsFree,
  focusPage,
  ingestedOf,
  isCompositionKey,
  keyChordEvent,
  outlineInstanceKey,
  PAGE_KEYBOARD,
  pageTitleInstanceKey,
  useFrameView,
  usePageGraph,
  usePaneFocused,
} from "@kb/ui-sdk";
import { SELECTION_CONTEXT_ID } from "@kb/outline";
import { drawnAt } from "./drawn-at";
import { createLastChild } from "./editing-writes";
import { useIngestAt } from "./ingest";
import { useOutlineHost } from "./outline-host";
import { outlineHostOfInstance } from "./outline-hosts";
import { outlineNodes, restingRow, useOutlineNode, useOutlineStore } from "./outline.store";
import { mapPageKey } from "./selection-keymap";
import { applySelectionAction } from "./selection-actions";
import { takesRows } from "./takes-rows";

const ROW = "[data-node-row='true']";

/** Edit row `id` of host `host`, `text` typed at its end. */
function writeIn(id: string, host: string, text: string): void {
  const key = outlineInstanceKey(id, outlineNodes(), host);
  useOutlineStore.getState().activateNode(id, "end", key, text);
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
  // The focus is on nothing: a page just drawn, a pane entered or left, a row deleted.
  const paneFocused = usePaneFocused();
  useEffect(() => {
    const el = column.current;
    if (drawn === undefined || held || !paneFocused || el === null) return;
    if (focusIsFree(el.ownerDocument.activeElement)) focusPage(el);
  }, [held, drawn, paneFocused]);

  const write = async (text: string): Promise<void> => {
    if (typed.current !== null) {
      typed.current += text;
      return;
    }
    typed.current = text;
    const id = await createLastChild(pageId);
    const words = typed.current;
    typed.current = null;
    if (id !== null && words !== "") writeIn(id, host, words);
  };

  const onFocus = (e: React.FocusEvent<HTMLDivElement>): void => {
    if (e.target !== e.currentTarget) return;
    const { selectedInstanceKey: key, selectNode } = useOutlineStore.getState();
    if (key === null) return;
    const from = asElement(e.relatedTarget);
    const left = from !== undefined && e.currentTarget.contains(from);
    // A click on the page's own space lets go of the row; the focus coming
    // back from elsewhere (a palette that closed) is the row's.
    if (left || outlineHostOfInstance(key) !== host) selectNode(null);
    else drawnAt(key, e.currentTarget)?.focus({ preventScroll: true });
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.target !== e.currentTarget || e.defaultPrevented) return;
    if (isCompositionKey(e.nativeEvent)) return;
    const action = mapPageKey(
      keyChordEvent(e.nativeEvent),
      {
        titleKey: pageTitleInstanceKey(pageId, host),
        restingRow: () => restingRow(host),
        lastRow: () => useOutlineStore.getState().getVisibleInstances(host).at(-1) ?? null,
        takesRows: writable,
      },
      currentKeymap(SELECTION_CONTEXT_ID),
    );
    if (action === null) return;
    e.preventDefault();
    if (action.type === "write") void write(action.text);
    else if (typed.current === null) applySelectionAction(action);
  };

  const onPaste = async (e: React.ClipboardEvent<HTMLDivElement>): Promise<void> => {
    if (e.target !== e.currentTarget || !writable) return;
    const ingested = ingestedOf("paste", e.clipboardData);
    e.preventDefault();
    const id = await createLastChild(pageId);
    if (id !== null) ingestAt(id, "").offer(ingested, (text) => writeIn(id, host, text));
  };

  return {
    ...PAGE_KEYBOARD,
    ref: column,
    onFocus,
    onKeyDown,
    onPaste: (e: React.ClipboardEvent<HTMLDivElement>) => void onPaste(e),
  };
}
