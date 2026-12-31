/**
 * The page's one write path (DESIGN-UI.md → Mutations): every write a
 * surface makes to the graph, each an optimistic local write the server then
 * confirms, recorded for undo. The shell implements it (`actions/mutations`)
 * and the page's `BrowserHost` carries it (`writes`), so a feature's UI
 * writes through the same path as the shell's own surfaces, and a test host
 * stands in for it.
 *
 * A write that cannot be made says why itself (a toast) and resolves; none
 * rejects for a refusal.
 */
import type { FieldType, Writable } from "@kb/model";
import type { FrameViewKey, ViewConfig, ViewFilter, ViewKey } from "@kb/views";
import type { RefCreation } from "./refs";
import type { CaretSpot, PageHistory } from "./text-history";
import type { PropValue } from "./types";

/** Where moved rows land: under `parent` (null: the top level), after the sibling `after` (null: first; absent: at the end). */
export interface MovePlace {
  readonly parent: string | null;
  readonly after?: string | null;
}

/** A view node to make from settings: what `view.propose` checks. */
export interface ViewProposal {
  readonly view: ViewKey<unknown>;
  readonly params: Readonly<Record<string, unknown>>;
  /** The node it is shown for, which names it among its views. */
  readonly host?: string;
  readonly text?: string;
}

/**
 * The new view node's id, or why the proposal was refused. The page's write
 * path has told the person already, as it tells every refused write, so a
 * caller does not tell it again.
 */
type ProposedView = { readonly id: string } | { readonly refused: string };

/** What `PageWrites.addTree` made: the ids, in tree order, and the words of it that stayed text. */
export interface AddedTree {
  readonly ids: readonly string[];
  readonly text: readonly { readonly kind: "tag" | "field" | "ref"; readonly text: string }[];
}

/** The tags and values a new node holds from the start, in the write that makes it. */
export interface HeldFromStart {
  readonly tags: readonly string[];
  readonly props: readonly { readonly field: string; readonly value: PropValue }[];
}

/**
 * What a row a split makes holds from the start, told where it goes, `under`
 * the row split or beside it, and the text it takes: null when it could be
 * no row there, which is said, and then nothing is split.
 */
export type HeldBySplit = (row: {
  readonly under: boolean;
  readonly text: string;
}) => HeldFromStart | null;

/** An empty row (`isEmptyRow`) that a tree takes the place of, and what it was made with. */
export interface TakenRow {
  readonly id: string;
  readonly madeWith: HeldFromStart["props"];
}

/** What `addMatchingNode` gives the node it mints: `node.add`'s place and carriers. */
export interface MatchingAdd extends HeldFromStart {
  /** Null means the workspace root. Omission uses the capture target. */
  readonly parent?: string | null;
  /** Its text; empty when left out, for the person to write. */
  readonly text?: string;
}

/**
 * How long the page waits for the next write of a run (typed text, a
 * document's edits) before it sends the last one.
 */
export const RUN_PAUSE_MS = 280;

/** A document one field of a node holds, as its editor writes it whole (a canvas's): `PageWrites.writeDocument`. */
export interface DocumentWrite {
  readonly nodeId: string;
  readonly fieldId: string;
  /** What the field held when the edit was made. */
  readonly from: readonly PropValue[];
  readonly to: PropValue;
  /**
   * `theirs`, what another writer left in the field meanwhile, with the edit
   * from `from` to `to` made on it.
   */
  readonly rebase: (
    from: readonly PropValue[],
    to: PropValue,
    theirs: readonly PropValue[],
  ) => PropValue;
  /** What the same act writes on another node: a relation the edit made or removed. */
  readonly also?: {
    readonly nodeId: string;
    readonly set?: readonly { readonly field: string; readonly value: PropValue }[];
    readonly unset?: readonly { readonly field: string; readonly value?: PropValue }[];
  };
}

/** What an editor shows of its own as the page writes for it, for Undo and Redo to bring back. */
export interface EditShowing {
  /** Note what is shown now. Asked as a write begins, and as an undo or a redo is pressed. */
  readonly mark: () => number;
  /** A write begun at `made` was taken back or made again, by a press at `asked`. */
  readonly show: (made: number, asked: number) => void;
}

/** A way a row is arranged: under the row above it, out beside its parent, past the row above or the one below. */
export type RowWay = "in" | "out" | "up" | "down";

export interface PageWrites {
  /** Lend writes to one editor. All page undo and redo commands now step
   * that handle's history. Closing it resumes the page's earlier history.
   * An editor that shows one thing at a time says which with `showing`. */
  readonly beginEdit: (showing?: EditShowing) => { writes: PageWrites; close: () => void };
  readonly inEdit: () => boolean;
  /** Run a local family write as one undo step. Reads and server-only actions return false without sending. */
  readonly writeAction: (id: string, input: unknown) => Promise<boolean>;
  /**
   * A keystroke's text: local text action first; coalesce its ordered remote
   * confirmation. While a row is edited its text undo is the editor's own;
   * once it is left, what was typed is a step of the page's history.
   */
  readonly updateNodeContent: (id: string, content: string) => Promise<void>;
  /**
   * One edit of a document: made here at once, and sent as the last of its
   * run, as typed text is. It is no step of the page's undo, since the
   * document's editor keeps its own. When the server's field holds something
   * other than `from` by then, the edit is made again on that (`rebase`).
   * Answers whether it was made here.
   */
  readonly writeDocument: (write: DocumentWrite) => Promise<boolean>;
  /**
   * A command's text, written whole outside the editor (Remove reference…):
   * one write and one undo step, as every other command's write is. Answers
   * whether it was written. `expectedText` is the text it was worked out
   * from, when that was read before the write: another one by then refuses it.
   */
  readonly setNodeText: (id: string, text: string, expectedText?: string) => Promise<boolean>;
  /**
   * Add a node made with no chosen place (⌘K "Add node" with nothing
   * selected, a picker's new top-level target): it goes under the capture
   * target (`capturePlace`), the top level when no family provides one.
   */
  readonly captureNode: (text: string, newId?: string) => Promise<boolean>;
  /** Add a node under `parentId` (null: the top level), after its children. */
  readonly addChildNode: (
    parentId: string | null,
    text: string,
    newId?: string,
  ) => Promise<boolean>;
  /**
   * Mint a real empty node at once (root, first child, or after sibling),
   * holding `held` (DESIGN-UI.md → Adding to a frame), and activate it at
   * offset 0, through the plan's focus. Returns its id, or null when refused.
   * The editor is told of the row before it opens it (`markTransient`);
   * whether one left empty is pruned is the editor's rule, not the write's.
   */
  readonly createEmptyNode: (
    parentId: string,
    afterSiblingId: string | null,
    held?: HeldFromStart,
  ) => Promise<string | null>;
  /** The same, directly ABOVE the anchor, among its siblings ('O' key). */
  readonly createEmptyNodeBefore: (
    beforeId: string,
    held?: HeldFromStart,
  ) => Promise<string | null>;
  /**
   * Mint a node, empty unless named, that carries what it was asked for, as one
   * `node.add` (one undo step): under `parent`, else where captures go
   * (DESIGN-UI.md → Adding to a frame). Its id, or null when refused. The
   * caller opens it where it draws it, which only the caller knows.
   */
  readonly addMatchingNode: (add: MatchingAdd) => Promise<string | null>;
  readonly addTagField: (tagId: string, fieldId: string) => Promise<void>;
  readonly removeTagField: (tagId: string, fieldId: string) => Promise<void>;
  readonly setTagColor: (tagId: string, color: string | null) => Promise<void>;
  readonly setFieldType: (fieldId: string, fieldType: FieldType) => Promise<void>;
  readonly addFieldTargetTag: (fieldId: string, tagId: string) => Promise<void>;
  readonly removeFieldTargetTag: (fieldId: string, tagId: string) => Promise<void>;
  readonly setFieldTargetQuery: (fieldId: string, edn: string | null) => Promise<void>;
  /**
   * Split the row's text at `cursor` into it and a new row (`"end"`: only
   * the new row), and edit the new row; at the start of its text the row
   * keeps its text and the caret, and the new row is an empty one above it.
   * `instanceKey` is the row instance the caret was in: the new row is
   * edited where it is drawn beside or under that one, which a row under a
   * query result or a reference names and its node alone does not. The new
   * row holds what `held` answers for it. The editor is told of the row
   * before it opens it, as `createEmptyNode` tells it. Answers the new row,
   * or null when none is made.
   */
  readonly splitNode: (
    id: string,
    cursor: number | "end",
    instanceKey?: string,
    held?: HeldBySplit,
  ) => Promise<string | null>;
  /**
   * Delete the node and its subtree. Answers whether it landed: false when
   * the commit refused it, so a caller that moves the selection past the row
   * moves it only when the row went. `caret` is where the caret goes once the
   * row is gone. A row left with only what it was made with (`madeWith`) is
   * not kept in Trash.
   */
  readonly deleteNode: (
    id: string,
    caret?: CaretSpot,
    madeWith?: HeldFromStart["props"],
  ) => Promise<boolean>;
  /**
   * Take a node that is in Trash by itself out of it (`node.restore`), back
   * where it was, or under `to` (null: the top level). One with no place to go
   * back to is given one (`restoreNodes`). Answers whether it landed.
   */
  readonly restoreNode: (id: string, to?: string | null) => Promise<boolean>;
  /**
   * Bring the place `id`, which a family files things in by itself, out of
   * Trash if it is there, and say what came out: asked right before the
   * write that files something in it (DESIGN.md → Removal, "A place kb
   * chooses is never in Trash"). A write of its own and no undo step, so
   * taking back what is filed there leaves the place out. False when it was
   * refused, which is said.
   */
  readonly readyPlace: (id: string) => Promise<boolean>;
  /**
   * Delete a line whose text was a gesture's draft (`>` and a field's name),
   * which its undo brings back empty. The write is done, and is a step, once
   * the server has taken it.
   */
  readonly consumeDraft: (id: string) => Promise<boolean>;
  /**
   * Merge the next row into this one (Delete at the end of a row).
   */
  readonly mergeNextIntoThis: (thisId: string, nextId: string) => Promise<void>;
  /**
   * Backspace-merge: into `previousId`, the node its caller draws directly
   * above (r1 D09), else into the previous node of the graph.
   */
  readonly mergeWithPrevious: (id: string, previousId?: string | null) => Promise<void>;
  /**
   * Tab-indent a block: `ids`, one run of siblings in order (a row is a
   * block of one), under the sibling before it. The target parent is
   * auto-expanded BEFORE focus restore so the reparented row never vanishes
   * into a collapsed container (r1 D05), and the caret returns to its exact
   * character offset in the block's first row (spec §3.1). A block that is
   * not one run of siblings is told so and left.
   */
  readonly indentNodes: (ids: readonly string[], cursor?: number) => Promise<void>;
  /** Shift+Tab outdent a block, after its parent; the caret stays at its exact offset (spec §3.1). */
  readonly outdentNodes: (ids: readonly string[], cursor?: number) => Promise<void>;
  /**
   * Whether row `id` has a place to go that way, by the rule of the write that
   * would take it there, and no lock keeps the list it leaves or joins: what a
   * control that shows whether it can act asks first.
   */
  readonly mayMove: (id: string, way: RowWay) => boolean;
  /** Move a block one step up: the sibling above it goes below it. */
  readonly moveNodesUp: (ids: readonly string[]) => Promise<void>;
  /** Move a block one step down: the sibling below it goes above it. */
  readonly moveNodesDown: (ids: readonly string[]) => Promise<void>;
  /**
   * Move rows anywhere (DESIGN-UI.md → Outline editor, "A row moves
   * anywhere"): `ids`, in order, under `place.parent`, after `place.after`
   * (null: first; absent: at the end), as one write. With
   * `leaveReferences`, a reference to each row stays where it was. Answers
   * the references made, or null when nothing moved (the place is under a
   * row moved, or the rows are there already).
   */
  readonly moveNodes: (
    ids: readonly string[],
    place: MovePlace,
    leaveReferences?: boolean,
  ) => Promise<{ readonly references: readonly string[] } | null>;
  /**
   * Make the writes `gesture` makes through `writes`, the page's writes it
   * is handed, one write (DESIGN-UI.md → Outline
   * editor, "A selection is a range of rows"): each is planned when it is
   * made, against the graph as the gesture found it, and they are sent
   * together as one `node.batch` call when it ends, recorded as one undo
   * step. A write inside answers that it was taken (`true`, or the id it
   * will make) before it lands. The batch says why and answers null if it
   * is refused. Only the writes the gesture waits for are part of it. A `together`
   * inside another is part of the outer one.
   */
  readonly together: <T>(gesture: (writes: PageWrites) => Promise<T>) => Promise<T | null>;
  /**
   * Make a view node from settings through `view.propose`, the one check of
   * a proposed view, as one write and one undo step (or part of the
   * gesture's): its id, or why it was refused.
   */
  readonly proposeView: (proposal: ViewProposal) => Promise<ProposedView>;
  /**
   * The page's undo and redo stacks now, newest last: every write of the
   * page's, and what was typed in every row but the one being edited. Each
   * entry is an identity that stays the same as it moves between them: what
   * a row's own history ties its steps to (`lib/text-history.ts`).
   */
  readonly history: () => PageHistory;
  /** D19: undo through inverse invocations of the same shared actions. */
  readonly undo: () => Promise<boolean>;
  /** D19: redo the last undone mutation. */
  readonly redo: () => Promise<boolean>;
  readonly updateProp: (
    nodeId: string,
    fieldId: string,
    value: PropValue,
    oldValue?: PropValue,
  ) => Promise<void>;
  readonly removeProp: (nodeId: string, fieldId: string, value?: PropValue) => Promise<void>;
  /**
   * Give the node's field a value: `value` while it holds none, else the one
   * it holds. The commit checks the field still holds a value or none as read
   * (`node.update`'s `requireUnset` and `requireSet`), so a batch that relies
   * on the value is refused whole when another writer moved it.
   */
  readonly initializeProp: (nodeId: string, fieldId: string, value: PropValue) => Promise<void>;
  /**
   * Mint a node a ref field may point at, named `name`, where the field's
   * declaration says a new target goes (`refCreationOf`): a child of the
   * field for an option, a node carrying the field's target tag, or a
   * top-level node for an open field. Returns its id, or null when refused.
   */
  readonly createRefTarget: (creation: RefCreation, name: string) => Promise<string | null>;
  readonly addTag: (nodeId: string, tagId: string) => Promise<void>;
  readonly removeTag: (nodeId: string, tagId: string) => Promise<void>;
  readonly defineField: (name: string) => Promise<string | null>;
  /**
   * Promote an existing node to a supertag.
   *
   * `sys.f.type` is the kind slot and it is multi-valued, so this appends the
   * `sys.tag` kind and leaves any tags the node already carries alone. The
   * node stays where it is: a tag is a node like any other, in the outline
   * as before.
   */
  readonly makeSupertag: (nodeId: string) => Promise<boolean>;
  /**
   * Mint a tag called `name`, extending `parents` in order (`sys.f.extends`),
   * as one write: its id, or null when the write did not land.
   */
  readonly defineTag: (name: string, parents?: readonly string[]) => Promise<string | null>;
  /**
   * Toggle the boxes of `nodeIds` together (DESIGN-UI.md → A tag's box):
   * every one checked while any is unchecked, else every one unchecked, as
   * one write; a node with no box is left out. False, said with a toast,
   * when none of them has a box.
   */
  readonly toggleChecks: (nodeIds: readonly string[]) => Promise<boolean>;
  /**
   * Pin / unpin `nodeIds` together for the sidebar's Pinned section: the
   * ones not pinned are pinned while any is not, else each is unpinned.
   *
   * Pinning is *listing* (see lib/pinned): the toggle adds or removes a
   * contextual reference under the seeded `pinned` node, which it makes again
   * when the person deleted it, and nothing here is bespoke — `node.add`
   * with one ref prop, `node.delete` for the row.
   *
   * Nothing is written to the target, so pinning a system node writes no
   * system node: pointing a reference at one is the person's.
   */
  readonly togglePins: (nodeIds: readonly string[]) => Promise<boolean>;
  /**
   * W6a: store a file's bytes as an asset through `asset.upload`, the one
   * way bytes enter `.kb/assets/`; the `assets/…` path that markdown and a
   * canvas image both reference it by, or null (told by a toast) when it
   * could not be stored.
   */
  readonly uploadAsset: (file: File) => Promise<string | null>;
  /**
   * W6a: upload a file (`uploadAsset`), then append `![alt](assets/…)`
   * markdown to the node text.
   */
  readonly attachFileToNode: (nodeId: string, file: File) => Promise<boolean>;
  /**
   * Add a tree of nodes, written as text in outline format `format`
   * (DESIGN.md → Outline formats), through `node.addTree`, in one
   * transaction: under `parent` (null, the top level) at `position`
   * (omitted, the end). A tag, a field or a reference that is not here stays
   * text (`unresolved: "text"`). `over` is an empty row that the tree
   * takes the place of: once the tree is taken it goes, unless it holds
   * something by then. One undo step takes all of it back. Null when it is
   * refused, here or by the server, which the write has said.
   */
  readonly addTree: (
    tree: string,
    format: string,
    place: {
      readonly parent: string | null;
      readonly position?: number;
      readonly over?: TakenRow;
    },
  ) => Promise<AddedTree | null>;
  /** W4: root node tagged #query with a starter sys.f.query definition. */
  readonly newQueryNode: (text?: string) => Promise<string | null>;
  /** Make `viewId` `hostId`'s default view: move it first in the host's `sys.f.views`. */
  readonly makeDefaultView: (hostId: string, viewId: string) => Promise<void>;
  /** Show a frame's children in `view`: its frame view node names the view's option. */
  readonly setFrameView: (frameId: string, view: FrameViewKey) => Promise<void>;
  readonly replaceField: (nodeId: string, fieldId: string, values: PropValue[]) => Promise<void>;
  /**
   * Store one of a frame's view settings on its frame view node, written by
   * the setting's slot (`frameSettingWrite`), so it reads back as written.
   */
  readonly setFrameSetting: <K extends keyof ViewConfig>(
    frameId: string,
    key: K,
    value: Writable<ViewConfig[K]>,
  ) => Promise<void>;
  readonly toggleViewSort: (frameId: string, fieldId: string) => Promise<void>;
  readonly setColumnWidth: (frameId: string, fieldId: string, widthPx: number) => Promise<void>;
  readonly addViewFilter: (frameId: string, filter: ViewFilter) => Promise<void>;
  readonly removeViewFilter: (frameId: string, filter: ViewFilter) => Promise<void>;
  /**
   * Move a row to a group of a grouped view (DESIGN-UI.md → Groups): the
   * values of `fieldId` on the node it shows (`shownNode`: a reference's
   * target, which its group is read from) become `value`, or none for
   * "No <field>", in one write; a row already in that group is left as it
   * is. The one way a drag or a key moves a row between groups.
   */
  readonly moveToGroup: (nodeId: string, fieldId: string, value: PropValue | null) => Promise<void>;
}
