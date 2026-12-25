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
import { browserHost } from "../host";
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

/**
 * Delete `ids`, none under another, as one write through `writes`, and say
 * so. Answers whether they went: a refused delete leaves every one of them.
 * `caret` is where the caret goes once they are gone.
 */
export async function deleteNodes(
  writes: PageWrites,
  ids: readonly string[],
  caret?: CaretSpot,
): Promise<boolean> {
  const [first, ...rest] = ids;
  if (first === undefined) return false;
  const name = textOr(nameIn(browserHost().schema(), first), "an empty node");
  const say = aboutToWrite();
  const landed = await asOneWrite(writes, ids, (each) =>
    Promise.all(ids.map((id) => each.deleteNode(id, undefined, caret))),
  );
  if (landed === null || landed.includes(false)) return false;
  say(rest.length === 0 ? `Deleted ${name}` : `Deleted ${ids.length} nodes`, true);
  return true;
}
