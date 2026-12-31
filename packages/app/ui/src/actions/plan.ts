import type { ActionRequest, WireNode } from "@kb/contracts";
import {
  checkEdits,
  checkOf,
  closesCycle,
  familyViewIdOf,
  fieldTypeValue,
  hostViewIds,
  viewsWithDefault,
  siblingSlots,
  viewOptionOf,
  contextualTargetOf,
  LIST_NAMES,
  type FieldType,
  type Made,
  own,
  refName,
  togglesChecked,
  wayOutOfTrash,
  type Writable,
  SYSTEM_IDS,
  pinnedRefIdsFor,
  pinsOf,
  trashedIn,
} from "@kb/model";
import {
  childInstanceKey,
  forestRootIds,
  parentInstanceKey,
  type HeldBySplit,
  type HeldFromStart,
  type MatchingAdd,
  type MovePlace,
  type PropValue,
  type ViewProposal,
} from "@kb/ui-sdk";
import { FRAME_VIEW_FAMILY, frameSettingWrite, type ViewConfig } from "@kb/views";
import { DEFAULT_QUERY_EDN } from "@/lib/query-node";
import { findParentWire, wireById } from "@/lib/tx";

/** A node brought back before a write, so that a place kb chose takes what the write files there. */
export interface Brought {
  readonly action: ActionRequest;
  /** Its name, where it comes out of Trash: what the person is told. */
  readonly restored?: string;
}

export interface PlannedMutation {
  actions: ActionRequest[];
  /** What is brought back before the actions, by node: the places kb chose that they file in. */
  first?: ReadonlyMap<string, Brought>;
  /** Text to restore for a row whose draft the gesture consumed. */
  undoText?: ReadonlyMap<string, string>;
  /** Publish history and completion only after the server accepts the write. */
  completion?: "confirmed";
  focusId?: string;
  focusCursor?: number;
  /** The instance `focusId` is edited at, when the write knows it; else the editor resolves it. */
  focusInstanceKey?: string;
  /**
   * The rows it leaves the person to write in, each made empty or with words:
   * the editor is told of them before one opens (`markTransient`), and reads
   * what an empty one was made with off the row itself.
   */
  made?: ReadonlyMap<string, "empty" | "words">;
}

const plan = (...actions: ActionRequest[]): PlannedMutation => ({ actions });
function requireNode(nodes: WireNode[], id: string): WireNode {
  const node = wireById(nodes).get(id);
  if (!node) throw new Error(`node not found: ${id}`);
  return node;
}
/**
 * The node whose content a write on row `id` reads or changes — its
 * children, its fields: a contextual reference's target, the row itself
 * otherwise; its place is the row's own. Null for a reference whose target
 * is gone: it has no content to write, and writing the reference node's own
 * fields instead would give it content of its own.
 */
function contentOf(nodes: WireNode[], id: string): WireNode | null {
  const row = requireNode(nodes, id);
  const target = contextualTargetOf(row);
  return target === null ? row : (wireById(nodes).get(target) ?? null);
}
/** One `node.update` of `id`. */
const updateOf = (id: string, input: Record<string, unknown>): ActionRequest => ({
  id: "node.update",
  input: { id, ...input },
});
const update = (id: string, input: Record<string, unknown>): PlannedMutation =>
  plan(updateOf(id, input));

/**
 * Replace fields' values as one `node.update`: `node.update` removes before it
 * adds, so a replacement is one transaction. Two — unset, then set — would
 * show every other client a window with no value, and two overlapping
 * replacements would leave a single-valued setting holding both.
 */
function replaceProps(
  nodes: WireNode[],
  id: string,
  replacements: Array<{ field: string; values: PropValue[] }>,
): PlannedMutation {
  const current = requireNode(nodes, id);
  const unsetProps = replacements
    .filter(({ field }) => (current.props[field] ?? []).length > 0)
    .map(({ field }) => ({ field }));
  const setProps = replacements.flatMap(({ field, values }) =>
    values.map((value) => ({ field, value })),
  );
  if (unsetProps.length === 0 && setProps.length === 0) return plan();
  return update(id, {
    ...(unsetProps.length > 0 ? { unsetProps } : {}),
    ...(setProps.length > 0 ? { setProps } : {}),
  });
}

export const planReplaceField = (
  nodes: WireNode[],
  id: string,
  field: string,
  values: PropValue[],
) => replaceProps(nodes, id, [{ field, values }]);

/**
 * Write `id`'s text, `expectedText` being the reading of it the text was
 * worked out from, when that was not made just now (DESIGN.md → Conditional
 * text edits).
 */
export const planUpdateText = (id: string, text: string, expectedText?: string): PlannedMutation =>
  update(id, { text, ...(expectedText === undefined ? {} : { expectedText }) });
/**
 * Split a row's text at `cursor` into itself and a new row after it (or the
 * first child of the node it shows when it is an expanded parent: a
 * reference's target's, as on the target's own row). `"end"` splits after the
 * whole text, i.e. only creates the next row — what Enter means on a row whose
 * shown text is not its own (a contextual reference), where no offset the
 * caret reports is an offset into this node's text. The row is written only
 * when the split changes its text: a split at the end leaves the row as it
 * was, so it is not touched. Nor does one at the start of its text: the row
 * keeps all it is (its id, tags and children) and the caret, and the new row
 * is the empty one above it. Null when `held` says the new row could be none.
 */
export function planSplit(
  nodes: WireNode[],
  id: string,
  cursor: number | "end",
  newId: string,
  /** Whether the row split is open where it is drawn, that instance when it is named, and what the new row holds. */
  opts: { open: boolean; instanceKey?: string; held?: HeldBySplit },
): PlannedMutation | null {
  const { held = () => NOTHING_HELD } = opts;
  const node = requireNode(nodes, id);
  const at = cursor === "end" ? node.text.length : cursor;
  if (cursor === 0 && node.text !== "") {
    const above = held({ under: false, text: "" });
    if (above === null) return null;
    return {
      actions: planInsertSibling(nodes, id, "before", newId, above).actions,
      // The row split keeps the caret, one place further down.
      made: new Map([
        [newId, "empty"],
        [id, "words"],
      ]),
      focusId: id,
      focusCursor: 0,
      focusInstanceKey: opts.instanceKey,
    };
  }
  const left = node.text.slice(0, at);
  const right = node.text.slice(at);
  const content = contentOf(nodes, id);
  const firstChild = content !== null && content.children.length > 0 && opts.open;
  const place = firstChild
    ? { parent: content.id, position: 0 }
    : placeBeside(nodes, id, "after", newId);
  const holds = held({ under: firstChild, text: right });
  if (holds === null) return null;
  // The new row is drawn under the row's instance, or beside it.
  const row = opts.instanceKey;
  const drawnUnder = row === undefined ? null : firstChild ? row : parentInstanceKey(row);
  return {
    actions: [
      ...(left === node.text ? [] : [updateOf(id, { text: left })]),
      {
        id: "node.add",
        input: {
          id: newId,
          text: right,
          ...place,
          ...heldInput(holds),
        },
      },
    ],
    made: new Map([[newId, right === "" ? "empty" : "words"]]),
    focusId: newId,
    focusCursor: 0,
    ...(drawnUnder === null ? {} : { focusInstanceKey: childInstanceKey(drawnUnder, newId) }),
  };
}
/**
 * A view node made from settings, `id` minted here so the replica's commit
 * and the server's are one node: left to the action, each would mint its
 * own. `view.propose` is the one check of a proposed view (DESIGN.md → View
 * nodes), so the page writes exactly what an agent could propose.
 */
export function planProposeView(proposal: ViewProposal, id: string): PlannedMutation {
  return plan({
    id: "view.propose",
    input: {
      id,
      view: proposal.view.id,
      params: proposal.params,
      ...(proposal.host === undefined ? {} : { host: proposal.host }),
      ...(proposal.text === undefined ? {} : { text: proposal.text }),
    },
  });
}
/** Automatic cleanup, on leaving a row or replaying the edit that left it. */
export const pruneRow = (id: string, made: Made): ActionRequest => ({
  id: "node.delete",
  input: { id, made, when: "empty" },
});

/** Delete `id`. A row that holds only what the page `made` it with goes for good (DESIGN.md → Removal). */
export const planDelete = (id: string, made?: Made): PlannedMutation =>
  plan({ id: "node.delete", input: { id, ...(made === undefined ? {} : { made }) } });

/** Take `id`, in Trash by itself, out of it: back where it was, or under `to` when one is given. */
export const planRestore = (id: string, to?: string | null): PlannedMutation =>
  plan({ id: "node.restore", input: { id, ...(to === undefined ? {} : { to }) } });

/** Delete a line whose text was a gesture's draft, which lives on in what it made: undone, it comes back empty. */
export const planConsumeDraft = (nodes: WireNode[], id: string): PlannedMutation => ({
  ...planDelete(id, { text: requireNode(nodes, id).text }),
  undoText: new Map([[id, ""]]),
  completion: "confirmed",
});
export function planMergeInto(
  nodes: WireNode[],
  id: string,
  targetId: string,
): PlannedMutation | null {
  if (id === targetId) return null;
  requireNode(nodes, id);
  const target = requireNode(nodes, targetId);
  // One action, so the commit takes or refuses the whole merge.
  return {
    actions: [{ id: "node.merge", input: { id, into: targetId } }],
    focusId: targetId,
    focusCursor: target.text.length,
  };
}
export function planMergeWithPrevious(nodes: WireNode[], id: string): PlannedMutation | null {
  const parent = findParentWire(nodes, id);
  if (!parent) return null;
  const index = parent.children.indexOf(id);
  const previous = index > 0 ? parent.children[index - 1] : undefined;
  return previous === undefined ? null : planMergeInto(nodes, id, previous);
}
/**
 * Where a block sits: `ids`, in order, as one run of siblings — one parent
 * (null: the forest roots) and none skipped between them. Null when they
 * are not one.
 */
function runOf(
  nodes: WireNode[],
  ids: readonly string[],
): { parent: WireNode | null; siblings: string[]; first: number; last: number } | null {
  const [head] = ids;
  if (head === undefined) return null;
  const parent = findParentWire(nodes, head);
  const siblings = parent?.children ?? forestRootIds(nodes);
  const first = siblings.indexOf(head);
  if (first < 0) return null;
  const run = ids.every((id, j) => siblings[first + j] === id);
  return run ? { parent, siblings, first, last: first + ids.length - 1 } : null;
}

/**
 * Why a block of rows stays where it is when Tab or Shift-Tab is asked of
 * it: it is not one run of siblings (`runOf`), or it is one with nowhere to
 * go — no row above its first to move under, or no parent to move out of.
 */
export interface BlockStays {
  readonly stays: "not-a-run" | "no-row-above" | "no-parent";
}

/**
 * Indent a block (`runOf`) under the sibling before it, after that
 * sibling's own children, in order: one `node.update` per row, each placed
 * after the one before it. Or why it stays.
 */
export function planIndent(
  nodes: WireNode[],
  ids: readonly string[],
): PlannedMutation | BlockStays {
  const run = runOf(nodes, ids);
  if (run === null) return { stays: "not-a-run" };
  const previous = run.siblings[run.first - 1];
  if (previous === undefined) return { stays: "no-row-above" };
  const base = requireNode(nodes, previous).children.length;
  return plan(...ids.map((id, j) => updateOf(id, { parent: previous, position: base + j })));
}

/** Outdent a block (`runOf`) to just after its parent, in order. Or why it stays. */
export function planOutdent(
  nodes: WireNode[],
  ids: readonly string[],
): PlannedMutation | BlockStays {
  const run = runOf(nodes, ids);
  const [head] = ids;
  if (run === null || head === undefined) return { stays: "not-a-run" };
  if (run.parent === null) return { stays: "no-parent" };
  const { parent, position } = placeBeside(nodes, run.parent.id, "after", head);
  return plan(...ids.map((id, j) => updateOf(id, { parent, position: position + j })));
}

/**
 * Move a block (`runOf`) one step: past the sibling above it, or below it.
 * Visible roots are a subsequence of the root group (fields, tags and
 * `sys.*` roots sit in it unseen), so a position is an index in the whole
 * group. Going up, each row takes the neighbour's place, in order; going
 * down, each takes the place after it, last row first, so every row is
 * planned over the ones placed before it (`node.batch`).
 */
export function planMove(
  nodes: WireNode[],
  ids: readonly string[],
  direction: "up" | "down",
): PlannedMutation | null {
  const run = runOf(nodes, ids);
  const head = ids[0];
  const tail = ids.at(-1);
  if (run === null || head === undefined || tail === undefined) return null;
  const parent = run.parent?.id ?? null;
  if (direction === "up") {
    const neighbour = run.siblings[run.first - 1];
    if (neighbour === undefined) return null;
    const at = groupIds(nodes, parent, head).indexOf(neighbour);
    return plan(...ids.map((id, j) => updateOf(id, { position: at + j })));
  }
  const neighbour = run.siblings[run.last + 1];
  if (neighbour === undefined) return null;
  const after = groupIds(nodes, parent, tail).indexOf(neighbour) + 1;
  return plan(...ids.toReversed().map((id, i) => updateOf(id, { position: after - i })));
}

/**
 * The sibling groups a plan of moves walks, as each write in it finds them
 * (`node.batch` plans its calls in order): a node leaves its group and joins
 * another at a position counted in the group as it stands then. A group is
 * its parent's whole child list, or the whole root group (fields, tags and
 * `sys.*` roots among it), as a position counts it.
 */
class Groups {
  private readonly lists = new Map<string | null, string[]>();
  private readonly parents = new Map<string, string | null>();
  private readonly nodes: WireNode[];
  constructor(nodes: WireNode[]) {
    this.nodes = nodes;
  }

  of(parent: string | null): string[] {
    const held = this.lists.get(parent);
    if (held !== undefined) return held;
    const list = siblingSlots(this.nodes, parent).map((node) => node.id);
    this.lists.set(parent, list);
    return list;
  }

  parentOf(id: string): string | null {
    const known = this.parents.get(id);
    return known !== undefined ? known : (findParentWire(this.nodes, id)?.id ?? null);
  }

  /** Take `id` out of its group: its place in it before. */
  leave(id: string): { parent: string | null; at: number } {
    const parent = this.parentOf(id);
    const list = this.of(parent);
    const at = list.indexOf(id);
    if (at >= 0) list.splice(at, 1);
    return { parent, at };
  }

  join(id: string, parent: string | null, at: number): void {
    this.of(parent).splice(at, 0, id);
    this.parents.set(id, parent);
  }
}

/** Whether `place` is `ids` or under one of them: no row moves under itself. */
function underAny(nodes: WireNode[], ids: readonly string[], place: string | null): boolean {
  const moved = new Set(ids);
  for (let at: string | null = place; at !== null; at = findParentWire(nodes, at)?.id ?? null) {
    if (moved.has(at)) return true;
  }
  return false;
}

/** Where the first row moved goes in `into`: after `after` (null: first; absent: the end); null when `after` is not there. */
function firstSlot(into: readonly string[], after: string | null | undefined): number | null {
  if (after === undefined) return into.length;
  if (after === null) return 0;
  const i = into.indexOf(after);
  return i < 0 ? null : i + 1;
}

/**
 * Move `ids`, in order, under `place.parent`, after `place.after` (null:
 * first; absent: at the end), one `node.update` each, so the batch they go
 * in places each after the one before it (DESIGN-UI.md → Outline editor,
 * "A row moves anywhere"). With `referenceIds`, each row leaves a
 * reference (`sys.f.ref.target`) where it was, made in the same write.
 * Null when the place is under a row moved, its `after` is not in it, or
 * the rows are there already.
 */
export function planMoveNodes(
  nodes: WireNode[],
  ids: readonly string[],
  place: MovePlace,
  referenceIds: readonly string[] = [],
): PlannedMutation | null {
  if (ids.length === 0 || underAny(nodes, ids, place.parent)) return null;
  const groups = new Groups(nodes);
  const before = [...groups.of(place.parent)];
  const actions: ActionRequest[] = [];
  let next: number | null = null;
  for (const [j, id] of ids.entries()) {
    const left = groups.leave(id);
    const into = groups.of(place.parent);
    const at0 = next ?? firstSlot(into, place.after);
    if (at0 === null) return null;
    let at: number = at0;
    groups.join(id, place.parent, at);
    actions.push(updateOf(id, { parent: place.parent, position: at }));
    const reference = referenceIds[j];
    if (reference !== undefined) {
      // The place it left, counted again if it was in the group it joined.
      const slot = left.parent === place.parent && at <= left.at ? left.at + 1 : left.at;
      groups.join(reference, left.parent, slot);
      actions.push({
        id: "node.add",
        input: {
          id: reference,
          text: "",
          parent: left.parent,
          position: slot,
          props: [{ field: SYSTEM_IDS.refTargetField, value: { t: "ref", v: id } }],
        },
      });
      at = groups.of(place.parent).indexOf(id);
    }
    next = at + 1;
  }
  const unmoved =
    referenceIds.length === 0 &&
    ids.every((id) => before.includes(id)) &&
    groups.of(place.parent).every((id, i) => id === before[i]);
  return unmoved ? null : plan(...actions);
}

/** Add `value`, replacing `oldValue` in the same `node.update` when given. */
export function planSetProp(
  _nodes: WireNode[],
  id: string,
  field: string,
  value: PropValue,
  oldValue?: PropValue,
): PlannedMutation {
  return update(id, {
    ...(oldValue === undefined ? {} : { unsetProps: [{ field, value: oldValue }] }),
    setProps: [{ field, value }],
  });
}
export function planUnsetProp(
  _nodes: WireNode[],
  id: string,
  field: string,
  value?: PropValue,
): PlannedMutation {
  return update(id, { unsetProps: [{ field, ...(value === undefined ? {} : { value }) }] });
}

/**
 * Give the node's field a value: `value` while it holds none, else the one
 * it holds. Either way the commit checks the field is still as it was read.
 */
export function planInitializeProp(
  nodes: WireNode[],
  id: string,
  field: string,
  value: PropValue,
): PlannedMutation {
  const holds = (nodes.find((node) => node.id === id)?.props[field]?.length ?? 0) > 0;
  return holds
    ? update(id, { requireSet: [field] })
    : update(id, { requireUnset: [field], setProps: [{ field, value }] });
}
export const planAddTag = (n: WireNode[], id: string, tag: string) =>
  planSetProp(n, id, SYSTEM_IDS.typeField, { t: "ref", v: tag });
export const planRemoveTag = (n: WireNode[], id: string, tag: string) =>
  planUnsetProp(n, id, SYSTEM_IDS.typeField, { t: "ref", v: tag });
export const planDefineField = (name: string, id: string) =>
  plan({ id: "field.define", input: { name, id } });
/** Mint tag `name` as `id`, extending `parents` (`sys.f.extends`), in order. */
export const planDefineTag = (name: string, id: string, parents: readonly string[] = []) =>
  plan({
    id: "tag.define",
    input: { name, id, ...(parents.length > 0 ? { extends: [...parents] } : {}) },
  });
export function planNewQueryNode(
  text: string,
  id: string,
  edn = DEFAULT_QUERY_EDN,
): PlannedMutation {
  return {
    actions: [
      {
        id: "node.add",
        input: {
          id,
          text,
          parent: null,
          props: [{ field: SYSTEM_IDS.queryField, value: { t: "str", v: edn } }],
        },
      },
    ],
    focusId: id,
    focusCursor: text.length,
  };
}
/**
 * Toggle the boxes of `ids` together (DESIGN.md → Data model → tag
 * behaviours, check; DESIGN-UI.md → A tag's box): each node with a box goes
 * to the one state `togglesChecked` names, a `node.update` for each box that
 * changes, so several are one `node.batch`; a node with no box is left out.
 * Null when none of them has one.
 */
export function planToggleChecks(
  nodes: WireNode[],
  ids: readonly string[],
): PlannedMutation | null {
  const byId = wireById(nodes);
  const boxes = [...new Set(ids)].flatMap((id) => {
    const node = byId.get(id);
    const check = node === undefined ? null : checkOf(node, (nodeId) => byId.get(nodeId));
    return check === null ? [] : [{ id, check }];
  });
  if (boxes.length === 0) return null;
  const checked = togglesChecked(boxes.map(({ check }) => check));
  return plan(
    ...boxes
      .filter(({ check }) => check.checked !== checked)
      .map(({ id, check }) => updateOf(id, { ...checkEdits(check, checked) })),
  );
}

/**
 * What brings the place `id` back before something is filed in it, by node:
 * nothing for a place that is there, what holds it in Trash for one that is
 * (`wayOutOfTrash`: a place kb chooses never is, DESIGN.md → Removal), and a
 * seeded list itself, made again, where the person deleted it for good. The
 * lists are theirs to delete, and filing something in one asks for it back.
 */
export function placeBack(nodes: WireNode[], id: string): ReadonlyMap<string, Brought> {
  const byId = wireById(nodes);
  const name = own(LIST_NAMES, id);
  if (!byId.has(id) && name !== undefined)
    return new Map(addNode(id, name).actions.map((action) => [id, { action }]));
  const placed = {
    has: (of: string) => byId.has(of),
    get: (of: string) => byId.get(of),
    parentOf: (of: string) => findParentWire(nodes, of)?.id,
  };
  return new Map(
    wayOutOfTrash(placed, id).map((step) => [
      step.id,
      {
        action: { id: "node.restore", input: step },
        restored: refName(step.id, (of) => byId.get(of)),
      },
    ]),
  );
}

/**
 * Pin or unpin `targetIds` together, as one write: the ones not pinned are
 * pinned while any is not, else every pin of each goes. A pin is one contextual
 * reference at the end of the Pinned list, which comes back with the pins it
 * held where it was in Trash. No focus move — pinning is a
 * sidebar gesture, and it never takes the caret from the row the person is on.
 */
export function planTogglePins(
  nodes: WireNode[],
  targetIds: readonly string[],
  newId: () => string,
): PlannedMutation {
  const byId = wireById(nodes);
  const trashed = trashedIn(byId);
  const shownPins = (id: string) => pinnedRefIdsFor(byId, id, trashed);
  const unpinned = targetIds.filter((id) => shownPins(id).length === 0);
  if (unpinned.length === 0) {
    return plan(...targetIds.flatMap(shownPins).flatMap((pin) => planDelete(pin).actions));
  }
  return {
    first: placeBack(nodes, SYSTEM_IDS.pinnedRoot),
    actions: unpinned
      .filter((id) => pinsOf(byId, new Set([id])).length === 0)
      .flatMap(
        (id) =>
          addNode(newId(), "", {
            parent: SYSTEM_IDS.pinnedRoot,
            props: { [SYSTEM_IDS.refTargetField]: [refTo(id)] },
          }).actions,
      ),
  };
}

export function planDefineOntology(name: string, id: string): PlannedMutation {
  return {
    actions: [
      { id: "node.add", input: { id, text: name, parent: null, tags: [SYSTEM_IDS.ontologyTag] } },
    ],
    focusId: id,
    focusCursor: name.length,
  };
}

const refProp = (n: WireNode[], id: string, field: string, value: string) =>
  planSetProp(n, id, field, { t: "ref", v: value });
const unrefProp = (n: WireNode[], id: string, field: string, value: string) =>
  planUnsetProp(n, id, field, { t: "ref", v: value });
export const planOntologyAddInclude = (n: WireNode[], id: string, v: string) =>
  refProp(n, id, SYSTEM_IDS.ontoIncludeField, v);
export const planOntologyRemoveInclude = (n: WireNode[], id: string, v: string) =>
  unrefProp(n, id, SYSTEM_IDS.ontoIncludeField, v);
export const planOntologyAddMember = (n: WireNode[], id: string, v: string) =>
  refProp(n, id, SYSTEM_IDS.ontoMemberField, v);
export const planOntologyRemoveMember = (n: WireNode[], id: string, v: string) =>
  unrefProp(n, id, SYSTEM_IDS.ontoMemberField, v);
export const planOntologyUnexclude = (n: WireNode[], id: string, v: string) =>
  unrefProp(n, id, SYSTEM_IDS.ontoExcludeField, v);
export const planOntologyRemoveExtends = (n: WireNode[], id: string, v: string) =>
  unrefProp(n, id, SYSTEM_IDS.ontoExtendsField, v);
export function planOntologyExclude(nodes: WireNode[], id: string, value: string): PlannedMutation {
  const actions = refProp(nodes, id, SYSTEM_IDS.ontoExcludeField, value).actions;
  const pinned = (requireNode(nodes, id).props[SYSTEM_IDS.ontoMemberField] ?? []).some(
    (p) => p.t === "ref" && p.v === value,
  );
  return pinned
    ? { actions: [...actions, ...unrefProp(nodes, id, SYSTEM_IDS.ontoMemberField, value).actions] }
    : { actions };
}
export function planOntologyAddExtends(
  nodes: WireNode[],
  id: string,
  parent: string,
): PlannedMutation | null {
  const byId = wireById(nodes);
  return closesCycle((ref) => byId.get(ref), SYSTEM_IDS.ontoExtendsField, id, parent)
    ? null
    : refProp(nodes, id, SYSTEM_IDS.ontoExtendsField, parent);
}
export function planOntologySetQuery(nodes: WireNode[], id: string, edn: string): PlannedMutation {
  const value = edn.trim();
  const old = requireNode(nodes, id).props[SYSTEM_IDS.ontoQueryField]?.[0];
  return value
    ? planSetProp(nodes, id, SYSTEM_IDS.ontoQueryField, { t: "str", v: value }, old)
    : planUnsetProp(nodes, id, SYSTEM_IDS.ontoQueryField);
}
export function planOntologySetClosure(
  nodes: WireNode[],
  id: string,
  mode: "none" | "descendants",
): PlannedMutation {
  const old = requireNode(nodes, id).props[SYSTEM_IDS.ontoClosureField]?.[0];
  return mode === "none"
    ? planUnsetProp(nodes, id, SYSTEM_IDS.ontoClosureField, old)
    : planSetProp(nodes, id, SYSTEM_IDS.ontoClosureField, { t: "str", v: mode }, old);
}

/**
 * The sibling group `id` joins under `parent` (null: the roots), in visible
 * order and without `id` — what a `position` indexes. The rank that position
 * implies is the server's to derive; the UI only says where.
 */
function groupIds(nodes: WireNode[], parent: string | null, id: string): string[] {
  return siblingSlots(nodes, parent, id).map((node) => node.id);
}

/**
 * The place directly beside row `anchorId`, for the row `id` to take: its
 * parent (null: the roots), and the position in that whole group.
 */
function placeBeside(
  nodes: WireNode[],
  anchorId: string,
  side: "before" | "after",
  id: string,
): { parent: string | null; position: number } {
  const parent = findParentWire(nodes, anchorId)?.id ?? null;
  const anchor = groupIds(nodes, parent, id).indexOf(anchorId);
  if (anchor < 0) throw new Error(`anchor not found: ${anchorId}`);
  return { parent, position: side === "after" ? anchor + 1 : anchor };
}

/** What a row holds from the start when nothing is asked of it there. */
const NOTHING_HELD: HeldFromStart = { tags: [], props: [] };

/** `planned`, which makes the empty row `id` for the person to write. */
export const planMade = (planned: PlannedMutation, id: string): PlannedMutation => ({
  ...planned,
  made: new Map([[id, "empty"]]),
});

/** What `node.add` is given for the tags and values a new node holds from the start. */
function heldInput(held: HeldFromStart | undefined): Partial<HeldFromStart> {
  if (held === undefined) return {};
  const { tags, props } = held;
  return { ...(tags.length > 0 ? { tags } : {}), ...(props.length > 0 ? { props } : {}) };
}

function addNode(
  id: string,
  text: string,
  {
    parent,
    position,
    props,
    held,
  }: {
    parent?: string | null;
    position?: number;
    props?: WireNode["props"];
    held?: HeldFromStart | undefined;
  } = {},
): PlannedMutation {
  return {
    actions: [
      {
        id: "node.add",
        input: {
          id,
          text,
          parent: parent ?? null,
          ...(position !== undefined ? { position } : {}),
          ...heldInput(held),
          ...(props
            ? {
                props: Object.entries(props).flatMap(([field, values]) =>
                  values.map((value) => ({ field, value })),
                ),
              }
            : {}),
        },
      },
    ],
    focusId: id,
    focusCursor: text.length,
  };
}
export function planInsertSibling(
  nodes: WireNode[],
  anchorId: string,
  side: "before" | "after",
  id: string,
  held?: HeldFromStart,
): PlannedMutation {
  return addNode(id, "", { ...placeBeside(nodes, anchorId, side, id), held });
}
export const planInsertChild = (
  n: WireNode[],
  parent: string,
  index: number | "start" | "end",
  id: string,
  text = "",
) =>
  addNode(id, text, {
    parent,
    position:
      index === "start" ? 0 : index === "end" ? requireNode(n, parent).children.length : index,
  });
export const planAddRootNode = (text: string, id: string, held?: HeldFromStart) =>
  addNode(id, text, { held });
export const planAddChild = (
  n: WireNode[],
  parent: string,
  id: string,
  text = "",
  held?: HeldFromStart,
) => addNode(id, text, { parent, position: requireNode(n, parent).children.length, held });

/**
 * A node, empty unless `add` names it, that carries what `add` asks
 * (DESIGN-UI.md → Adding to a frame), as one `node.add`. A place it does not
 * name is `node.add`'s to choose: where captures go.
 */
export function planAddMatching(id: string, add: MatchingAdd): PlannedMutation {
  return {
    actions: [
      {
        id: "node.add",
        input: {
          id,
          text: add.text ?? "",
          ...(add.parent !== undefined ? { parent: add.parent } : {}),
          ...heldInput(add),
        },
      },
    ],
  };
}

export const planAddTagField = (n: WireNode[], id: string, field: string) =>
  refProp(n, id, SYSTEM_IDS.fieldsField, field);
export const planRemoveTagField = (n: WireNode[], id: string, field: string) =>
  unrefProp(n, id, SYSTEM_IDS.fieldsField, field);
export function planSetTagColor(n: WireNode[], id: string, color: string | null) {
  const value = color?.trim() ?? "";
  const old = requireNode(n, id).props[SYSTEM_IDS.colorField]?.[0];
  return value
    ? planSetProp(n, id, SYSTEM_IDS.colorField, { t: "str", v: value }, old)
    : planUnsetProp(n, id, SYSTEM_IDS.colorField, old);
}
export const planSetFieldType = (n: WireNode[], id: string, type: FieldType) =>
  planReplaceField(n, id, SYSTEM_IDS.fieldTypeField, [fieldTypeValue(type)]);
export const planAddFieldTargetTag = (n: WireNode[], id: string, tag: string) =>
  refProp(n, id, SYSTEM_IDS.targetTagField, tag);
export const planRemoveFieldTargetTag = (n: WireNode[], id: string, tag: string) =>
  unrefProp(n, id, SYSTEM_IDS.targetTagField, tag);
export function planSetFieldTargetQuery(n: WireNode[], id: string, edn: string | null) {
  const value = edn?.trim() ?? "";
  return planReplaceField(
    n,
    id,
    SYSTEM_IDS.targetQueryField,
    value ? [{ t: "str", v: value }] : [],
  );
}

/**
 * A new view node, filed at the end of the Views list as `view.propose` files
 * one: how a frame's first frame view node is made. A view node its host stops naming, or whose host
 * is deleted, stays filed there. GAP [[01M3YM5Y5XYDZ1C7G0PCQ1RMK8]]
 */
function planAddViewNode(
  nodes: WireNode[],
  id: string,
  text: string,
  props: WireNode["props"],
): PlannedMutation {
  return {
    first: placeBack(nodes, SYSTEM_IDS.viewsList),
    actions: addNode(id, text, { parent: SYSTEM_IDS.viewsList, props }).actions,
  };
}
/**
 * What an edit of a frame's view writes: fields of its view node, each
 * replaced whole. The view is one of them (`sys.f.view`), its settings the
 * rest (DESIGN.md → Kinds, roles and options → View nodes).
 */
export type FrameViewEdit = ReadonlyArray<{ field: string; values: PropValue[] }>;

const refTo = (v: string): PropValue => ({ t: "ref", v });

export const frameViewIs = (option: string): FrameViewEdit => [
  { field: SYSTEM_IDS.viewField, values: [refTo(option)] },
];

/** One frame setting's edit: what its slot writes (`frameSettingWrite`), field by field. */
export function frameSettingEdit<K extends keyof ViewConfig>(
  key: K,
  value: Writable<ViewConfig[K]>,
): FrameViewEdit {
  return Object.entries(frameSettingWrite(key, value)).map(([field, values]) => ({
    field,
    values: [...values],
  }));
}

/**
 * Make `viewId` `hostId`'s default view: move it first in the host's
 * `sys.f.views`, one replacement of the field (DESIGN.md → View nodes). Null
 * when the host does not name it.
 */
export function planMakeDefaultView(
  nodes: WireNode[],
  hostId: string,
  viewId: string,
): PlannedMutation | null {
  const host = requireNode(nodes, hostId);
  if (!hostViewIds(host).includes(viewId)) return null;
  return replaceProps(nodes, hostId, [
    { field: SYSTEM_IDS.viewsField, values: viewsWithDefault(host, viewId).map(refTo) },
  ]);
}

/**
 * Edit a frame's view: the first frame view node it names (`familyViewIdOf`,
 * the one its children are shown through), its fields replaced in one
 * `node.update`. A view of another kind named first (a snippet, a
 * neighbourhood) is never rewritten. A frame that names no frame view node
 * gets one, filed in the Views list under `newViewId`, carrying
 * the edit — named first in `sys.f.views`, so it is the frame's default. It
 * names the view the edit does, else the one the frame is shown in now
 * (`shownIn`, that view's option; null: in none, and nothing is made).
 */
export function planEditFrameView(
  nodes: WireNode[],
  frameId: string,
  edit: FrameViewEdit,
  shownIn: string | null,
  newViewId: string,
): PlannedMutation | null {
  const frame = requireNode(nodes, frameId);
  const byId = wireById(nodes);
  const viewId = familyViewIdOf(frame, FRAME_VIEW_FAMILY, (id) => byId.get(id));
  if (viewId !== null) return replaceProps(nodes, viewId, [...edit]);
  const props: WireNode["props"] = Object.fromEntries(
    edit.map(({ field, values }) => [field, values]),
  );
  const option = viewOptionOf({ props }) ?? shownIn;
  if (option === null) return null;
  props[SYSTEM_IDS.viewField] = [refTo(option)];
  const made = planAddViewNode(nodes, newViewId, "", props);
  const views = viewsWithDefault(frame, newViewId);
  const named = replaceProps(nodes, frameId, [
    { field: SYSTEM_IDS.viewsField, values: views.map(refTo) },
  ]);
  return { ...made, actions: [...made.actions, ...named.actions] };
}
/**
 * Move a row to a group (DESIGN-UI.md → Groups): the values of `field` on the
 * node it shows — where its group is read from, a reference's target — become
 * `value`, or none for "No <field>". A row already in that group (its first
 * value is `value`, or it holds none and `value` is null) is left as it is,
 * so nothing is written (null); so is a reference whose target is gone,
 * which has no content to move (`contentOf`).
 */
export function planMoveToGroup(
  n: WireNode[],
  id: string,
  field: string,
  value: PropValue | null,
): PlannedMutation | null {
  const content = contentOf(n, id);
  if (content === null) return null;
  const first = content.props[field]?.[0] ?? null;
  if (JSON.stringify(first) === JSON.stringify(value)) return null;
  return planReplaceField(n, content.id, field, value === null ? [] : [value]);
}
