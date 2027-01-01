import { BUNDLED_RULES, pageActions } from "@kb/bundled";
/**
 * Mutation action layer — optimistic local tx → POST /api/action.
 */
import { ASSET_MAX_BYTES, personWriteRefusal } from "@kb/operations";
import { ulid } from "ulid";
import { z } from "zod";
import * as kit from "@kb/ui-sdk";
import * as viewSpecs from "@kb/views";
import type { FrameViewKey, SortSpec, ViewConfig, ViewFilter } from "@kb/views";
import type { FieldType, KbNode, StoreTx, Writable } from "@kb/model";
import {
  oneWrite,
  runOptimistic,
  type RunOptimisticResult,
  writeHere,
  type WriteHow,
} from "@/actions/optimistic";
import {
  frameSettingEdit,
  frameViewIs,
  planAddChild,
  planAddFieldTargetTag,
  planAddMatching,
  planAddRootNode,
  planAddTag,
  planAddTagField,
  placeBack,
  planConsumeDraft,
  planDefineField,
  planDefineTag,
  planDelete,
  planEditFrameView,
  planIndent,
  planInitializeProp,
  planInsertSibling,
  planMade,
  planMakeDefaultView,
  planMergeInto,
  planMergeWithPrevious,
  planMove,
  planMoveNodes,
  planMoveToGroup,
  planNewQueryNode,
  planOutdent,
  planProposeView,
  planRemoveFieldTargetTag,
  planRemoveTag,
  planRemoveTagField,
  planReplaceField,
  planRestore,
  planSetFieldTargetQuery,
  planSetFieldType,
  planSetProp,
  planSetTagColor,
  planSplit,
  planToggleChecks,
  planTogglePins,
  planUnsetProp,
  wayFrom,
  pruneRow,
  planUpdateText,
  type BlockStays,
  type Brought,
  type FrameViewEdit,
  type PlannedMutation,
} from "@/actions/plan";
import {
  type DocumentWrite,
  type EditShowing,
  type HeldBySplit,
  type HeldFromStart,
  type MatchingAdd,
  type PageWrites,
  type PropValue,
  type RefCreation,
  type RowWay,
  browserHost,
  toast,
  wordsOf,
  WORKSPACE_ROOT_ID,
  capturePlace,
  failureText,
  isSpent,
  personRefusal,
  refusalNames,
} from "@kb/ui-sdk";

/** `asset.upload` answers with the repo-relative path it stored the bytes at. */
const AssetUploadOutputSchema = z.object({ path: z.string() });
/** What `node.addTree` answers that a write reads (`AddedTree`). */
const AddedTreeSchema = z.object({
  ids: z.array(z.string()),
  text: z.array(z.object({ kind: z.enum(["tag", "field", "ref"]), text: z.string() })).default([]),
});

/** A size in whole megabytes, as a toast says it. */
const mb = (bytes: number) => `${Math.round(bytes / (1024 * 1024))} MB`;

import { restoreInvocations } from "@/actions/restore";
import type { HistoryDirection } from "@/lib/history-action";
import type { ActionReceipt, ActionRequest, WireNode } from "@kb/contracts";
import { contextualTargetOf, isEmptyRow, judgedWrite, typeRefsOf, SYSTEM_IDS } from "@kb/model";
import {
  type HistoryStep,
  editHistory,
  historyFor,
  shownNodes,
  standing,
  type UndoEntry,
  useGraphStore,
} from "@/stores/graph.store"; // GAP [[01M1RXMRB7AZB7DPFR6XBPBKQ9]]
import { pageRows } from "@/stores/page"; // GAP [[01M1RXMRB7AZB7DPFR6XBPBKQ9]]
import { pageEditor, placeNow } from "@/stores/page-editor"; // GAP [[01M1RXMRB7AZB7DPFR6XBPBKQ9]]
import { documentUpdate, onTheirs, sawDocument } from "@/session/document-write";
import { invoke, type Invoked, type LocalCommitChange, sayRefused } from "@/session/runtime";

/** The page's editor's state now: where a write lands the caret. */
const editor = () => pageEditor().getState();

/** What a person is told when a block of rows stays where it is, by why (`BlockStays`). */
const BLOCK_STAYS: Readonly<Record<BlockStays["stays"], string>> = {
  "not-a-run": "Only rows next to each other under one parent move together",
  "no-row-above": "The first row has no row above it to move under",
  "no-parent": "Top-level rows have no parent to move out of",
};

/**
 * Say why a block of several rows was not moved. A row on its own that
 * cannot move (the first row, a root) is left without a word, as it always
 * was.
 */
function toldWhyItStays(ids: readonly string[], why: BlockStays): void {
  if (ids.length > 1) toast(BLOCK_STAYS[why.stays]);
}

function wire(): WireNode[] {
  return useGraphStore.getState().wireNodes;
}

/**
 * Whether the commit's own rule (`personWriteRefusal`) takes `tx`, asked
 * before a gesture whose earlier step would stay written if this, its
 * last, were refused: a view node is minted before its frame names it, and
 * an upload is made before the text that names it. Refused, it says why, as
 * the commit would. The same rule asked earlier, not a second one. A
 * gesture that is one write (a merge, `node.merge`) is one action instead,
 * and the commit decides it whole.
 */
function landsAhead(tx: StoreTx): boolean {
  const { index } = useGraphStore.getState();
  const refused =
    index === null ? null : personWriteRefusal(judgedWrite(tx, index.stored), index, BUNDLED_RULES);
  if (refused !== null)
    toast(
      "message" in refused ? failureText(refused) : personRefusal(refused, refusalNames(index)),
    );
  return refused === null;
}

/** The node as the page's index holds it: what a write ahead is asked of. */
function indexed(id: string): KbNode | undefined {
  return useGraphStore.getState().index?.getNode(id);
}

/**
 * The actions that take `commits` back when `press` is pressed, `drafts`
 * naming rows whose text the write consumed and the text each goes back to
 * instead.
 */
function inverseOf(
  commits: readonly LocalCommitChange[],
  press: HistoryDirection,
  {
    drafts,
    pruned,
  }: {
    drafts?: ReadonlyMap<string, string> | undefined;
    pruned?: ReadonlyMap<string, WireNode> | undefined;
  } = {},
): ActionRequest[] {
  return commits.toReversed().flatMap(({ before, after }) => {
    const restored =
      drafts === undefined
        ? before
        : before.map((node) => {
            const text = drafts.get(node.id);
            return text === undefined ? node : { ...node, text };
          });
    return restoreInvocations(after, restored, press, pruned);
  });
}

/**
 * A gesture being made (`together`): the actions the writes made through its
 * handle planned, in order, sent as one write when it ends. Once it has
 * ended (`closed`), a write made through its handle is a write of its own.
 */
interface Gesture {
  actions: ActionRequest[];
  /** Two writes of one gesture that file in one place bring it back once. */
  first: Map<string, Brought>;
  undoText: Map<string, string>;
  completion?: PlannedMutation["completion"];
  closed: boolean;
}

/**
 * The node whose text is being edited (a contextual reference's is its
 * target's), or null: the one row whose typing is not in the page's history yet.
 */
function editedText(): string | null {
  const { activeNodeId } = editor();
  if (activeNodeId === null) return null;
  return contextualTargetOf(indexed(activeNodeId)) ?? activeNodeId;
}

/** What became of what a step would change, by the refusals that say it is no longer as the step left it. */
const CHANGED = "what it changed has been changed since.";
const SINCE: ReadonlyMap<string, string> = new Map([
  ["conflict", CHANGED],
  ["not_found", "what it changed is gone."],
  ["invalid_input", CHANGED],
  ["ambiguous", CHANGED],
  ["invalid_move", CHANGED],
]);

/** The history step being taken. The next waits for it: it may be the way back of the same write. */
let stepping: Promise<unknown> = Promise.resolve();

/**
 * Take back (`undo`) or make again (`redo`) the last thing done on the page:
 * the last write in its history, or what was typed since in the row being
 * edited, which that row has taken back itself before it asks.
 */
function stepHistory(direction: HistoryDirection): Promise<boolean> {
  const { beginStep, joinTyping, typedLast } = useGraphStore.getState();
  const edited = editedText();
  if (!inEdit()) joinTyping(direction === "undo" && typedLast(edited) ? null : edited);
  const asked = beginStep(direction);
  if (asked === null) return Promise.resolve(false);
  const edit = useGraphStore.getState().edit;
  const since = (asked.entry ?? asked.again[0])?.shown?.by.mark();
  const step = stepping.then(
    () => edit === useGraphStore.getState().edit && takeStep(direction, asked, since),
  );
  stepping = step.catch(() => undefined);
  return step;
}

/** A restored parent starts collapsed. Reveal its children as an indent does. */
function revealRestoredChildren({ pruned }: UndoEntry): void {
  if (pruned === undefined) return;
  for (const id of pruned.keys()) {
    const child = indexed(id)?.children[0];
    if (child !== undefined) editor().expandAncestors(child);
  }
}

/** Once the server has taken `step`, pressed at `since`, its editor may show what it was made in. */
async function showAgain(
  { shown }: UndoEntry,
  since: number | undefined,
  { confirmed = Promise.resolve(true) }: RunOptimisticResult,
): Promise<void> {
  if (shown === undefined || since === undefined) return;
  if (await confirmed) shown.by.show(shown.at, since);
}

/**
 * Write the inverse of the first of the press's steps that can be taken,
 * through the same actions. What that wrote is what the way back takes back,
 * so nothing done to the graph in between is lost by it: a row added under a
 * new row goes with it and comes back with it.
 *
 * A step refused, here or by the server later, says so in the person's words
 * and goes back to its place in the history, to be tried again
 * (`UndoEntry.refused`): it neither is lost nor keeps what is older from being
 * taken. A press that goes on past it says no word of it, and one that finds
 * nothing older to take says the words again.
 */
async function takeStep(
  direction: HistoryDirection,
  asked: HistoryStep,
  since: number | undefined,
): Promise<boolean> {
  const { beginStep, stepOver, stepBack } = useGraphStore.getState();
  const { entry, again, found } = asked;
  // Since the press, one before it settled a step this one was to try first and
  // gave its own back to the history, or the server refused the write this one
  // was to take back: what it is to take is looked for again.
  const settled = again.some((step) => step.refused !== "now" || isSpent(step));
  if (settled || (entry !== null && isSpent(entry))) {
    if (entry !== null) stepBack(direction, entry, found);
    const left = beginStep(direction);
    return left === null ? false : takeStep(direction, left, since);
  }
  const unsaid: string[] = [];
  for (const step of entry === null ? again : [...again, entry]) {
    // The press whose way back this is came to nothing while this one waited.
    if (step === entry && step.refused !== undefined) continue;
    const { inverse } = step;
    let back = inverse;
    /** Taken again or back since, or its write refused: that write says what became of it. */
    const passed = () => step.inverse !== back;
    // oxlint-disable-next-line eslint/no-await-in-loop -- one step is taken: the next is tried only when this one is refused
    const result = await runOptimistic({ actions: [...inverse], history: direction }, (failure) => {
      const said = `Could not ${direction}: ${SINCE.get(failure.code) ?? failureText(failure)}`;
      if (passed()) return null;
      if (step.refused === undefined) return said;
      unsaid.push(said);
      return null;
    });
    if (!result.ok) {
      step.refused = "now";
      if (step === entry) stepBack(direction, step, found);
      continue;
    }
    back = inverseOf(result.commits ?? [], direction === "undo" ? "redo" : "undo", {
      pruned: step.pruned,
    });
    step.inverse = back;
    step.refused = undefined;
    if (direction === "undo") revealRestoredChildren(step);
    if (step !== entry) {
      stepOver(direction, step);
      if (entry !== null) stepBack(direction, entry, found);
    }
    void showAgain(step, since, result);
    void result.confirmed?.then((taken) => {
      if (taken || passed()) return;
      step.inverse = inverse;
      step.refused = "later";
      stepBack(direction, step, found);
    });
    return true;
  }
  const [why] = unsaid;
  if (entry === null && why !== undefined) toast(why);
  return false;
}

/**
 * Run `plan` as one write and record it as one undo step: what each write
 * answered, when all succeeded. Made in an open gesture (`together`), add
 * its actions to the gesture's instead, and answer that it was taken.
 */
async function runPlanIn(
  gesture: Gesture | null,
  plan: PlannedMutation,
  { edit, shown }: Pick<UndoEntry, "edit" | "shown">,
): Promise<RunOptimisticResult> {
  if (gesture !== null && !gesture.closed) {
    gesture.actions.push(...plan.actions);
    for (const [id, brought] of plan.first ?? []) gesture.first.set(id, brought);
    for (const [id, text] of plan.undoText ?? []) gesture.undoText.set(id, text);
    if (plan.completion !== undefined) gesture.completion = plan.completion;
    return { ok: true };
  }
  const from = placeNow();
  const result = await runOptimistic(plan);
  if (!result.ok) return result;
  const inverse = inverseOf(result.commits ?? [], "undo", { drafts: plan.undoText });
  if (plan.completion === "confirmed" && (await result.confirmed) !== true) return { ok: false };
  const { focusId, focusCursor = 0, focusInstanceKey } = result;
  // Before it opens: a view that pages its rows draws a row made wherever it falls.
  for (const [id, made] of plan.made ?? []) editor().markTransient(id, made);
  const to =
    focusId === undefined
      ? undefined
      : { nodeId: focusId, instanceKey: focusInstanceKey, at: focusCursor };
  if (inverse.length > 0) {
    const { recordUndo, dropUndo } = useGraphStore.getState();
    const entry: UndoEntry = { inverse, from, to, edit, shown };
    recordUndo(entry);
    // A write the server refuses, now or once it is back, is no step.
    void result.confirmed?.then((taken) => {
      if (!taken) dropUndo(entry);
    });
  }
  // Opening the new row can prune the one just left. Its step must already exist.
  if (focusId !== undefined) editor().activateNode(focusId, focusCursor, focusInstanceKey);
  return result;
}

/**
 * Write `edit` to the frame view node a frame is shown through, making one (filed in the
 * Views list) when the frame names none (`planEditFrameView`).
 */
async function editFrameViewIn(
  applyPlan: (plan: PlannedMutation | null) => Promise<boolean>,
  frameId: string,
  edit: FrameViewEdit,
): Promise<void> {
  const newViewId = ulid();
  const { frame: shown, schema, views } = frameRead(frameId);
  const shownIn = kit.frameViewOf(shown, schema, views)?.key.option ?? null;
  const plan = planEditFrameView(wire(), frameId, edit, shownIn, newViewId);
  if (plan === null) return;
  // A frame that names no view node gets one, then names it: ask the naming
  // first, so a refused one leaves no view node behind.
  const frame = indexed(frameId);
  if (plan.actions.length > 1 && frame !== undefined) {
    const props = {
      ...frame.props,
      [SYSTEM_IDS.viewsField]: [{ t: "ref" as const, v: newViewId }],
    };
    if (!landsAhead({ upserts: [{ ...frame, props }], deletes: [] })) return;
  }
  await applyPlan(plan);
}

/** What the kit reads a frame's view and settings from: the frame, the schema, and the frame views provided. */
// GAP [[01MANJR4CVWBVVKNJYVWN033F3]] `kit` and `viewSpecs` are imported whole: by name, the cohesion ledger counts groups it may not add
function frameRead(frameId: string) {
  return {
    frame: shownNodes().get(frameId),
    schema: kit.schemaOf(useGraphStore.getState()),
    views: kit.providedFrameViews().map(({ key }) => key),
  };
}

/** The settings a frame is shown with now. */
function frameConfig(frameId: string): ViewConfig {
  const { frame, schema, views } = frameRead(frameId);
  return kit.frameConfigOf(frame, schema, views);
}

/** A write the page has made. */
interface Made extends Invoked {
  readonly receipt: Extract<ActionReceipt, { status: "succeeded" }>;
}

/** Make `action` here, or say why it is refused (`sayRefused`). */
async function madeHere(action: ActionRequest, how: WriteHow = {}): Promise<Made | null> {
  const made = await writeHere(action, how);
  const { receipt } = made;
  if (receipt.status === "succeeded") return { ...made, receipt };
  sayRefused(receipt, action.input);
  return null;
}

interface WriteScope {
  readonly edit: symbol | undefined;
  readonly showing: EditShowing | undefined;
  /** What the editor these writes are lent to shows now. */
  readonly shownNow: () => UndoEntry["shown"];
  readonly inGesture: () => boolean;
  readonly runPlan: (
    plan: PlannedMutation,
    shown?: UndoEntry["shown"],
  ) => Promise<RunOptimisticResult>;
  readonly applyPlan: (plan: PlannedMutation | null) => Promise<boolean>;
  readonly editFrameView: (frameId: string, edit: FrameViewEdit) => Promise<void>;
  readonly writes: () => PageWrites;
}

function textAndCreateWrites({ applyPlan, writes }: WriteScope) {
  return {
    async updateNodeContent(id: string, content: string): Promise<void> {
      const store = useGraphStore.getState();
      const held = store.wireNodes.find((node) => node.id === id);
      if (held === undefined) return;

      // GAP [[01M7Z8689FDT3YBPAQ74RB9VQ2]] The replica may hold newer text than the focused editor shows.
      const plan = planUpdateText(id, content);
      const action = plan.actions[0];
      if (action === undefined) return;
      // Each keystroke commits here; the lane pushes the last of a pause, in
      // its place among this tab's writes (`invokeCoalesced`).
      if ((await madeHere(action, { run: `text:${id}` })) === null) return;
      // The history as it was when the key was pressed: Enter's write may have joined it since.
      const mark = standing(store.undoStack).findLast((entry) => entry.edit === undefined) ?? null;
      store.recordTyping({ nodeId: id, mark, before: held.text, after: content });
    },

    async writeDocument({ also, ...write }: DocumentWrite): Promise<boolean> {
      const own = documentUpdate(write);
      const node = indexed(write.nodeId);
      // Made from what its editor last read, which the page may not show any more: judged here too.
      const seen = node === undefined ? undefined : sawDocument(node, write);
      const how = { again: onTheirs(write), saves: "Document" } as const;
      if (also === undefined) {
        const run = `document:${write.nodeId}:${write.fieldId}`;
        return (await madeHere({ ...own, seen }, { ...how, run })) !== null;
      }
      const { nodeId: id, set: setProps, unset: unsetProps } = also;
      const beside = { id: "node.update", input: { id, setProps, unsetProps } };
      const [both = own] = oneWrite([own, beside]);
      return (await madeHere({ ...both, seen }, how)) !== null;
    },

    setNodeText(id: string, text: string, expectedText?: string): Promise<boolean> {
      if (!useGraphStore.getState().wireNodes.some((node) => node.id === id)) {
        return Promise.resolve(false);
      }
      return applyPlan(planUpdateText(id, text, expectedText));
    },

    async captureNode(text: string, newId?: string): Promise<boolean> {
      const place = await capturePlace();
      return place !== null && writes().addChildNode(place.parent, text, newId);
    },

    async addChildNode(parentId: string | null, text: string, newId?: string): Promise<boolean> {
      const id = newId ?? ulid();
      return applyPlan(
        parentId === null ? planAddRootNode(text, id) : planAddChild(wire(), parentId, id, text),
      );
    },

    async createEmptyNode(
      parentId: string,
      afterSiblingId: string | null,
      held?: HeldFromStart,
    ): Promise<string | null> {
      const id = ulid();
      const planned =
        afterSiblingId !== null
          ? // Directly below it in its group, a top-level row's included.
            planInsertSibling(wire(), afterSiblingId, "after", id, held)
          : parentId === WORKSPACE_ROOT_ID
            ? planAddRootNode("", id, held)
            : planAddChild(wire(), parentId, id, "", held);
      return (await applyPlan(planMade(planned, id))) ? id : null;
    },

    async addMatchingNode(add: MatchingAdd): Promise<string | null> {
      const id = ulid();
      return (await applyPlan(planAddMatching(id, add))) ? id : null;
    },

    async createEmptyNodeBefore(beforeId: string, held?: HeldFromStart): Promise<string | null> {
      const id = ulid();
      // Directly above it in its group, a top-level row's included.
      const planned = planInsertSibling(wire(), beforeId, "before", id, held);
      return (await applyPlan(planMade(planned, id))) ? id : null;
    },
  };
}

function schemaWrites({ applyPlan }: WriteScope) {
  return {
    async addTagField(tagId: string, fieldId: string): Promise<void> {
      await applyPlan(planAddTagField(wire(), tagId, fieldId));
    },

    async removeTagField(tagId: string, fieldId: string): Promise<void> {
      await applyPlan(planRemoveTagField(wire(), tagId, fieldId));
    },

    async setTagColor(tagId: string, color: string | null): Promise<void> {
      await applyPlan(planSetTagColor(wire(), tagId, color));
    },

    async setFieldType(fieldId: string, fieldType: FieldType): Promise<void> {
      await applyPlan(planSetFieldType(wire(), fieldId, fieldType));
    },

    async addFieldTargetTag(fieldId: string, tagId: string): Promise<void> {
      await applyPlan(planAddFieldTargetTag(wire(), fieldId, tagId));
    },

    async removeFieldTargetTag(fieldId: string, tagId: string): Promise<void> {
      await applyPlan(planRemoveFieldTargetTag(wire(), fieldId, tagId));
    },

    async setFieldTargetQuery(fieldId: string, edn: string | null): Promise<void> {
      await applyPlan(planSetFieldTargetQuery(wire(), fieldId, edn));
    },

    async addTag(nodeId: string, tagId: string): Promise<void> {
      await applyPlan(planAddTag(wire(), nodeId, tagId));
    },

    async removeTag(nodeId: string, tagId: string): Promise<void> {
      await applyPlan(planRemoveTag(wire(), nodeId, tagId));
    },

    async defineField(name: string): Promise<string | null> {
      const newId = ulid();
      const ok = await applyPlan(planDefineField(name, newId));
      return ok ? newId : null;
    },

    async makeSupertag(nodeId: string): Promise<boolean> {
      const node = wire().find((n) => n.id === nodeId);
      if (typeRefsOf(node).includes(SYSTEM_IDS.tag)) return true;
      return applyPlan(planAddTag(wire(), nodeId, SYSTEM_IDS.tag));
    },

    async defineTag(name: string, parents?: readonly string[]): Promise<string | null> {
      const newId = ulid();
      const ok = await applyPlan(planDefineTag(name, newId, parents));
      return ok ? newId : null;
    },
  };
}

function treeStructureWrites({ inGesture, applyPlan }: WriteScope) {
  return {
    async splitNode(
      id: string,
      cursor: number | "end",
      instanceKey?: string,
      held?: HeldBySplit,
    ): Promise<string | null> {
      // An open row splits into its first child, as Tana does: open where it
      // is drawn, the row being edited when no instance is named.
      const page = pageEditor().getState();
      const row = instanceKey ?? (page.activeNodeId === id ? page.activeInstanceKey : null);
      const open = row === null ? pageRows().get(id)?.collapsed === false : page.isOpen(row);
      const newId = ulid();
      const planned = planSplit(wire(), id, cursor, newId, { open, instanceKey, held });
      return (await applyPlan(planned)) ? newId : null;
    },

    async deleteNode(
      id: Parameters<PageWrites["deleteNode"]>[0],
      caret?: Parameters<PageWrites["deleteNode"]>[1],
      madeWith?: Parameters<PageWrites["deleteNode"]>[2],
    ): Promise<boolean> {
      return applyPlan({
        ...planDelete(id, madeWith && { props: madeWith }),
        focusId: caret?.nodeId,
        focusCursor: caret?.at,
        focusInstanceKey: caret?.instanceKey,
      });
    },

    restoreNode: (id: string, to?: string | null): Promise<boolean> =>
      applyPlan(planRestore(id, to)),

    readyPlace: async (id: string): Promise<boolean> =>
      (await runOptimistic({ first: placeBack(wire(), id), actions: [] })).ok,

    consumeDraft: (id: string): Promise<boolean> => applyPlan(planConsumeDraft(wire(), id)),

    async mergeNextIntoThis(thisId: string, nextId: string): Promise<void> {
      const plan = planMergeInto(wire(), nextId, thisId);
      if (!plan) return;
      await applyPlan(plan);
    },

    async mergeWithPrevious(id: string, previousId: string | null = null): Promise<void> {
      let plan: PlannedMutation | null = null;
      if (previousId !== null && previousId !== id) plan = planMergeInto(wire(), id, previousId);
      if (!plan) plan = planMergeWithPrevious(wire(), id);
      await applyPlan(plan);
    },

    async indentNodes(ids: readonly string[], cursor?: number): Promise<void> {
      const plan = planIndent(wire(), ids);
      if ("stays" in plan) {
        toldWhyItStays(ids, plan);
        return;
      }
      if (!(await applyPlan(plan)) || inGesture()) return;
      const [head] = ids;
      if (head === undefined) return;
      // D05: reveal the new parent chain before caret restore so the row is
      // guaranteed visible; the activation re-places the caret post-remount.
      editor().expandAncestors(head);
      // A row's own indent edits it where the page is being edited, under its
      // new parent; a block's leaves its selection to its caller.
      if (ids.length === 1) editor().activateNode(head, cursor ?? 0);
    },

    async outdentNodes(ids: readonly string[], cursor?: number): Promise<void> {
      const plan = planOutdent(wire(), ids);
      if ("stays" in plan) {
        toldWhyItStays(ids, plan);
        return;
      }
      if (!(await applyPlan(plan)) || inGesture()) return;
      const [head] = ids;
      if (head !== undefined && ids.length === 1) editor().activateNode(head, cursor ?? 0);
    },

    mayMove(id: string, way: RowWay): boolean {
      const { rules, schema } = browserHost();
      const rows = schema();
      const nodeOf = rows.get;
      const into = wayFrom(rows, id, way);
      if (into === undefined) return false;
      const from = nodeOf(id)?.parentId ?? null;
      if (rules.gesture({ kind: "move", id, parentId: from }, nodeOf) !== null) return false;
      const parent = into === null ? undefined : nodeOf(into);
      if (parent === undefined) return true;
      const change = {
        upserts: [{ ...parent, children: [...parent.children, id] }],
        removes: [],
      };
      return rules.gesture({ kind: "change", id: parent.id, change }, nodeOf) === null;
    },

    async moveNodesUp(ids: readonly string[]): Promise<void> {
      await applyPlan(planMove(wire(), ids, "up"));
    },

    async moveNodesDown(ids: readonly string[]): Promise<void> {
      await applyPlan(planMove(wire(), ids, "down"));
    },

    async moveNodes(
      ids: Parameters<PageWrites["moveNodes"]>[0],
      place: Parameters<PageWrites["moveNodes"]>[1],
      leaveReferences = false,
    ): ReturnType<PageWrites["moveNodes"]> {
      const references = leaveReferences ? ids.map(() => ulid()) : [];
      const plan = planMoveNodes(wire(), ids, place, references);
      if (plan === null || !(await applyPlan(plan))) return null;
      return { references };
    },
  };
}

function gestureAndPropWrites(scope: WriteScope) {
  const { edit, showing, shownNow, inGesture, runPlan, applyPlan, writes } = scope;
  return {
    async together<T>(made: (writes: PageWrites) => Promise<T>): Promise<T | null> {
      // A gesture inside another is part of it.
      if (inGesture()) return made(writes());
      // Only the writes made through this gesture's own handle join it: an
      // edit made elsewhere in the tab meanwhile is a write of its own.
      const open: Gesture = {
        actions: [],
        first: new Map(),
        undoText: new Map(),
        closed: false,
      };
      const shown = shownNow();
      let result: T;
      try {
        result = await made(writesIn(open, edit, showing));
      } finally {
        open.closed = true;
      }
      if (open.actions.length + open.first.size > 0 && !(await runPlan(open, shown)).ok)
        return null;
      return result;
    },

    async proposeView(
      proposal: Parameters<PageWrites["proposeView"]>[0],
    ): ReturnType<PageWrites["proposeView"]> {
      const id = ulid();
      const written = await runPlan(planProposeView(proposal, id));
      return written.ok ? { id } : { refused: written.refused ?? "view.propose was refused" };
    },

    history: () => {
      const store = useGraphStore.getState();
      if (!inEdit()) store.joinTyping(editedText());
      const { undoStack, redoStack } = historyFor(store.edit);
      return { undo: standing(undoStack), redo: standing(redoStack) };
    },

    undo: () => stepHistory("undo"),
    redo: () => stepHistory("redo"),

    async updateProp(
      nodeId: string,
      fieldId: string,
      value: PropValue,
      oldValue?: PropValue,
    ): Promise<void> {
      await applyPlan(planSetProp(wire(), nodeId, fieldId, value, oldValue));
    },

    async removeProp(nodeId: string, fieldId: string, value?: PropValue): Promise<void> {
      await applyPlan(planUnsetProp(wire(), nodeId, fieldId, value));
    },

    async initializeProp(
      nodeId: Parameters<PageWrites["initializeProp"]>[0],
      fieldId: Parameters<PageWrites["initializeProp"]>[1],
      value: Parameters<PageWrites["initializeProp"]>[2],
    ): Promise<void> {
      await applyPlan(planInitializeProp(wire(), nodeId, fieldId, value));
    },

    async createRefTarget(creation: RefCreation, name: string): Promise<string | null> {
      const id = ulid();
      if (creation.kind === "child") {
        return (await writes().addChildNode(creation.parentId, name, id)) ? id : null;
      }
      if (!(await writes().captureNode(name, id))) return null;
      if (creation.kind === "tagged") await writes().addTag(id, creation.tagId);
      return id;
    },

    togglePins(nodeIds: readonly string[]): Promise<boolean> {
      return applyPlan(planTogglePins(wire(), nodeIds, ulid));
    },

    async toggleChecks(nodeIds: readonly string[]): Promise<boolean> {
      const plan = planToggleChecks(wire(), nodeIds);
      // No row here has a box: the box is opt-in and off by default
      // (DESIGN-UI.md → A tag's box), so the gesture does nothing visible.
      return plan === null ? false : applyPlan(plan);
    },
  };
}

/** The blank row being taken away. */
let pruning: Promise<unknown> = Promise.resolve();

/**
 * Leaving an empty row completes the last edit. A paste names the step it
 * completes because it waits for the server before dropping the old row.
 * Undo restores the row first, so every older action sees its original tree.
 */
export function dropEmptyRow(
  id: string,
  madeWith: HeldFromStart["props"],
  paste?: UndoEntry,
): Promise<void> {
  const store = useGraphStore.getState();
  const row = store.wireNodes.find((node) => node.id === id);
  const made = { props: madeWith };
  if (row === undefined || !isEmptyRow(row, made)) return Promise.resolve();
  if (paste !== undefined && !store.undoStack.includes(paste)) return Promise.resolve();
  if (paste === undefined) store.joinTyping(null);
  const { undoStack, redoStack } = useGraphStore.getState();
  const steps = paste === undefined ? undoStack.filter((entry) => !isSpent(entry)) : [paste];
  // Leaving a blank restored by Undo starts a new edit. A press made
  // immediately afterwards waits for the local deletion, never the network.
  if (paste === undefined && redoStack.length > 0) useGraphStore.setState({ redoStack: [] });
  // After the one before it: that may hand this row's step what holds them both.
  const local = pruning.then(() =>
    prune(
      row,
      made,
      steps.filter((entry) => !isSpent(entry)),
    ),
  );
  pruning = local.catch(() => undefined);
  stepping = Promise.all([stepping, local]).catch(() => undefined);
  return local;
}

/** The row a history action deletes, and what the page made it with. */
const RowDeletedSchema = z.object({
  id: z.literal("node.delete"),
  input: z.object({ id: z.string(), made: z.custom<Pick<HeldFromStart, "props">>() }),
});

/**
 * What takes back the nodes `step` made to hold row `id`, when it made just
 * those and the row: none for a row in a page that was there. Null when the
 * step did anything else.
 */
function madeAround(step: UndoEntry | undefined, id: string): ActionRequest[] | null {
  const around: ActionRequest[] = [];
  let made = false;
  for (const action of step?.inverse ?? []) {
    const { data } = RowDeletedSchema.safeParse(action);
    if (data?.input.id === id) made = true;
    else if (data && indexed(data.input.id)?.children.includes(id) === true) around.push(action);
    else return null;
  }
  return made ? around : null;
}

/**
 * The next Enter can already have made a replacement of blank `id`. The
 * first blank then cancels its own creation (`prior`), and the new one
 * (`last`) inherits where the caret began and what was made to hold the two,
 * which this is. Null when no blank took its place.
 */
function replacedBlank(
  last: UndoEntry | undefined,
  prior: UndoEntry | undefined,
  id: string,
): ActionRequest[] | null {
  if (last?.from?.nodeId !== id || last.to === undefined) return null;
  return madeAround(last, last.to.nodeId) === null ? null : madeAround(prior, id);
}

/** The prunes that take `around` away with the row `id`, if nothing else is in any of them. */
function prunesWith(around: readonly ActionRequest[], id: string): ActionRequest[] {
  const prunes = around.flatMap((action) => {
    const { data } = RowDeletedSchema.safeParse(action);
    const node = data && indexed(data.input.id);
    if (!node) return [];
    const children = node.children.filter((child) => child !== id);
    return isEmptyRow({ ...node, children }, data.input.made)
      ? [pruneRow(node.id, data.input.made)]
      : [];
  });
  return prunes.length === around.length ? prunes : [];
}

async function prune(
  row: WireNode,
  made: Pick<HeldFromStart, "props">,
  steps: readonly UndoEntry[],
): Promise<void> {
  const { id } = row;
  const last = steps.at(-1);
  const prior = steps.at(-2);
  const replaced = replacedBlank(last, prior, id);
  const around = replaced ? null : madeAround(last, id);
  const alongside = prunesWith(around ?? [], id);
  const [write = pruneRow(id, made)] = oneWrite([pruneRow(id, made), ...alongside]);
  const gone = await writeHere(write, { words: () => null });
  if (gone.receipt.status === "failed" || last === undefined) return;
  const restore = inverseOf(gone.commits ?? [], "undo", { pruned: new Map([[id, row]]) });
  if (restore.length === 0) return;
  const step = replaced && prior ? prior : last;
  const { from, inverse: wrote } = last;
  const before = step.inverse;
  if (replaced && prior) {
    last.from = prior.from;
    last.inverse = [...wrote, ...replaced];
  }
  const cancels = (replaced ?? around) !== null;
  step.inverse = cancels ? [] : [...restore, ...before];
  const pruned = (step.pruned ??= new Map());
  pruned.set(id, row);
  void gone.settled.then((receipt) => {
    if (receipt.status !== "failed") return;
    if (step !== last) {
      last.from = from;
      last.inverse = last.inverse.filter((action) => replaced?.includes(action) !== true);
    }
    pruned.delete(id);
    step.inverse = cancels ? before : step.inverse.filter((action) => !restore.includes(action));
  });
}

function assetAndQueryWrites({ applyPlan, writes }: WriteScope) {
  return {
    async uploadAsset(file: File): Promise<string | null> {
      const store = useGraphStore.getState();
      if (store.loadSource !== "api") {
        toast("Cannot upload assets without a live kb server");
        return null;
      }
      // Refused before it is read: reading and encoding a huge file would freeze the tab.
      if (file.size > ASSET_MAX_BYTES) {
        toast(
          `${file.name} is too large to store (${mb(file.size)}; at most ${mb(ASSET_MAX_BYTES)})`,
        );
        return null;
      }
      try {
        const buf = new Uint8Array(await file.arrayBuffer());
        let binary = "";
        for (const byte of buf) binary += String.fromCharCode(byte);
        const bytes = btoa(binary);
        const receipt = await invoke("asset.upload", {
          bytes,
          filename: file.name,
        });
        if (receipt.status === "failed") {
          toast(failureText(receipt));
          return null;
        }
        const out = AssetUploadOutputSchema.safeParse(receipt.output);
        if (!out.success) {
          toast("asset.upload returned no path");
          return null;
        }
        return out.data.path;
      } catch (err) {
        toast(wordsOf(err));
        return null;
      }
    },

    async addTree(
      tree: Parameters<PageWrites["addTree"]>[0],
      format: Parameters<PageWrites["addTree"]>[1],
      { over, ...place }: Parameters<PageWrites["addTree"]>[2],
    ): ReturnType<PageWrites["addTree"]> {
      const from = placeNow();
      const added = await madeHere({
        id: "node.addTree",
        input: { outline: tree, format, source: "import", unresolved: "text", ...place },
      });
      if (added === null) return null;
      const last = AddedTreeSchema.parse(added.receipt.output).ids.at(-1);
      const to =
        last === undefined ? undefined : { nodeId: last, at: indexed(last)?.text.length ?? 0 };
      // A step from when it is drawn, as every write is, however long the server takes.
      const step: UndoEntry = { inverse: inverseOf(added.commits ?? [], "undo"), from, to };
      const { recordUndo, dropUndo } = useGraphStore.getState();
      recordUndo(step);
      // The server's answer, not the replica's: a refused tree made nothing, and
      // an older server may answer ids of its own (`confirmsMint`).
      const receipt = await added.settled;
      if (receipt.status === "failed") {
        dropUndo(step);
        return null;
      }
      if (over !== undefined) await dropEmptyRow(over.id, over.madeWith, step);
      return AddedTreeSchema.parse(receipt.output);
    },

    async attachFileToNode(nodeId: string, file: File): Promise<boolean> {
      // A node's text is a person's wherever the commit takes a write of the
      // node at all, so asking of it unchanged asks of its text: before the upload.
      const held = indexed(nodeId);
      if (held !== undefined && !landsAhead({ upserts: [held], deletes: [] })) return false;
      const path = await writes().uploadAsset(file);
      if (path === null) return false;
      try {
        // The whole graph, not the projection: the row may be a reference whose
        // target sits outside the current scope, and its text must not be read
        // as empty and overwritten.
        const node = useGraphStore.getState().wireNodes.find((n) => n.id === nodeId);
        const alt = file.name.replace(/\.[^.]+$/, "") || "file";
        const md = `![${alt}](${path})`;
        const next =
          node === undefined || node.text.trim() === ""
            ? md
            : `${node.text}${node.text.endsWith("\n") ? "" : "\n"}${md}`;
        await writes().updateNodeContent(nodeId, next);
        return true;
      } catch (err) {
        toast(wordsOf(err));
        return false;
      }
    },

    async newQueryNode(text = "New query"): Promise<string | null> {
      const newId = ulid();
      const ok = await applyPlan(planNewQueryNode(text, newId));
      return ok ? newId : null;
    },
  };
}

function viewWrites({ applyPlan, editFrameView, writes }: WriteScope) {
  return {
    async makeDefaultView(hostId: string, viewId: string): Promise<void> {
      await applyPlan(planMakeDefaultView(wire(), hostId, viewId));
    },

    async setFrameView(frameId: string, view: FrameViewKey): Promise<void> {
      await editFrameView(frameId, frameViewIs(view.option));
    },

    async replaceField(nodeId: string, fieldId: string, values: PropValue[]): Promise<void> {
      await applyPlan(planReplaceField(wire(), nodeId, fieldId, values));
    },

    // A frame's view settings are its frame view node's params: each edit
    // below writes that node (`editFrameView`), never the frame's own props.

    async setFrameSetting<K extends keyof ViewConfig>(
      frameId: string,
      key: K,
      value: Writable<ViewConfig[K]>,
    ): Promise<void> {
      await editFrameView(frameId, frameSettingEdit(key, value));
    },

    async toggleViewSort(frameId: string, fieldId: string): Promise<void> {
      const current = frameConfig(frameId).sort;
      const existingIndex = current.findIndex((s) => s.fieldId === fieldId);

      let nextSort: SortSpec[];
      if (existingIndex === -1) {
        nextSort = [{ fieldId, dir: "asc" }, ...current];
      } else if (current[existingIndex]?.dir === "asc") {
        nextSort = current.map((s, i) =>
          i === existingIndex ? { ...s, dir: "desc" as const } : s,
        );
      } else {
        nextSort = current.filter((s) => s.fieldId !== fieldId);
      }
      await writes().setFrameSetting(frameId, "sort", nextSort);
    },

    async setColumnWidth(frameId: string, fieldId: string, widthPx: number): Promise<void> {
      const nextColwidth = { ...frameConfig(frameId).colwidth, [fieldId]: widthPx };
      await writes().setFrameSetting(frameId, "colwidth", nextColwidth);
    },

    async addViewFilter(frameId: string, filter: ViewFilter): Promise<void> {
      const next = [...frameConfig(frameId).filters, filter];
      await writes().setFrameSetting(frameId, "filters", next);
    },

    async removeViewFilter(frameId: string, filter: ViewFilter): Promise<void> {
      const gone = viewSpecs.serializeViewFilter(filter);
      const next = frameConfig(frameId).filters.filter(
        (f) => viewSpecs.serializeViewFilter(f) !== gone,
      );
      await writes().setFrameSetting(frameId, "filters", next);
    },

    async moveToGroup(nodeId: string, fieldId: string, value: PropValue | null): Promise<void> {
      await applyPlan(planMoveToGroup(wire(), nodeId, fieldId, value));
    },
  };
}

const inEdit = () => useGraphStore.getState().edit !== undefined;

function beginEdit(showing?: EditShowing) {
  const id = Symbol();
  useGraphStore.getState().joinTyping(null);
  editHistory(id);
  return {
    writes: writesIn(null, id, showing),
    close() {
      if (useGraphStore.getState().edit === id) editHistory(undefined);
    },
  };
}

/** Page writes scoped to `gesture` while it is open, or standalone writes when null/closed. */
function writesIn(gesture: Gesture | null, edit?: symbol, showing?: EditShowing): PageWrites {
  const inGesture = () => gesture !== null && !gesture.closed;
  const shownNow = () => showing && { at: showing.mark(), by: showing };
  const runPlan = async (
    plan: PlannedMutation,
    shown = shownNow(),
  ): Promise<RunOptimisticResult> => {
    if (edit !== undefined && edit !== useGraphStore.getState().edit) return { ok: false };
    return runPlanIn(gesture, plan, { edit, shown });
  };
  const applyPlan = async (plan: PlannedMutation | null): Promise<boolean> =>
    plan === null ? false : (await runPlan(plan)).ok;
  const editFrameView = (frameId: string, change: FrameViewEdit) =>
    editFrameViewIn(applyPlan, frameId, change);
  const scope: WriteScope = {
    edit,
    showing,
    shownNow,
    inGesture,
    runPlan,
    applyPlan,
    editFrameView,
    writes: () => bound,
  };
  const bound: PageWrites = {
    beginEdit,
    inEdit,
    writeAction: async (id, input) => {
      if (pageActions.get(id)?.def.mode.kind !== "write") return false;
      const result = await runPlan({ actions: [{ id, input }] });
      return result.confirmed ?? result.ok;
    },
    ...textAndCreateWrites(scope),
    ...schemaWrites(scope),
    ...treeStructureWrites(scope),
    ...gestureAndPropWrites(scope),
    ...assetAndQueryWrites(scope),
    ...viewWrites(scope),
  };
  return bound;
}

/** The page's writes, each a write of its own; a gesture's are its handle's (`together`). */
export const mutations = writesIn(null);
