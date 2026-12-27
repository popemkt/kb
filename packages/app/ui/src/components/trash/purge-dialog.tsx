/**
 * The page's question before what is in Trash is deleted for good
 * (DESIGN-UI.md → Trash): the review of the person's own call
 * (`purge-review.tsx`), in the dialog every such review has.
 */
import { useState } from "react";
import type { ActionInvocation } from "@kb/contracts";
import { SYSTEM_IDS } from "@kb/model";
import {
  ActionReviewDialog,
  browserHost,
  followToPage,
  nameIn,
  navigate,
  textOr,
  toast,
} from "@kb/ui-sdk";
import { nodePath } from "@kb/views";
import { purge, purgedBy } from "@/actions/trash";
import { pageCommandApi } from "@/stores/page-commands";
import { useUiStore } from "@/stores/ui.store";

const close = () => useUiStore.getState().askPurge(null);

/** Whether `id` is one of `going`, or under one. */
function goesWith(going: ReadonlySet<string>, id: string): boolean {
  const schema = browserHost().schema();
  const seen = new Set<string>();
  for (let at: string | null = id; at !== null && !seen.has(at);) {
    if (going.has(at)) return true;
    seen.add(at);
    at = schema.get(at)?.parentId ?? null;
  }
  return false;
}

export function PurgeDialog({ ids }: { readonly ids: readonly string[] }) {
  // A call what was shown refuses is asked again as it was made, so the review says what changed.
  const [invocation, setInvocation] = useState<ActionInvocation>(() => ({
    id: "node.purge",
    actor: "human",
    input: { ids },
  }));
  async function answer(approved: boolean, call: ActionInvocation) {
    if (!approved) return close();
    const going = purgedBy(call);
    const [first = ""] = going;
    const name = textOr(nameIn(browserHost().schema(), first), "an empty node");
    const opened = pageCommandApi().paneSubjectId;
    const leaves = opened !== null && goesWith(new Set(going), opened);
    if (!(await purge(call)))
      return setInvocation({ ...call, input: { ids: purgedBy(invocation) } });
    close();
    if (leaves) {
      navigate(nodePath(SYSTEM_IDS.trash));
      followToPage();
    }
    toast(`Deleted ${going.length === 1 ? name : `${going.length} nodes`} for good`, "info");
  }
  return (
    <ActionReviewDialog
      title="Delete for good"
      invocation={invocation}
      answer={answer}
      close={close}
    />
  );
}
