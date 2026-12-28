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
import { SYSTEM_IDS, trashProvenanceOf } from "@kb/model";
import { browserHost } from "../host";
import { capturePlace } from "./capture-target";
import { asOneWrite } from "./command-point";
import { nameIn } from "./contextual-ref";
import type { PageWrites } from "./page-writes";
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

/** Whether `id` is in Trash now. */
const inTrash = (id: string): boolean => browserHost().schema().trashRootOf(id) !== undefined;

/**
 * Delete `ids`, none under another, as one write through `writes`, and say
 * what became of them: a store whose Trash is on keeps them there. Answers
 * whether they went: a refused delete leaves every one of them. `caret` is
 * where the caret goes once they are gone.
 *
 * Those in Trash already are deleted for good, which the person is asked
 * about first (`BrowserHost.askPurge`) and which is no write of this one's.
 */
export async function deleteNodes(
  writes: PageWrites,
  ids: readonly string[],
  caret?: CaretSpot,
): Promise<boolean> {
  const host = browserHost();
  const asked = ids.filter(inTrash);
  if (asked.length > 0) host.askPurge(asked);
  const going = ids.filter((id) => !asked.includes(id));
  const [first, ...rest] = going;
  if (first === undefined) return false;
  const name = textOr(nameIn(host.schema(), first), "an empty node");
  const say = aboutToWrite();
  const landed = await asOneWrite(writes, going, (each) =>
    Promise.all(going.map((id) => each.deleteNode(id, caret))),
  );
  if (landed === null || landed.includes(false)) return false;
  // An empty row is in neither place.
  const kept = going.filter(inTrash).length;
  const gone = rest.length === 0 ? name : `${going.length} nodes`;
  say(kept > 0 ? wentTo("Moved", kept, SYSTEM_IDS.trash) : `Deleted ${gone}`, true);
  return true;
}

/** Whether a root in Trash has a place to go back to: the top level, or the node it was under, still there. */
function hasPlaceBack(id: string): boolean {
  const schema = browserHost().schema();
  const said = trashProvenanceOf(schema.get(id));
  return said !== undefined && (said.from === null || schema.has(said.from));
}

/**
 * Take `id` out of Trash, back where it was, or where a new node goes when
 * that is gone. That place is asked for first, as every capture asks: it can
 * be inside `id`, as today is inside this week, and asking for it then brings
 * `id` out itself.
 */
async function restoreOne(writes: PageWrites, id: string): Promise<boolean> {
  if (hasPlaceBack(id)) return writes.restoreNode(id);
  const place = await capturePlace();
  return place !== null && (!inTrash(id) || (await writes.restoreNode(id, place.parent)));
}

/**
 * Take `ids`, each in Trash by itself, out of it, back where they were, and
 * say where they went, which the page they left does not show. They go as one
 * write; where one has no place left to go back to, each is a write of its
 * own, since a place is chosen for one node at a time. Answers whether they went.
 */
export async function restoreNodes(writes: PageWrites, ids: readonly string[]): Promise<boolean> {
  const say = aboutToWrite();
  if (ids.every(hasPlaceBack)) {
    const landed = await asOneWrite(writes, ids, (each) =>
      Promise.all(ids.map((id) => each.restoreNode(id))),
    );
    if (landed === null || landed.includes(false)) return false;
  } else {
    for (const id of ids) if (!(await restoreOne(writes, id))) return false;
  }
  const schema = browserHost().schema();
  const [parent = null, ...others] = new Set(ids.map((id) => schema.get(id)?.parentId ?? null));
  const back = `Restored ${ids.length} nodes`;
  say(others.length === 0 ? wentTo("Restored", ids.length, parent) : back, false);
  return true;
}
