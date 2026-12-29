/**
 * Where ids are written in the nodes of a store, read as plain text and not
 * as references (DESIGN.md → Merge). An id is also written where nothing
 * reads one: in the EDN of a stored query, in the JSON a stored call sends,
 * in code. What must not lose a node something names asks this, so it can
 * find an id that is no reference, and misses none that is there.
 */
import { isWeakField } from "./field-type.ts";
import type { NodeId } from "./model.ts";
import type { StoredGraph } from "./store-state.ts";

/** Each id that is written, with the nodes that write it and the field each writes it in; null is the text. */
export type Written = ReadonlyMap<NodeId, ReadonlyMap<NodeId, ReadonlySet<NodeId | null>>>;

/**
 * Where any of `ids` is written in `nodes`: in a text, in a value, or as a
 * field a node has. A value of a field that does not keep what it names
 * (`isWeakField`) writes none, and being someone's child is no writing.
 */
export function writtenIn(
  nodes: Pick<StoredGraph, "get" | "values">,
  ids: ReadonlySet<NodeId>,
): Written {
  const written = new Map<NodeId, Map<NodeId, Set<NodeId | null>>>();
  const idsIn = readerOf(ids);
  const weak = new Map<NodeId, boolean>();
  const keeps = (field: NodeId): boolean => {
    const known = weak.get(field) ?? isWeakField(nodes.get(field));
    weak.set(field, known);
    return !known;
  };
  for (const { id: by, text, props } of nodes.values()) {
    const write = (id: NodeId, field: NodeId | null): void => {
      const writers = written.get(id) ?? new Map<NodeId, Set<NodeId | null>>();
      written.set(id, writers.set(by, (writers.get(by) ?? new Set()).add(field)));
    };
    for (const id of idsIn(text)) write(id, null);
    for (const [field, values] of Object.entries(props)) {
      if (ids.has(field)) write(field, field);
      if (!keeps(field)) continue;
      for (const { t, v } of values) {
        if (typeof v !== "string") continue;
        for (const id of t === "ref" ? [v].filter((one) => ids.has(one)) : idsIn(v))
          write(id, field);
      }
    }
  }
  return written;
}

/** How much of an id's beginning a text is searched for. The ids kb mints within a year share this much. */
const HEAD = 3;

/** Reads which of `ids` a text holds, searching it once for all that begin alike. */
function readerOf(ids: ReadonlySet<NodeId>): (text: string) => ReadonlySet<NodeId> {
  const sizes = new Map<string, Set<number>>();
  for (const id of ids) {
    const head = id.slice(0, HEAD);
    if (head !== "") sizes.set(head, (sizes.get(head) ?? new Set()).add(id.length));
  }
  return (text) => {
    const found = new Set<NodeId>();
    for (const [head, lengths] of sizes)
      for (let at = text.indexOf(head); at !== -1; at = text.indexOf(head, at + 1))
        for (const length of lengths) {
          const id = text.slice(at, at + length);
          if (ids.has(id)) found.add(id);
        }
    return found;
  };
}
