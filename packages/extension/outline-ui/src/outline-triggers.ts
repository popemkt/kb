/**
 * The outline's triggers in a row's text (DESIGN-UI.md → Triggers in the
 * text), beside the `[[` every text has: `@` a date or a node, `#` a tag,
 * `>` a field, `/` a command. `#` and `>` are the Add tag and Add field
 * steps opened from the text, so they offer and write exactly what those
 * steps do; `@` is `[[`'s rows with the date its query names first, and
 * as a row's whole text it is Turn into reference…'s step; `/` is the node
 * menu (`slashTrigger`).
 */
import { SYSTEM_IDS, parseDateInput, parseDay, present } from "@kb/model";
import {
  browserHost,
  may,
  dateTarget,
  datesLead,
  focusIsFree,
  instanceAncestorIds,
  isProjectedRow,
  type LinkTarget,
  linkTargetOf,
  linkTo,
  type OpenTrigger,
  type PageWrites,
  type PaletteStep,
  type PickerRow,
  pickerRows,
  referenceCandidates,
  type SchemaIndex,
  selfAndAbove,
  type TextTrigger,
  textOr,
  type TriggerPick,
} from "@kb/ui-sdk";
import { longDateLabel, relativeDateLabel, todayLocal } from "./date-display";
import { outlineNodes, useOutlineStore } from "./outline.store";
import { addField, addTag, OUTLINE_STEPS } from "./outline-steps";
import { slashTrigger } from "./slash-trigger";
import { landInFieldsOf } from "./value-slot-nav";

/** How many rows a trigger's picker shows. */
const LIMIT = 12;

/** `opener` at the start of the text or after a space, and the query typed after it. */
function openedAfterSpace(opener: string, query: string) {
  const pattern = new RegExp(`(^|\\s)${opener}(${query})$`, "u");
  return (text: string, cursor: number) => {
    const match = pattern.exec(text.slice(0, cursor));
    if (match === null) return null;
    const start = match.index + (match[1] ?? "").length;
    return { start, end: cursor, query: match[2] ?? "" };
  };
}

/**
 * Where a palette step writes, read when picked. A conversion consumes the
 * source row in the same batch and moves focus when the batch lands.
 */
interface StepTarget<Result> {
  readonly nodeId: string;
  readonly conversion?: {
    /** The row is still the line that was picked from: another writer may have changed it since. */
    readonly stands: () => boolean;
    readonly remove: (writes: PageWrites) => Promise<boolean>;
    readonly land: (result: Result) => void;
    readonly refused: () => void;
  };
}

/** What was picked in a palette step opened from the text: a node, or a new one by `name`. */
interface StepPicked {
  readonly id: string;
  readonly creating: boolean;
  readonly name: string;
}

/** The write that commits `picked` in `step`, opened from the text of `row`, to the node `nodeId`. */
function stepCommit<Result>(
  step: PaletteStep<Result>,
  row: { readonly schema: SchemaIndex },
  nodeId: string,
  picked: StepPicked,
): (writes: PageWrites) => Promise<Result> {
  return (writes) =>
    step.commit({
      targetNodeId: nodeId,
      targetNodeIds: [nodeId],
      schema: row.schema,
      pickedId: picked.id,
      creating: picked.creating,
      name: picked.name,
      alternate: false,
      writes,
    });
}

/**
 * The pick of `picked` in `step`, opened from the text of `row`, to the
 * node `at` names. Where the row stays, the trigger goes from the text and
 * the step's commit is the pick's write, made with the text's as one write
 * (`TriggerPick`). A conversion consumes the row instead: the commit and
 * the row's removal are one write, and focus moves once it lands, or stays
 * on the line when it is refused.
 */
function stepPick<Result>(
  step: PaletteStep<Result | null>,
  row: { readonly schema: SchemaIndex },
  at: StepTarget<Result>,
  picked: StepPicked,
): TriggerPick {
  const commit = stepCommit(step, row, at.nodeId, picked);
  const conversion = at.conversion;
  if (conversion === undefined) return { insert: "", write: commit };
  return {
    consume: async () => {
      const landed = await browserHost().writes.together(async (writes) => {
        if (!conversion.stands()) return null;
        const result = await commit(writes);
        return result === null || !(await conversion.remove(writes)) ? null : result;
      });
      if (landed === null) conversion.refused();
      else conversion.land(landed);
    },
  };
}

/**
 * A palette step opened from the text of `row`: a pick commits to the node
 * `target` names (the row, unless it says otherwise), editing the trigger's
 * span or consuming the row (`stepPick`).
 */
function stepTrigger<Result>(
  id: string,
  step: PaletteStep<Result | null>,
  open: TextTrigger["open"],
  row: { readonly nodeId: string; readonly schema: SchemaIndex },
  target: (typed: { readonly query: string }) => StepTarget<Result> | null = () => ({
    nodeId: row.nodeId,
  }),
): TextTrigger {
  return {
    id,
    open,
    rows: (query, nodes) =>
      pickerRows(
        step.candidates({
          nodes,
          wireNodes: browserHost().graph.state().wireNodes,
          anchorId: row.nodeId,
          targetNodeIds: [row.nodeId],
        }),
        { query, canCreate: step.createLabel !== undefined, limit: step.limit ?? LIMIT },
      ),
    ...(step.createLabel === undefined ? {} : { createLabel: step.createLabel }),
    pick: (picked, typed) => {
      const at = target(typed);
      return at === null
        ? null
        : stepPick(step, row, at, {
            id: picked.id,
            creating: picked.kind === "create",
            name: typed.query.trim(),
          });
    },
  };
}

/** The id a date row carries: the date, after a prefix no node id has. */
const DATE_ROW = "@date:";

/** The date `query` names, read as a date field's slot reads it, as a row, when dates lead somewhere. */
function dateRow(query: string): PickerRow[] {
  const iso = datesLead() ? parseDateInput(query, todayLocal()) : null;
  const day = iso === null ? null : parseDay(iso);
  if (iso === null || day === null) return [];
  return [
    {
      kind: "item",
      id: `${DATE_ROW}${iso}`,
      label: longDateLabel(day),
      note: relativeDateLabel(day),
      disabled: false,
      matches: [],
      selected: false,
    },
  ];
}

/** Where `@` opens: its query may run to a few words ("next fri"), never past two spaces. */
const mentionAt = openedAfterSpace("@", "[^\\s@][^\\n@]{0,39}|");

/**
 * How many words a new node's name typed after `@` has at most. `@` is typed
 * in prose too, and Enter there ends the line: a longer query is a sentence
 * going on, which makes no node. After `[[` a name has as many as it likes.
 */
const MENTION_NAME_WORDS = 3;

/** Whether an `@` query reads as one: it runs to a few words, never past two spaces. */
const mentionQuery = (open: OpenTrigger | null): OpenTrigger | null =>
  open === null || /\s\s$/u.test(open.query) ? null : open;

/**
 * What `@` offers in the text of node `nodeId`: the date its query names,
 * then what `[[` offers, a new node by the query's name among it where it is
 * short (`MENTION_NAME_WORDS`), less the node, whose text holds the query,
 * and every node it sits under.
 */
function mentionRows(nodeId: string): TextTrigger["rows"] {
  return (query, nodes) => {
    const date = dateRow(query);
    const own = selfAndAbove(nodes, nodeId);
    const others = pickerRows(referenceCandidates(nodes, nodeId), {
      query,
      canCreate: query.trim().split(/\s+/u).length <= MENTION_NAME_WORDS,
      limit: LIMIT - date.length,
      leaveOut: (id) => own.has(id),
    });
    return [...date, ...others];
  };
}

/**
 * The node an `@` row links to: what `[[`'s row would, or the date's node
 * (its day, made if need be, through `ui.date-target`); null when the date
 * leads nowhere after all.
 */
async function mentioned(row: PickerRow): Promise<LinkTarget | null> {
  if (!row.id.startsWith(DATE_ROW) || row.kind !== "item") return linkTargetOf(row);
  const id = await dateTarget(row.id.slice(DATE_ROW.length));
  if (id === null) return null;
  return { id, label: textOr(outlineNodes().get(id)?.text.trim(), row.label) };
}

/**
 * `@` in the text of node `nodeId`, after other text: a reference to the
 * node or the date picked, as `[[` makes, in the text. Where the pick leads
 * nowhere, the text stays as typed.
 */
const mentionTrigger = (nodeId: string): TextTrigger => ({
  id: "mention",
  open: (text, cursor) => mentionQuery(mentionAt(text, cursor)),
  rows: mentionRows(nodeId),
  pick: async (row) => {
    const target = await mentioned(row);
    return target === null ? null : linkTo(target);
  },
});

/** Turn into reference…'s step, the outline's own (`outline.add-ref`). */
const turnIntoReference = present(
  OUTLINE_STEPS.find(({ id }) => id === "add-ref")?.value,
  "the outline's add-ref step",
);

/**
 * `@` as the whole text of row `row.nodeId`, drawn at `instanceKey`, the
 * caret at its end, where the row's text is its own (not a reference's):
 * what `@` offers, and a pick makes the row a reference to it, the write
 * Turn into reference… makes, with the text gone, as one write. The row is
 * then selected, not edited: its text is now the node it references, which
 * the caret should not walk into unasked.
 */
function referenceTrigger(
  row: { readonly nodeId: string; readonly textNodeId: string; readonly schema: SchemaIndex },
  instanceKey: string | undefined,
): TextTrigger {
  return {
    id: "reference",
    open: (text, cursor) => {
      const whole = /^@[^\n@]*$/u.test(text) && cursor === text.length;
      const open = whole && row.nodeId === row.textNodeId ? mentionAt(text, cursor) : null;
      return open?.start === 0 ? mentionQuery(open) : null;
    },
    rows: mentionRows(row.nodeId),
    pick: async (picked, typed) => {
      const target = await mentioned(picked);
      if (target === null) return null;
      // The text went on meanwhile, so the row is more than what it mentions.
      if (outlineNodes().get(row.nodeId)?.text !== `@${typed.query}`) return linkTo(target);
      const reference = stepCommit(turnIntoReference, row, row.nodeId, {
        id: target.id,
        creating: false,
        name: typed.query.trim(),
      });
      return {
        insert: "",
        write: async (writes) => {
          await target.make?.(writes);
          await reference(writes);
        },
        landed: () => browserHost().selectNode(row.nodeId, instanceKey),
      };
    },
  };
}

/**
 * The node row `nodeId`, drawn at `instanceKey`, is an empty line of: the
 * node it is drawn under, when that is its parent and the row holds nothing
 * but its text (no child, no field, no tag). Null when it is not one.
 */
function emptyLineOf(nodeId: string, instanceKey: string | undefined): string | null {
  const node = outlineNodes().get(nodeId);
  if (node === undefined || instanceKey === undefined || isProjectedRow(instanceKey)) return null;
  // The key ends with the row's own node: a reference row's is the reference, not its target.
  if (!instanceKey.endsWith(`/${nodeId}`)) return null;
  const above = instanceAncestorIds(instanceKey).at(-1) ?? null;
  const empty = node.children.length === 0 && Object.keys(node.props).length === 0;
  return empty && above !== null && above === node.parentId ? above : null;
}

/**
 * `>` on an empty line, as a field's name begins (Tana's): it and the name
 * are the row's whole text, the caret at its end. A pick makes the line a
 * field of the node it is under: the line goes, the field is added to that
 * node in the same write, and the caret lands in the field's value where
 * that node's fields are drawn.
 */
function fieldTrigger(
  row: { readonly nodeId: string; readonly schema: SchemaIndex },
  instanceKey: string | undefined,
): TextTrigger {
  const open: TextTrigger["open"] = (text, cursor) => {
    const match = /^>([^\s>][^\n]*|)$/u.exec(text);
    return match === null || cursor !== text.length || emptyLineOf(row.nodeId, instanceKey) === null
      ? null
      : { start: 0, end: cursor, query: match[1] ?? "" };
  };
  return stepTrigger("field", addField, open, row, (typed) => {
    const parent = emptyLineOf(row.nodeId, instanceKey);
    if (parent === null || instanceKey === undefined) return null;
    const text = `>${typed.query}`;
    const land = landInFieldsOf(instanceKey, parent);
    const { getPreviousVisibleInstance, getNextVisibleInstance } = useOutlineStore.getState();
    const beside = (getPreviousVisibleInstance(instanceKey) ?? getNextVisibleInstance(instanceKey))
      ?.instanceKey;
    /** The keyboard is still this line's, or where the line's going left it: the person went nowhere. */
    const mayLand = () => {
      const { activeInstanceKey, selectedInstanceKey } = useOutlineStore.getState();
      if (activeInstanceKey !== null) return activeInstanceKey === instanceKey;
      if (selectedInstanceKey !== null && selectedInstanceKey !== beside) return false;
      const focused = document.activeElement;
      const at = focused?.isConnected === true ? focused : null;
      return focusIsFree(at) || (at !== null && at.getAttribute("data-instance-key") === beside);
    };
    return {
      nodeId: parent,
      conversion: {
        stands: () =>
          emptyLineOf(row.nodeId, instanceKey) === parent &&
          outlineNodes().get(row.nodeId)?.text === text,
        remove: (writes) => writes.consumeDraft(row.nodeId),
        land: (fieldId) => {
          if (mayLand()) land(fieldId);
        },
        refused: () => {
          if (mayLand() && outlineNodes().get(row.nodeId)?.parentId === parent) {
            useOutlineStore.getState().activateNode(row.nodeId, text.length, instanceKey);
          }
        },
      },
    };
  });
}

/**
 * The outline's triggers for the text of the row whose node is `rowNodeId`,
 * its text node `nodeId`'s (`shownNodeId`: the row's own, or a reference's
 * target), drawn at `instanceKey`, beside every text's `[[`. The first that
 * opens is the one open, so `@` as the whole text is a reference row's
 * before it is a mention.
 */
export function outlineTriggers(
  rowNodeId: string,
  nodeId: string,
  instanceKey: string | undefined,
  schema: SchemaIndex,
): readonly TextTrigger[] {
  const row = { nodeId, schema };
  return [
    ...(may({ kind: "value", id: rowNodeId, field: SYSTEM_IDS.refTargetField }, schema.get) === true
      ? [referenceTrigger({ nodeId: rowNodeId, textNodeId: nodeId, schema }, instanceKey)]
      : []),
    mentionTrigger(nodeId),
    ...(may({ kind: "addTag", id: nodeId }, schema.get) === true
      ? [stepTrigger("tag", addTag, openedAfterSpace("#", "[^\\s#]*"), row)]
      : []),
    ...(may({ kind: "addField", id: nodeId }, schema.get) === true
      ? [fieldTrigger(row, instanceKey)]
      : []),
    slashTrigger(
      { nodeId: rowNodeId, textNodeId: nodeId },
      instanceKey,
      openedAfterSpace("/", "[^\\s/]*"),
    ),
  ];
}
