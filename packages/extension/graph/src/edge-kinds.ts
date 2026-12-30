/**
 * The relationships a graph can draw as links, and which it draws or walks
 * when nothing says: one default for every graph (a lens, a neighbourhood, a
 * trace on the page), so what one shows the others know of.
 */
import { EdgeKindSchema } from "@kb/contracts";
import { SYSTEM_IDS } from "@kb/model";
import { Schema } from "effect";

export type EdgeKind = "mention" | "child" | "ref-prop" | `prop:${string}`;

export const isEdgeKind: (kind: string) => kind is EdgeKind = Schema.is(EdgeKindSchema);

/**
 * A node's tags as links. A tag is already the node's colour and its chip,
 * and drawn as a link it makes a hub of every tag, so it is a kind of its own
 * that a graph draws when it names it, not one of the reference fields.
 */
export const TAG_EDGE_KIND = `prop:${SYSTEM_IDS.typeField}` as const;

/** A node's creation-record ref is origin metadata, not a graph relation. */
const CREATED_BY_EDGE_KIND = `prop:${SYSTEM_IDS.createdByField}` as const;

/** What a graph draws unless it stores its own kinds: every relationship but the tag. */
export const DEFAULT_EDGE_KINDS: readonly EdgeKind[] = ["mention", "child", "ref-prop"];

/** Every relationship there is: what a read that looks for connections walks unless told otherwise. */
export const ALL_EDGE_KINDS: readonly EdgeKind[] = [...DEFAULT_EDGE_KINDS, TAG_EDGE_KIND];

/** Whether `kinds` draws an edge of `kind`: by its own name, or as one of all the reference fields. */
export function drawsEdgeKind(kinds: ReadonlySet<EdgeKind>, kind: EdgeKind): boolean {
  if (kinds.has(kind)) return true;
  return (
    kinds.has("ref-prop") &&
    kind.startsWith("prop:") &&
    kind !== TAG_EDGE_KIND &&
    kind !== CREATED_BY_EDGE_KIND
  );
}
