/** How an answer says that the node it is about is in Trash (DESIGN.md → Removal). */
import { z } from "zod";
import { type InTrash, inTrashOf, type NodeId, type StoredGraph } from "@kb/model";

/** How the node an answer is about is in Trash, by ids alone: a script may read a node and not its root. */
export const InTrashSchema = z
  .object({
    root: z.string().describe("the node that was put there: this one, or one it is under"),
    at: z.string().nullable().describe("the day it was put there; null when nothing says"),
    from: z
      .string()
      .nullable()
      .describe(
        "the node root was under; null for the top level, or with no at, when nothing says",
      ),
  })
  .optional()
  .describe("how the node is in Trash; absent when it is not there");

/** How `id` is in Trash as an answer says it, by {@link InTrashSchema}. */
export function sayingInTrash(stored: StoredGraph, id: NodeId): { inTrash?: InTrash } {
  const inTrash = inTrashOf(stored, id);
  return inTrash === undefined ? {} : { inTrash };
}
