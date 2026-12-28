/**
 * What the page asks the server of Trash (DESIGN-UI.md → Trash): what is said
 * of the nodes a person may delete for good, and the deletion once they say
 * so. Both are the server's to answer, since the page's copy may be behind it.
 */
import { Predicate } from "effect";
import type { z } from "zod";
import type { ActionInvocation } from "@kb/contracts";
import { nodePurgeDef, trashListDef } from "@kb/operations";
import { failureText } from "@kb/ui-sdk";
import { invoke, invokeSettled } from "@/session/runtime";

export type TrashShown = z.infer<typeof trashListDef.outputSchema>;

/** Whether the server refused since a node it was asked of has gone, has changed or is out of Trash. */
const isBehind = (code: string): boolean => code === "not_found" || code === "conflict";

/**
 * What the server says of `ids`, or, where one of them is in Trash no more,
 * which one that is.
 */
export async function shownOfTrash(
  ids: readonly string[],
): Promise<TrashShown | { readonly gone: string }> {
  const receipt = await invoke(trashListDef.id, { ids });
  if (receipt.status === "succeeded") return trashListDef.outputSchema.parse(receipt.output);
  const { code, details } = receipt;
  const about = Predicate.isObject(details) ? details.id : undefined;
  const gone = ids.find((id) => id === about);
  if (isBehind(code) && gone !== undefined) return { gone };
  throw new Error(failureText(receipt));
}

/**
 * Delete for good what `call` was shown (`node.purge`). Answers how many
 * nodes went, or null when what it was shown is no longer so, and nothing
 * went; any other refusal throws.
 */
export async function purge({ id, input, seen }: ActionInvocation): Promise<number | null> {
  const { receipt } = await invokeSettled({ id, input, ...(seen === undefined ? {} : { seen }) });
  if (receipt.status === "succeeded")
    return nodePurgeDef.outputSchema.parse(receipt.output).deleted;
  if (isBehind(receipt.code)) return null;
  throw new Error(failureText(receipt));
}

/** The nodes a call to delete for good is of. */
export const purgedBy = ({ input }: ActionInvocation): readonly string[] =>
  nodePurgeDef.inputSchema.parse(input).ids;
