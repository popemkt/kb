/**
 * Pinned nodes — the sidebar's Pinned section, and the ⌘K pin toggle.
 *
 * **Pinned is a list, not a mark.** The seeded `pinned` node's children are
 * contextual references (`sys.f.ref.target`) to the pinned nodes, and that list
 * *is* the section. Pin = add a child; unpin = remove it.
 *
 * This replaces a `pinned` supertag, and the reasons it replaces it are the
 * three things a tag could not give:
 *
 * - **Order is data.** A tag is a set; the sidebar had to invent an order and
 *   sorted by label, so "put my inbox at the top" was not expressible. Children
 *   are ordered, and the outline's existing drag-reorder writes that order —
 *   nothing in the sidebar had to learn about dragging.
 * - **One node kind, reused.** A pin is an ordinary contextual reference, the
 *   same node the outline already renders, backlinks already count, and ⌘K
 *   already mints. A tag would have been a second way to say "this node is
 *   mentioned over there".
 * - **Nothing is written to the pinned node.** A tag edits the node's kind slot,
 *   which is why the toggle used to refuse `sys.*` targets — pinning
 *   `sys.queries` was a *write* to it. Pointing at a node is not a write, so
 *   that restriction is gone with the mechanism that caused it.
 *
 * The old module argued the other way: a tag "costs the graph nothing until the
 * first pin mints it", and membership through `typeRefsOf` avoided reading badge
 * names back as truth. Both were true; neither was the question. The tag named
 * no concept — strip the tag and the node is unchanged, it is simply not in a
 * list any more — so `pinned` was sidebar membership wearing a supertag
 * (DESIGN.md → Kinds, roles and options). The seeded list node costs one row.
 *
 * Not to be confused with an ontology's explicit pins
 * (`sys.f.onto.member` + the Unpin control on the ontology page): different
 * field, different mechanism, same English word. Nothing here touches those.
 */
import type { SidebarNavItem } from "../components/sidebar-row";
import { trashedOf } from "./schema";
import type { NodeMap, OutlineNode } from "./types";
import { contextualTargetOf, refName, refStateOf, type RefState, SYSTEM_IDS } from "@kb/model";

/** What the list is read from: the page's nodes, or the stored ones a write is planned over. */
type ListNodes = ReadonlyMap<string, Pick<OutlineNode, "children" | "props">>;

/** Child ids of the Pinned list, in stored order. Empty when the person deleted it, in Trash or for good. */
export function pinnedRefIds(nodes: ListNodes): string[] {
  const list = nodes.get(SYSTEM_IDS.pinnedRoot);
  return list === undefined || trashedOf(nodes).has(SYSTEM_IDS.pinnedRoot) ? [] : list.children;
}

/**
 * The reference rows that pin `targetId`, in list order.
 *
 * Plural because nothing forbids pinning the same node twice — two rows is a
 * state the outline can reach directly — and unpinning has to clear all of
 * them, not the first one a scan happened to find.
 */
export function pinnedRefIdsFor(nodes: ListNodes, targetId: string): string[] {
  return pinnedRefIds(nodes).filter((id) => contextualTargetOf(nodes.get(id)) === targetId);
}

export function isPinned(nodes: NodeMap, targetId: string): boolean {
  return pinnedRefIdsFor(nodes, targetId).length > 0;
}

/** A row of the Pinned section, and whether the node it pins is there. */
interface PinnedNavItem extends SidebarNavItem {
  readonly state: RefState;
}

/**
 * Targets of the Pinned list, in list order, as the Pinned section lists
 * them, but for those in Trash: the pin stays in the list, and shows again
 * when its node is restored. One deleted for good has its row still, since
 * nothing else says that a pin is left to take out.
 */
export function listPinnedNavItems(nodes: NodeMap): PinnedNavItem[] {
  const nodeOf = (id: string) => nodes.get(id);
  const trashed = trashedOf(nodes);
  return pinnedRefIds(nodes).flatMap((refId) => {
    const id = contextualTargetOf(nodeOf(refId));
    if (id === null || trashed.has(id)) return [];
    return [{ id, label: refName(id, nodeOf), state: refStateOf(id, nodeOf, trashed) }];
  });
}
