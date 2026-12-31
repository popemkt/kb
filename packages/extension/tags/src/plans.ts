import type { GraphRules } from "@kb/contracts";
import {
  IndexedNodes,
  isA,
  isUnder,
  judgedWrite,
  present,
  subtreesOf,
  SYSTEM_IDS,
  ResolveError,
  StoreState,
  trashRootOf,
  type KbNode,
  type NodeId,
  type StoredGraph,
} from "@kb/model";
import type { OpenInput, Scope, Summary } from "./actions.ts";
import { TAG_IDS } from "./ids.ts";
import { contributed, copiedRow, pageId, templatePlan } from "./template.ts";

export function template(
  stored: StoredGraph,
  input: OpenInput,
  id: string,
  at: string,
  ownFields: readonly NodeId[],
) {
  const { tag, from } = input;
  if (!isA(stored.get(tag), SYSTEM_IDS.tag, (key) => stored.get(key)))
    throw new ResolveError("invalid_input", "Choose a tag to open its template.");
  const page = pageId(tag);
  const old = stored.get(page);
  if (old && stored.parentOf(page) !== TAG_IDS.templates)
    throw new ResolveError("invalid_move", "Put this tag’s template back under Templates first.");
  if (old && from === undefined) return null;
  const nodes = IndexedNodes.over(stored);
  const written: NodeId[] = [];
  if (!old) {
    nodes.insertChild(TAG_IDS.templates, page, undefined, at);
    nodes.put({
      id: page,
      text: "#[[" + tag + "]] template",
      props: {},
      children: [],
      createdAt: at,
      updatedAt: at,
    });
    written.push(TAG_IDS.templates, page);
  }
  if (from !== undefined) {
    const ids = new Map(
      [...subtreesOf(stored, [from])].map((key) => [
        key,
        key === from ? id : id + ":" + encodeURIComponent(key),
      ]),
    );
    nodes.insertChild(page, id, undefined, at);
    written.push(page);
    for (const [key, next] of ids) {
      const row = stored.get(key);
      if (!row) throw new ResolveError("not_found", "The row is gone.");
      if (nodes.has(next)) throw new ResolveError("ambiguous", "That row already exists.");
      // Offering a supplied row makes the original personal under every tag.
      if (row.props[TAG_IDS.copy]) {
        const { [TAG_IDS.copy]: _mark, ...props } = row.props;
        nodes.put({ ...row, props, updatedAt: at });
        written.push(key);
      }
      const copy = copiedRow(row, next, at, ownFields);
      copy.children = row.children.map((child) => present(ids.get(child), "a copied child"));
      nodes.put(copy);
      written.push(next);
    }
    const parent = stored.parentOf(from);
    const owner = parent === undefined ? undefined : stored.get(parent);
    if (owner && isA(owner, tag, (key) => stored.get(key))) {
      nodes.put({ ...contributed(nodes, owner, tag, ids), updatedAt: at });
      written.push(owner.id);
    }
  }
  return { upserts: nodes.upserts(written), deletes: [] };
}

function updateFor(
  stored: StoredGraph,
  row: KbNode,
  tag: string | undefined,
  at: string,
  rules: GraphRules,
) {
  const nodes = IndexedNodes.over(stored);
  if (trashRootOf(nodes, row.id) !== undefined || isUnder(nodes, row.id, TAG_IDS.templates))
    return null;
  const change = templatePlan(nodes, row, { update: tag, ownFields: rules.ownFields }, at);
  const { added, changed, removed, filled } = change.count;
  if (!added && !changed && !removed && !filled) return null;
  nodes.put({ ...change.node, updatedAt: at });
  const upserts = nodes.upserts([row.id, ...change.written]);
  return { tx: { upserts, deletes: change.deletes }, count: change.count };
}

export function updates(stored: StoredGraph, { tag, node }: Scope, at: string, rules: GraphRules) {
  if ((tag === undefined) === (node === undefined))
    throw new ResolveError("invalid_input", "Choose one tag or one note.");
  const one = node === undefined ? undefined : stored.get(node);
  if (node !== undefined && !one) throw new ResolveError("not_found", "The note is gone.");
  // One note can change several rows, including the shared Trash list.
  // Plan each over the accepted changes only, so a refusal leaves no trace.
  const bulk = one ? undefined : StoreState.of(stored.values());
  const current = bulk ?? stored;
  const get = (id: NodeId) => stored.get(id);
  const total: Summary = { added: 0, changed: 0, removed: 0, filled: 0, affected: 0 };
  const written = new Map<NodeId, KbNode>();
  const deletes = new Set<NodeId>();
  for (const original of one ? [one] : stored.values()) {
    const row = current.get(original.id);
    if (!row || (tag !== undefined && !isA(row, tag, get))) continue;
    const change = updateFor(current, row, tag, at, rules);
    if (!change) continue;
    const { tx, count } = change;
    if (rules.gesture({ kind: "change", id: row.id, change: judgedWrite(tx, stored) }, get)) {
      (total.blocked ??= []).push({ id: row.id, text: row.text });
      continue;
    }
    total.affected++;
    total.filled += count.filled;
    total.added += count.added;
    total.changed += count.changed;
    total.removed += count.removed;
    bulk?.apply(tx);
    for (const next of tx.upserts) written.set(next.id, next);
    for (const id of tx.deletes) {
      written.delete(id);
      deletes.add(id);
    }
  }
  // The replica and the store can visit the same notes in different orders.
  total.blocked?.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { upserts: [...written.values()], deletes: [...deletes], answer: total };
}
