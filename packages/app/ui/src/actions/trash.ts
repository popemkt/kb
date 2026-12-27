/**
 * What the page asks the server of Trash (DESIGN-UI.md → Trash): what is said
 * of the nodes a person may delete for good, and the deletion once they say
 * so. Both are the server's to answer, since the page's copy may be behind it.
 */
import type { z } from "zod";
import type { ActionInvocation } from "@kb/contracts";
import { nodePurgeDef, trashListDef } from "@kb/operations";
import { failureText } from "@kb/ui-sdk";
import { invoke, invokeSettled } from "@/session/runtime";

export type TrashShown = z.infer<typeof trashListDef.outputSchema>;

/** What the server says of `ids`, each in Trash; it fails for one that is not. */
export async function shownOfTrash(ids: readonly string[]): Promise<TrashShown> {
  const receipt = await invoke(trashListDef.id, { ids });
  if (receipt.status === "failed") throw new Error(failureText(receipt));
  return trashListDef.outputSchema.parse(receipt.output);
}

/**
 * Delete for good what `call` was shown (`node.purge`). Answers false when
 * what it was shown is no longer so, and nothing went; any other refusal throws.
 */
export async function purge({ id, input, seen }: ActionInvocation): Promise<boolean> {
  const { receipt } = await invokeSettled({ id, input, ...(seen === undefined ? {} : { seen }) });
  if (receipt.status === "succeeded") return true;
  if (receipt.code === "conflict") return false;
  throw new Error(failureText(receipt));
}

/** The nodes a call to delete for good is of. */
export const purgedBy = ({ input }: ActionInvocation): readonly string[] =>
  nodePurgeDef.inputSchema.parse(input).ids;
