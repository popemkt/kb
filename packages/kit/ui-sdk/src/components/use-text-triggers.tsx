import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { keysPlace, settleEdited } from "../lib/edited-text";
import { usePickerKeys } from "../lib/use-picker";
import type { PickerRow } from "../lib/picker";
import {
  openTriggerAt,
  refTrigger,
  type OpenTrigger,
  type TextTrigger,
  type TriggerPick,
} from "../lib/text-triggers";
import type { NodeMap } from "../lib/types";
import { TriggerPicks } from "./trigger-picks";

/** A surface with no triggers of its own. */
const NONE: readonly TextTrigger[] = [];

export interface TextTriggersInput {
  /** The surface's own triggers, beside the `[[` every text has, first open first. */
  readonly own?: readonly TextTrigger[] | undefined;
  /** The text is being edited: a trigger opens only then. */
  readonly editing: boolean;
  /** The text as typed, serialized. */
  readonly text: string;
  /** The caret's offset in `text`. */
  readonly cursor: number;
  readonly nodes: NodeMap;
  /** The row the text is on, and the node whose text it is: neither is offered. */
  readonly nodeId: string;
  readonly textNodeId: string;
  /** What the list is anchored to: the text's element. */
  readonly anchorRef: React.RefObject<HTMLElement | null>;
  /** Lay a pick into the text, over the span its trigger covers; settles once it is written. */
  readonly apply: (
    made: TriggerPick | null | Promise<TriggerPick | null>,
    span: OpenTrigger,
  ) => Promise<void>;
}

export interface TextTriggers {
  /** The trigger open at the caret, and where; null while none is. */
  readonly open: { readonly trigger: TextTrigger; readonly open: OpenTrigger } | null;
  /** A key the open picker takes: true when it took it, so the text must not act on it. */
  readonly keyDown: (e: React.KeyboardEvent) => boolean;
  /** Typing resumed, or the caret was placed anew: a dismissed trigger may open again. */
  readonly resume: () => void;
  /** The text was left with the focus (true), or has it again: it offers nothing meanwhile. */
  readonly leave: (left: boolean) => void;
  /** Whether `opener`, typed here, would open one. */
  readonly opens: (opener: string) => boolean;
  /** Take the open one and its query out of the text; null while none is open. */
  readonly drop: (() => void) | null;
  /** The picker's list, at the text or among the keys over the keyboard, while a trigger is open. */
  readonly list: ReactNode;
}

/**
 * The triggers typed in a text (DESIGN-UI.md → Triggers in the text): every
 * text's `[[`, then the surface's own, run with the one picker engine and the
 * one list. Escape dismisses the open one until its query changes or typing
 * resumes (D14), and a trigger with nothing to offer is closed, so its keys
 * are the text's. What a pick does to the text is the surface's
 * (`apply`): a row's text host writes it as a page write, a value's editor
 * lays it into the value it is editing.
 */
export function useTextTriggers({
  own = NONE,
  editing,
  text,
  cursor,
  nodes,
  nodeId,
  textNodeId,
  anchorRef,
  apply,
}: TextTriggersInput): TextTriggers {
  const triggers = useMemo(() => [refTrigger, ...own], [own]);
  /** The query Escape dismissed the picker at, or null. */
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [left, leave] = useState(false);
  const typed = useMemo(() => {
    const at = editing && !left ? openTriggerAt(triggers, text, cursor) : null;
    return at !== null && at.open.query === dismissed ? null : at;
  }, [editing, left, triggers, text, cursor, dismissed]);
  // Rows exist only while a trigger is typed: a closed text asks for none.
  const rows = useMemo(
    () => (typed === null ? [] : typed.trigger.rows(typed.open.query, nodes, nodeId, textNodeId)),
    [typed, nodes, nodeId, textNodeId],
  );
  const open = rows.length > 0 ? typed : null;

  // One pick at a time: one the server has to answer first leaves the picker
  // open meanwhile, and Enter again must not make a second node.
  const picking = useRef(false);
  const pickRow = async (row: PickerRow | null) => {
    if (open === null || row === null || picking.current) return;
    picking.current = true;
    settleEdited();
    try {
      await apply(open.trigger.pick(row, open.open), open.open);
    } finally {
      picking.current = false;
    }
  };

  const picker = usePickerKeys({
    rows,
    query: open?.open.query ?? "",
    scope: open?.trigger.id,
    pickOnTab: true,
    onPick: (row) => void pickRow(row),
  });

  const resume = useCallback(() => setDismissed(null), []);
  const opens = useCallback(
    (opener: string) => editing && openTriggerAt(triggers, opener, opener.length) !== null,
    [editing, triggers],
  );
  const place = keysPlace.use();
  const laid = useRef(apply);
  useLayoutEffect(() => {
    laid.current = apply;
  });

  // A word that finds nothing says so among the keys; words that go on are the text's.
  const going = open === null && typed !== null && /\s/u.test(typed.open.query);
  const shownFor = place === null || going ? open : typed;
  const drop = useMemo(
    () => (shownFor === null ? null : () => void laid.current({ insert: "" }, shownFor.open)),
    [shownFor],
  );
  return {
    open,
    keyDown: (e) => open !== null && picker.handleKeyDown(e),
    resume,
    leave,
    opens,
    drop,
    list: shownFor && (
      <TriggerPicks
        place={place}
        anchorRef={anchorRef}
        rows={rows}
        activeIndex={picker.activeIndex}
        onHover={picker.setActiveIndex}
        onPick={(row) => void pickRow(row)}
        createLabel={shownFor.trigger.createLabel}
        // D14: it closes and the text goes on being edited.
        onDismiss={() => setDismissed(shownFor.open.query)}
      />
    ),
  };
}
