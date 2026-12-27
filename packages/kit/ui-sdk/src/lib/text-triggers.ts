/**
 * Triggers in the text (DESIGN-UI.md → Triggers in the text): what typing
 * `[[` (and the outline's `@`, `#` and `>`) opens at the caret. Each trigger
 * says where it opens in the text, what it offers there, and what a pick
 * does; the text host runs them all with the one picker engine
 * (`lib/picker`, `usePickerKeys`) and the one list.
 */
import { Effect } from "effect";
import { freshId } from "@kb/model";
import { capturePlace } from "./capture-target";
import { formatRefToken, openRefQuery, REFERENCE_PICKS, referenceCandidates } from "./refs";
import { pickerRows, type PickerRow } from "./picker";
import { notePick } from "./picker-recency";
import type { NodeMap } from "./types";
import type { PageWrites } from "./page-writes";

/** A trigger typed at the caret: the span it covers in the text, and its query. */
export interface OpenTrigger {
  /** Where its opener starts. */
  readonly start: number;
  /** Where it ends: the caret it was read at. */
  readonly end: number;
  /** What was typed after the opener. */
  readonly query: string;
}

/**
 * A pick edits its span, or consumes what was typed in writes of its own.
 * An edit's text and its write are one write of the page's
 * (`PageWrites.together`), which the text host makes: one undo step.
 */
export type TriggerPick =
  | {
      readonly insert: string;
      /** A write made with the text's, as one write, through the writes it is handed. */
      readonly write?: (writes: PageWrites) => Promise<unknown>;
      /** What follows once that write has landed (where the caret goes). */
      readonly landed?: () => void;
    }
  | {
      /**
       * Owns what was typed for the trigger (the text it covers, or the
       * whole row), the writes the pick makes, and the focus after they land.
       */
      readonly consume: () => Promise<void>;
    };

export interface TextTrigger {
  readonly id: string;
  /** The trigger typed before `cursor` in `text`, if one is. */
  readonly open: (text: string, cursor: number) => OpenTrigger | null;
  /** What it offers for `query`, given the row and the node whose text it shows when known. */
  readonly rows: (
    query: string,
    nodes: NodeMap,
    nodeId?: string,
    textNodeId?: string,
  ) => PickerRow[];
  /** How a row that makes a new node by the query's name reads ("Create tag “x”"). */
  readonly createLabel?: (name: string) => string;
  /** A row picked (by Enter, Tab or a click). */
  readonly pick: (
    row: PickerRow,
    open: OpenTrigger,
  ) => TriggerPick | null | Promise<TriggerPick | null>;
}

/** How many rows the text's pickers show. */
const ROW_LIMIT = 12;

/** The node a picked row links to, and the write that makes it, for a new one. */
export interface LinkTarget {
  readonly id: string;
  readonly label: string;
  readonly make?: (writes: PageWrites) => Promise<unknown>;
}

/**
 * The node `row` links to: the one it offers, or, for the create row, a new
 * one by its name, made where captures go. Where that is is asked here,
 * before anything is written: the server may have to answer it, and the
 * person may type on meanwhile. Null when nothing answered.
 */
export async function linkTargetOf(row: PickerRow): Promise<LinkTarget | null> {
  if (row.kind === "item") return { id: row.id, label: row.label };
  const place = await capturePlace();
  if (place === null) return null;
  const id = Effect.runSync(freshId);
  const { name } = row;
  return { id, label: name, make: (writes) => writes.addChildNode(place.parent, name, id) };
}

/** The pick that puts a reference to `target` in the text, made first when it is new. */
export function linkTo({ id, label, make }: LinkTarget): TriggerPick {
  notePick(REFERENCE_PICKS, id);
  return { insert: formatRefToken(id, label), ...(make === undefined ? {} : { write: make }) };
}

/**
 * `[[`: a reference to another node, or to a new one named by the query. A
 * pick inserts `[[id|label]]`.
 */
export const refTrigger: TextTrigger = {
  id: "ref",
  open: (text, cursor) => {
    const open = openRefQuery(text, cursor);
    return open === null ? null : { start: open.start, end: cursor, query: open.query };
  },
  rows: (query, nodes, nodeId, textNodeId) =>
    pickerRows(referenceCandidates(nodes, nodeId ?? null), {
      query,
      canCreate: true,
      limit: ROW_LIMIT,
      leaveOut: (id) => id === nodeId || id === textNodeId,
    }),
  pick: async (row) => {
    const target = await linkTargetOf(row);
    return target === null ? null : linkTo(target);
  },
};

/** The first trigger open at `cursor` in `text`, and where. */
export function openTriggerAt(
  triggers: readonly TextTrigger[],
  text: string,
  cursor: number,
): { readonly trigger: TextTrigger; readonly open: OpenTrigger } | null {
  for (const trigger of triggers) {
    const open = trigger.open(text, cursor);
    if (open !== null) return { trigger, open };
  }
  return null;
}
