/**
 * A document written whole (`PageWrites.writeDocument`) as the push lane
 * carries it: the update that writes it, what it was made from, and that
 * update made again on what another writer left there meanwhile (DESIGN-UI.md
 * → Replica sync → Push lane).
 */
import { Equal, Predicate } from "effect";
import { z } from "zod";
import { type ActionRequest, NodeUpdateInputSchema, WireNodeSchema } from "@kb/contracts";
import { own, type PropValue, type Seen, seenOf } from "@kb/model";
import type { DocumentWrite } from "@kb/ui-sdk";
import { postAction } from "@/api/action";
import type { Again } from "./push-lane";

/** One edit of a document: its place, what it was made from, and what it is to be. */
type DocumentEdit = Pick<DocumentWrite, "nodeId" | "fieldId" | "from" | "to">;

export const documentUpdate = ({ nodeId: id, fieldId: field, to: value }: DocumentEdit) => ({
  id: "node.update",
  input: { id, unsetProps: [{ field }], setProps: [{ field, value }] },
});

/** A node as `node.get` answers it, as far as an edit of its document reads it. */
const HolderSchema = WireNodeSchema.pick({ id: true, text: true, props: true });

/** What an edit of a document on `node` takes the place of: the one it was made from, whatever the node holds now. */
export function sawDocument(
  node: z.infer<typeof HolderSchema>,
  { fieldId, from, to }: DocumentEdit,
): Seen | undefined {
  const holding = (values: readonly PropValue[]) => ({
    ...node,
    props: { ...node.props, [fieldId]: [...values] },
  });
  return seenOf([{ before: holding(from), after: holding([to]) }]);
}

/** The calls of `input`, when it is a batch's (`oneWrite`). */
const callsOf = (input: unknown): readonly { readonly input: unknown }[] | null =>
  Predicate.hasProperty(input, "calls") && Array.isArray(input.calls) ? input.calls : null;

/** The document `sent` writes, itself or first in its batch. */
function documentIn({ input }: ActionRequest): PropValue | undefined {
  const calls = callsOf(input);
  const { data } = NodeUpdateInputSchema.safeParse(calls === null ? input : calls[0]?.input);
  return data?.setProps?.[0]?.value;
}

/** `sent` making `edit`, which saw `seen`, in place of the one it made. */
function remade(sent: ActionRequest, edit: DocumentEdit, seen: Seen | undefined): ActionRequest {
  const { input } = documentUpdate(edit);
  const calls = callsOf(sent.input);
  return {
    ...sent,
    input: calls === null ? input : { calls: [{ ...calls[0], input }, ...calls.slice(1)] },
    seen: {
      texts: { ...sent.seen?.texts, ...seen?.texts },
      values: { ...sent.seen?.values, ...seen?.values },
      gone: { ...sent.seen?.gone },
    },
  };
}

const ReadSchema = z.object({ node: HolderSchema });

/**
 * A document's write that met another writer's, made again on theirs, which
 * the server is asked for: the page still shows its own. Any other refusal
 * stands, and so does one of a document nobody else changed. `from` is what
 * the first edit of the run was made from.
 */
export function onTheirs({ nodeId, fieldId, from, rebase }: Omit<DocumentWrite, "to">): Again {
  let madeFrom = from;
  return async (sent, refused) => {
    const to = refused.code === "conflict" ? documentIn(sent) : undefined;
    if (to === undefined) return null;
    const read = await postAction({ id: "node.get", input: { id: nodeId, depth: 0 } });
    const { data } = ReadSchema.safeParse(read.status === "succeeded" ? read.output : null);
    if (data === undefined) return null;
    const theirs = own(data.node.props, fieldId) ?? [];
    if (Equal.equals(theirs, madeFrom)) return null;
    const edit = { nodeId, fieldId, from: theirs, to: rebase(madeFrom, to, theirs) };
    madeFrom = theirs;
    return remade(sent, edit, sawDocument(data.node, edit));
  };
}
