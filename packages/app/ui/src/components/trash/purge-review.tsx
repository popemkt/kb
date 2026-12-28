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

interface Going {
  readonly shown: TrashShown;
  /** What stays in Trash, each with why. */
  readonly stays: TrashShown["items"];
  /** What is in Trash no more. */
  readonly gone: readonly string[];
}

const NOTHING: Going = { shown: { on: true, items: [] }, stays: [], gone: [] };

/**
 * What the server says of those of `ids` that can go, taken together, with
 * those that cannot and those that are in Trash no more. It asks again without
 * these, since who refers to the rest, and whether one of them can go, is a
 * matter of what goes with it.
 */
async function readGoing(ids: readonly string[], found: Going): Promise<Going> {
  if (ids.length === 0) return { ...found, shown: NOTHING.shown };
  const shown = await shownOfTrash(ids);
  if ("gone" in shown) {
    const { gone } = shown;
    const rest = ids.filter((id) => id !== gone);
    return readGoing(rest, { ...found, gone: [...found.gone, gone] });
  }
  const refused = shown.items.filter((item) => item.refused !== null);
  if (refused.length === 0) return { ...found, shown };
  const going = shown.items.flatMap((item) => (item.refused === null ? [item.id] : []));
  return readGoing(going, { ...found, stays: [...found.stays, ...refused] });
}

/** What each node was called as a call was shown it, by the `seen` it holds: one that has gone since has no name but that. */
const namesShown = new WeakMap<object, ReadonlyMap<string, string>>();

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
  const isThere = (id: string): boolean => schema.trashRootOf(id) !== undefined;
  // What this page knows is there no more is not asked about; the server knows of the rest.
  const { shown, stays, gone } = await readGoing(ids.filter(isThere), {
    ...NOTHING,
    gone: ids.filter((id) => !isThere(id)),
  });
  const { items, seen } = shown;
  if (seen !== undefined)
    namesShown.set(
      seen,
      new Map([...ids, ...Object.keys(seen.gone)].map((id) => [id, refNameIn(schema, id)])),
    );
  const before = invocation.seen;
  const names = before === undefined ? undefined : namesShown.get(before);
  const changed =
    before === undefined
      ? []
      : [
          ...gone.filter((id) => before.gone[id] !== undefined),
          ...Object.entries(seen?.gone ?? {}).flatMap(([id, digest]) =>
            before.gone[id] === digest ? [] : [id],
          ),
        ];
  const nameOf = (id: string): string =>
    schema.get(id) === undefined ? (names?.get(id) ?? "") : refNameIn(schema, id);
  return {
    content: (
      <PurgeEvidence
        shown={shown}
        stays={stays}
        changed={changed.map((id) => ({ id, text: nameOf(id) }))}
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
