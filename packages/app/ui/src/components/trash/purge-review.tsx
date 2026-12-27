/**
 * The review of a call that deletes for good what is in Trash
 * (DESIGN-UI.md → Trash): what goes, who still refers to it, what cannot go
 * and why, and, where it is asked again, what changed since it was shown.
 * Every word of it is `trash.list`'s, the answer `kb rm --purge` prints.
 */
import type { ActionInvocation } from "@kb/contracts";
import { type ApprovalView, browserHost, refNameIn } from "@kb/ui-sdk";
import { purgedBy, shownOfTrash, type TrashShown } from "@/actions/trash";
import { PurgeEvidence } from "./purge-evidence";

const NOTHING: TrashShown = { on: true, items: [] };

/**
 * What the server says of those of `ids` that can go, taken together, and
 * those that cannot. It asks again without the ones refused, since who refers
 * to the rest, and whether one of them can go, is a matter of what goes with it.
 */
async function readGoing(
  ids: readonly string[],
  stays: TrashShown["items"] = [],
): Promise<{ readonly shown: TrashShown; readonly stays: TrashShown["items"] }> {
  if (ids.length === 0) return { shown: NOTHING, stays };
  const shown = await shownOfTrash(ids);
  const refused = shown.items.filter((item) => item.refused !== null);
  if (refused.length === 0) return { shown, stays };
  const going = shown.items.flatMap((item) => (item.refused === null ? [item.id] : []));
  return readGoing(going, [...stays, ...refused]);
}

/**
 * Read what the server says of the nodes the call names that are in Trash
 * still. The approval is of those that can go, holding what was shown of them
 * (`seen`), which is what the commit is held to. A call that holds a `seen`
 * already was refused by it: what differs from it now is what changed. Null
 * for a call a person did not make on this page, which is reviewed as any other.
 */
export async function readPurge(invocation: ActionInvocation): Promise<ApprovalView | null> {
  if (invocation.actor !== "human") return null;
  const ids = purgedBy(invocation);
  const schema = browserHost().schema();
  const there = ids.filter((id) => schema.trashRootOf(id) !== undefined);
  const { shown, stays } = await readGoing(there);
  const { items, seen } = shown;
  const before = invocation.seen?.gone;
  const changed =
    before === undefined
      ? []
      : [
          ...ids.filter((id) => !there.includes(id)),
          ...Object.entries(seen?.gone ?? {}).flatMap(([id, digest]) =>
            before[id] === digest ? [] : [id],
          ),
        ];
  return {
    content: (
      <PurgeEvidence
        shown={shown}
        stays={stays}
        changed={changed.map((id) => ({ id, text: refNameIn(schema, id) }))}
      />
    ),
    approveLabel: items.length === 0 ? null : "Delete for good",
    destroys: true,
    invocation: {
      ...invocation,
      input: { ids: items.map(({ id }) => id) },
      ...(seen === undefined ? {} : { seen }),
    },
  };
}
