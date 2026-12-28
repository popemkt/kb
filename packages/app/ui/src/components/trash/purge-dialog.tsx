/**
 * The page's question before what is in Trash is deleted for good
 * (DESIGN-UI.md → Trash): the review of the person's own call
 * (`purge-review.tsx`), in the dialog every such review has.
 */
import { useState } from "react";
import type { ActionInvocation } from "@kb/contracts";
import { SYSTEM_IDS, walkUp } from "@kb/model";
import { ActionReviewDialog, browserHost, followToPage, nameIn, textOr, toast } from "@kb/ui-sdk";
import { nodePath } from "@kb/views";
import { purge, purgedBy } from "@/actions/trash";
import { paneSubjects } from "@/stores/page-commands";
import { useUiStore } from "@/stores/ui.store";
import { currentWorkspace } from "@/stores/workspace.store";

const close = () => useUiStore.getState().askPurge(null);

/** The panes that show one of `ids`, or a node under one. */
function panesOn(ids: readonly string[]): readonly string[] {
  const schema = browserHost().schema();
  const going = new Set(ids);
  return [...paneSubjects()].flatMap(([pane, shown]) => {
    const above = walkUp(shown, (id) => schema.get(id)?.parentId);
    return [...above].some((id) => going.has(id)) ? [pane] : [];
  });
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
    const left = panesOn(going);
    const deleted = await purge(call);
    if (deleted === null) return setInvocation({ ...call, input: { ids: purgedBy(invocation) } });
    close();
    const { focused, navigatePane } = currentWorkspace();
    for (const pane of left) navigatePane(pane, nodePath(SYSTEM_IDS.trash));
    if (left.includes(focused)) followToPage();
    toast(`Deleted ${going.length === 1 ? name : `${deleted} nodes`} for good`, "info");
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
