/**
 * What a delete or a move says once it is made (DESIGN-UI.md → Outline
 * editor, "A delete or a move can be taken back without a key").
 *
 * With a mouse the page is the answer: the row is gone, or stands where it
 * went, and ⌘Z takes it back, so words are for what the page does not show.
 * Where nothing hovers there is no key to undo with, so each is said, with
 * Undo beside it. That is decided here and nowhere else: a caller says what
 * its write did and whether the page shows it, and never asks what is
 * pointing.
 */
import {
  comesOutBefore,
  excerptOf,
  isTrashOn,
  keepsNothing,
  lockGestureRefusal,
  SYSTEM_IDS,
  trashProvenanceOf,
  walkUp,
} from "@kb/model";
import { browserHost } from "../host";
import { capturePlace } from "./capture-target";
import { asOneWrite } from "./command-point";
import { nameIn } from "./contextual-ref";
import type { PageWrites } from "./page-writes";
import type { SchemaIndex } from "./schema";
import { textOr } from "./text";
import type { CaretSpot } from "./text-history";
import { toast, type ToastAction } from "./toast";
import { nothingHovers } from "./viewport";

/** Say `message` about the write just made; `shown`, whether the page shows what it did. */
type SayMade = (message: string, shown: boolean) => void;

/**
 * Asked before a write, what says it once it is made. Undo on it takes back
 * what was written since it was asked, and goes once anything newer is. A
 * write still part of an open gesture (`PageWrites.together`) has no undo
 * step of its own to offer.
 */
export function aboutToWrite(): SayMade {
  const host = browserHost();
  const last = () => host.writes.history().undo.at(-1);
  const before = last();
  return (message, shown) => {
    const made = last();
    if (nothingHovers() && made !== before) {
      const undo: ToastAction = {
        label: "Undo",
        run: () => void host.writes.undo(),
        stands: () => last() === made,
        subscribe: host.graph.subscribe,
      };
      toast(message, "info", undo);
    } else if (!shown) toast(message, "info");
  };
}

/** What `count` rows that went to `parent` (null: the top level) say of it: "Moved 3 nodes to Plans". */
export function wentTo(verb: "Moved" | "Restored", count: number, parent: string | null): string {
  const where =
    parent === null ? "the top level" : textOr(nameIn(browserHost().schema(), parent), "a node");
  return `${count === 1 ? verb : `${verb} ${count} nodes`} to ${where}`;
}

/** Whether `id` is in Trash, by itself or with what it is under. */
const isInTrash = (id: string): boolean => browserHost().schema().trashRootOf(id) !== undefined;

/** Whether nothing of `ids` is lost when they are deleted together, so Trash gets none of them (DESIGN.md → Removal). */
function areEmpty(ids: readonly string[]): boolean {
  const { index } = browserHost().graph.state();
  if (index === null) return false;
  const going = new Map(ids.map((id) => [id, undefined]));
  const referrersOf = (id: string) => index.referrersOf([id]).get(id) ?? [];
  return ids.every((id) => keepsNothing(index.stored, id, { going, referrersOf }));
}

/** Whether a lock keeps one of `ids` where it is, from a person's `kind`; so it is with none. */
function isKept(kind: "delete" | "move", ids: readonly string[], schema: SchemaIndex): boolean {
  const nodeOf = (id: string) => schema.get(id);
  const isHeld = (id: string) =>
    lockGestureRefusal({ kind, id, parentId: nodeOf(id)?.parentId }, nodeOf) !== null;
  return ids.length === 0 || ids.some(isHeld);
}

/**
 * What {@link deleteNodes} would do with `ids`: how a control that calls it is
 * named (DESIGN-UI.md → Trash), and whether what it deletes is gone with no
 * more asked (`final`), where Trash keeps none of it. Null where a lock keeps
 * one of them, so no control offers it. A component reads it through its own
 * `schema` (`useGraphRead`), and follows it.
 */
export function deleteOf(
  ids: readonly string[],
  schema: SchemaIndex,
): { readonly label: string; readonly final: boolean } | null {
  if (isKept("delete", ids, schema)) return null;
  if (ids.every((id) => schema.trashRootOf(id) !== undefined))
    return { label: "Delete for good", final: false };
  if (isTrashOn(schema) && !areEmpty(ids)) return { label: "Move to Trash", final: false };
  return { label: ids.length > 1 ? "Delete nodes" : "Delete node", final: true };
}

/**
 * What {@link restoreNodes} would do with `ids`, as {@link deleteOf} says it of
 * a delete: null unless each is in Trash by itself and none is kept there by a
 * lock. One under another comes out with it, or alone by a move.
 */
export function restoreOf(
  ids: readonly string[],
  schema: SchemaIndex,
): { readonly label: string } | null {
  const isRoot = (id: string) => schema.trashRootOf(id) === id;
  return ids.every(isRoot) && !isKept("move", ids, schema) ? { label: "Restore" } : null;
}

/**
 * Delete `ids`, none under another, as one write through `writes`, and say
 * what became of them: a store whose Trash is on keeps them there. Answers
 * whether they went: a refused delete leaves every one of them. `caret` is
 * where the caret goes once they are gone.
 *
 * Where every one of them is in Trash already they are deleted for good, which
 * the person is asked about first (`BrowserHost.askPurge`) and which is no
 * write of this one's. Beside others, those are left where they are: they are
 * where this puts the rest.
 */
export async function deleteNodes(
  writes: PageWrites,
  ids: readonly string[],
  caret?: CaretSpot,
): Promise<boolean> {
  const host = browserHost();
  const going = ids.filter((id) => !isInTrash(id));
  const [first, ...rest] = going;
  if (first === undefined) {
    if (ids.length > 0) host.askPurge(ids);
    return false;
  }
  const name = textOr(nameIn(host.schema(), first), "an empty node");
  const say = aboutToWrite();
  const landed = await asOneWrite(writes, going, (each) =>
    Promise.all(going.map((id) => each.deleteNode(id, caret))),
  );
  if (landed === null || landed.includes(false)) return false;
  // An empty row is in neither place.
  const kept = going.filter(isInTrash).length;
  const gone = rest.length === 0 ? name : `${going.length} nodes`;
  say(kept > 0 ? wentTo("Moved", kept, SYSTEM_IDS.trash) : `Deleted ${gone}`, true);
  return true;
}

/** Whether a root in Trash has a place to go back to: the top level, or the node it was under, there still and not inside it now. */
function hasPlaceBack(id: string): boolean {
  const schema = browserHost().schema();
  const said = trashProvenanceOf(schema.get(id));
  if (said === undefined || said.from === null) return said !== undefined;
  return schema.has(said.from) && schema.trashRootOf(said.from) !== id;
}

/**
 * Where those of `ids` that have no place to go back to go: where a new node
 * does, or to the top level when that is in Trash itself. It is chosen once and
 * named for each, as a write of several chooses none (`node.batch`). Null when
 * nothing answered where, which the person was told.
 */
async function placesFor(
  ids: readonly string[],
): Promise<ReadonlyMap<string, string | null> | null> {
  const lost = ids.filter((id) => !hasPlaceBack(id));
  if (lost.length === 0) return new Map();
  const place = await capturePlace();
  if (place === null) return null;
  const parent = place.parent !== null && isInTrash(place.parent) ? null : place.parent;
  return new Map(lost.map((id) => [id, parent]));
}

/** `id`, a root in Trash, after every root that has to come out before it, from the first. */
function wayOut(id: string): readonly string[] {
  const schema = browserHost().schema();
  const before = (at: string) => comesOutBefore(schema.get(at), (of) => schema.trashRootOf(of));
  return [...walkUp(id, before)].toReversed();
}

/** Say why `id` cannot go back yet, with `wanting` it is to come out after, and offer all of `whole`. */
function sayHeldBack(
  writes: PageWrites,
  id: string,
  { wanting, whole }: { readonly wanting: readonly string[]; readonly whole: readonly string[] },
): void {
  const host = browserHost();
  const named = (at: string) => textOr(excerptOf(nameIn(host.schema(), at)), "an empty node");
  const [first = ""] = wanting;
  const under = trashProvenanceOf(host.schema().get(id))?.from ?? first;
  toast(`${named(id)} was under ${named(under)}, which is in Trash`, "error", {
    label: `Restore ${wanting.length === 1 ? named(first) : `${wanting.length} nodes`} too`,
    run: () => void restoreNodes(writes, whole),
    stands: () => whole.every((at) => host.schema().trashRootOf(at) === at),
    subscribe: host.graph.subscribe,
  });
}

/**
 * Take `asked`, each in Trash by itself, out of it, back where they were, and
 * say where they went, which the page they left does not show. One goes back
 * after what it was under; where that is in Trash and not asked for, nothing
 * goes, and what is said offers it too. They go as one write, so one undo puts
 * them all back, also where one has no place left to go back to and goes where
 * a new node does. Answers whether they went.
 */
export async function restoreNodes(writes: PageWrites, asked: readonly string[]): Promise<boolean> {
  const ids = [...new Set(asked.flatMap(wayOut))];
  const wanting = ids.filter((id) => !asked.includes(id));
  const held = asked.find((id) => wayOut(id).some((at) => wanting.includes(at)));
  if (held !== undefined) {
    sayHeldBack(writes, held, { wanting, whole: ids });
    return false;
  }
  const places = await placesFor(ids);
  if (places === null) return false;
  const say = aboutToWrite();
  const landed = await asOneWrite(writes, ids, (each) =>
    Promise.all(ids.map((id) => each.restoreNode(id, places.get(id)))),
  );
  if (landed === null || landed.includes(false)) return false;
  const schema = browserHost().schema();
  const [parent = null, ...others] = new Set(ids.map((id) => schema.get(id)?.parentId ?? null));
  const back = `Restored ${ids.length} nodes`;
  say(others.length === 0 ? wentTo("Restored", ids.length, parent) : back, false);
  return true;
}
