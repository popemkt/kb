import {
  canonicalJson,
  cardinalityOf,
  conformsToType,
  fieldTypeOf,
  COMMIT_FIELDS,
  contextualTargetOf,
  isUnder,
  isViewSetting,
  own,
  planNodeMove,
  planRemoval,
  rankOf,
  present,
  refValuesOf,
  ResolveError,
  strValueOf,
  SYSTEM_IDS,
  templateFieldsOf,
  trashRootOf,
  typeRefsOf,
  withValue,
  type PropValue,
  walkUp,
  type KbNode,
  type NodeGraph,
  type NodeId,
} from "@kb/model";
import { z } from "zod";
import { TAG_IDS } from "./ids.ts";

const prefix = "tags.template.";
export const pageId = (tag: NodeId) => prefix + tag;
export const templateOwner = (id: NodeId, parent: NodeId | null) =>
  parent === TAG_IDS.templates && id.startsWith(prefix) ? id.slice(prefix.length) : undefined;

interface Changes {
  filled: number;
  added: number;
  changed: number;
  removed: number;
}

interface Source {
  tag: NodeId;
  row: KbNode;
  parent: string | null;
}

/** Parents before the tag that extends them. In a diamond each contributes once. */
function inOrder(nodes: NodeGraph, tags: readonly NodeId[]) {
  const seen = new Set<NodeId>();
  const order: NodeId[] = [];
  function visit(tag: NodeId) {
    if (seen.has(tag)) return;
    seen.add(tag);
    for (const parent of refValuesOf(nodes.get(tag), SYSTEM_IDS.extendsField)) visit(parent);
    order.push(tag);
  }
  for (const tag of tags) visit(tag);
  return order;
}

function keyOf(row: KbNode) {
  const target = contextualTargetOf(row);
  return target === null ? "row/" + row.id : "link/" + target;
}

/** A contextual row has its own local children. Only its target is shared. */
function sources(nodes: NodeGraph, order: readonly NodeId[]) {
  const pages = new Map<NodeId, KbNode>();
  const rows = new Map<string, Source>();
  const visited = new Set<NodeId>();
  function visit(id: NodeId, tag: NodeId, parent: string | null) {
    const row = nodes.get(id);
    if (!row || visited.has(id)) return;
    visited.add(id);
    const key = keyOf(row);
    if (!rows.has(key)) rows.set(key, { tag, row, parent });
    for (const child of row.children) visit(child, tag, key);
  }
  for (const tag of order) {
    const page = nodes.get(pageId(tag));
    if (!page || nodes.parentOf(page.id) !== TAG_IDS.templates) continue;
    pages.set(tag, page);
    for (const id of page.children) visit(id, tag, null);
  }
  return { pages, rows };
}

const internal = new Set([
  ...COMMIT_FIELDS,
  SYSTEM_IDS.viewCollapsedField,
  TAG_IDS.applied,
  TAG_IDS.copy,
]);
// A copy omits owned fields. Its signature includes local changes such as a lock placed on it.
function contents(row: KbNode, ownFields: readonly NodeId[] = []) {
  return Object.fromEntries(
    Object.entries(row.props).filter(
      ([field]) => !internal.has(field) && !ownFields.includes(field),
    ),
  );
}

export function copiedRow(
  row: KbNode,
  id: NodeId,
  at: string,
  ownFields: readonly NodeId[],
): KbNode {
  return {
    id,
    text: row.text,
    props: contents(row, ownFields),
    children: [],
    createdAt: at,
    updatedAt: at,
  };
}

// The instance remembers deleted rows as well. No strong reference keeps
// the source or its copy alive. A missing or unreadable mark never authorizes deletion.
const receipt = z.tuple([z.string(), z.string(), z.string(), z.string()]);
interface Copy {
  from: NodeId;
  id: NodeId;
  tag: NodeId;
}
function receipts(node: KbNode) {
  const copies = new Map<string, Copy>();
  const fields = new Set<string>();
  for (const value of own(node.props, TAG_IDS.applied) ?? []) {
    if (value.t === "str" && value.v.startsWith("field/")) {
      fields.add(value.v);
      continue;
    }
    let data: unknown;
    try {
      data = value.t === "str" ? JSON.parse(value.v) : undefined;
    } catch {
      data = undefined;
    }
    const result = receipt.safeParse(data);
    if (!result.success)
      throw new ResolveError("invalid_input", "Cannot read which rows this template supplied.");
    const [key, id, tag, from] = result.data;
    copies.set(key, { id, tag, from });
  }
  return { copies, fields };
}

function remember(node: KbNode, { copies, fields }: ReturnType<typeof receipts>) {
  const props = { ...node.props };
  if (copies.size || fields.size) {
    const rows = Array.from(copies, ([key, { id, tag, from }]) =>
      JSON.stringify([key, id, tag, from]),
    );
    props[TAG_IDS.applied] = [...rows, ...fields].map((v) => ({ t: "str", v }));
  } else delete props[TAG_IDS.applied];
  return { ...node, props };
}

/** A person who contributes a row already has that part of the template.
 * Remember the correspondence but never mark their originals as disposable. */
export function contributed(
  nodes: NodeGraph,
  owner: KbNode,
  tag: NodeId,
  ids: ReadonlyMap<NodeId, NodeId>,
) {
  const supplied = receipts(owner);
  for (const [id, from] of ids) {
    const key = keyOf(present(nodes.get(from), "the new template row"));
    supplied.copies.set(key, { id, tag, from });
  }
  return remember(owner, supplied);
}

function signature(owner: NodeId, key: string, parent: NodeId | undefined, row: KbNode) {
  // Each child's own parent and rank record its placement.
  return canonicalJson([owner, key, parent, rankOf(row), row.text, contents(row)]);
}

/** Stable in a page plan, its server replay and another clone. Retagging
 * can make a fresh copy even when the former one is still in Trash. */
function copyId(nodes: NodeGraph, owner: NodeId, key: string) {
  const base = "tags.copy." + encodeURIComponent(owner) + ":" + encodeURIComponent(key);
  let id = base;
  for (let n = 2; nodes.has(id); n++) id = base + "." + n;
  return id;
}

/** Only whole groups can move or go. Find personal descendants while
 * every row still has its original parent. */
function keepGroups(nodes: NodeGraph, free: Set<NodeId>) {
  for (const id of free) {
    if (present(nodes.get(id), "an untouched row").children.every((child) => free.has(child)))
      continue;
    for (const kept of walkUp(id, (key) => nodes.parentOf(key))) if (!free.delete(kept)) break;
  }
}

function classify(
  nodes: NodeGraph,
  node: KbNode,
  copies: Map<string, Copy>,
  desired: Map<string, Source>,
  canRemove: (tag: NodeId) => boolean,
) {
  const clean = new Set<NodeId>();
  const discard = new Set<NodeId>();
  const keys = new Map<NodeId, string>();
  for (const [key, copy] of copies) {
    const row = nodes.get(copy.id);
    if (!row || !isUnder(nodes, copy.id, node.id)) continue;
    keys.set(copy.id, key);
    if (
      strValueOf(row, TAG_IDS.copy) !== signature(node.id, copy.from, nodes.parentOf(row.id), row)
    )
      continue;
    clean.add(row.id);
    if (!desired.has(key) && canRemove(copy.tag)) discard.add(copy.id);
  }

  // A heading with a personal descendant can still follow changes to its own text and fields.
  const movable = new Set(clean);
  keepGroups(nodes, movable);
  return { clean, movable, discard, keys };
}

function updateCopy(nodes: NodeGraph, source: KbNode) {
  const current = present(nodes.get(source.id), "the marked row");
  const { props } = source;
  const changed =
    current.text !== source.text || canonicalJson(contents(current)) !== canonicalJson(props);
  if (changed) {
    const retained = Object.entries(current.props).filter(([field]) => internal.has(field));
    nodes.put({
      ...current,
      text: source.text,
      props: { ...props, ...Object.fromEntries(retained) },
      updatedAt: source.updatedAt,
    });
  }
  return changed;
}

/** Keep the person's rows in their slots. Refill only the slots of copies
 * still under this parent, inserting newcomers before the next such copy. */
function place(nodes: NodeGraph, parent: NodeId, wanted: NodeId[], fixed: Set<NodeId>, at: string) {
  const group = present(nodes.get(parent), "a destination");
  const listed = new Set(wanted);
  const here = new Set(group.children);
  const moving = new Map<NodeId, number>();
  let next = 0;
  let position = 0;
  const kept = group.children.filter((child) => {
    if (!listed.has(child)) {
      position++;
      return true;
    }
    // Other tags keep their own order even if their templates have changed.
    const anchor = fixed.has(child);
    while (next < wanted.length) {
      const id = present(wanted[next], "a returning copy");
      if (!anchor && fixed.has(id)) break;
      next++;
      if (id === child || fixed.has(id)) {
        position++;
        return true;
      }
      moving.set(id, position++);
      if (!anchor && here.has(id)) break;
    }
    return false;
  });
  for (const id of wanted.slice(next)) moving.set(id, position++);
  if (!moving.size) return moving.keys();
  nodes.put({ ...group, children: kept, updatedAt: at });
  for (const [id, index] of moving)
    planNodeMove(nodes, present(nodes.get(id), "a copy"), { parent, position: index }, at);
  return moving.keys();
}

/** Follow a chain of generated rows only. A template may contain its own
 * tag, including through another template. Update must reach a fixed point. */
function updating(nodes: NodeGraph, node: KbNode, tags: NodeId[]) {
  const active = new Set(tags);
  const chain = new Set<NodeId>();
  for (const id of walkUp(node.id, (key) => nodes.parentOf(key))) {
    const row = id === node.id ? node : nodes.get(id);
    if (!row) break;
    if (chain.size)
      for (const { id: copy, tag } of receipts(row).copies.values())
        if (chain.has(copy)) active.delete(tag);
    if (!own(row.props, TAG_IDS.copy)) break;
    chain.add(id);
  }
  return active;
}

/** Both ancestor values and page defaults obey the same field constraints. */
export function fillFields(
  nodes: NodeGraph,
  props: KbNode["props"],
  tags: readonly NodeId[],
  source: (field: NodeId) => ((accepts: (value: PropValue) => boolean) => PropValue[]) | undefined,
) {
  const nodeOf = (id: NodeId) => nodes.get(id);
  const filled: [NodeId, PropValue[]][] = [];
  for (const field of templateFieldsOf(tags, nodeOf)) {
    if ((own(props, field)?.length ?? 0) > 0) continue;
    const read = source(field);
    if (!read || trashRootOf(nodes, field) !== undefined) continue;
    const definition = nodes.get(field)?.props;
    const type = fieldTypeOf(definition, nodeOf);
    const values = read(
      (value) => !(value.t === "str" && value.v === "") && conformsToType(type, value),
    );
    if (!values.length) continue;
    const single = cardinalityOf(definition, nodeOf) === "one";
    filled.push([field, single ? values.slice(0, 1) : values.reduce<PropValue[]>(withValue, [])]);
  }
  return filled.length === 0 ? props : { ...props, ...Object.fromEntries(filled) };
}

type Mode = (
  | { before: KbNode | undefined; gained: readonly NodeId[] }
  | { update: NodeId | undefined }
) & {
  ownFields: readonly NodeId[];
};

/** Resolve the contributing pages and apply their defaults before placing any rows. */
function prepareTemplate(nodes: NodeGraph, node: KbNode, mode: Mode, count: Changes) {
  const direct = typeRefsOf(node);
  const order = inOrder(nodes, direct);
  const { pages, rows: desired } = sources(nodes, order);
  if (!pages.size && !own(node.props, TAG_IDS.applied)) return null;

  const active =
    "update" in mode
      ? updating(nodes, node, mode.update === undefined ? order : inOrder(nodes, [mode.update]))
      : new Set<NodeId>();
  const add =
    "before" in mode
      ? new Set(order).difference(new Set(inOrder(nodes, typeRefsOf(mode.before))))
      : active;
  const supplied = receipts(node);
  const { fields } = supplied;
  // Visit all direct tags before their parents, once even in a diamond.
  const nearest = new Set(
    "gained" in mode ? mode.gained : mode.update !== undefined ? [mode.update] : direct,
  );
  let props = node.props;
  for (const tag of nearest) {
    for (const base of refValuesOf(nodes.get(tag), SYSTEM_IDS.extendsField)) nearest.add(base);
    if (!add.has(tag) && !("gained" in mode && mode.gained.includes(tag))) continue;
    const page = pages.get(tag);
    if (!page) continue;
    const defaults = contents(page, mode.ownFields);
    props = fillFields(nodes, props, [tag], (field) => {
      const key = "field/" + field;
      const held = own(defaults, field);
      if (!held || isViewSetting(field) || ("update" in mode && fields.has(key))) return undefined;
      return (accepts) => {
        const values = held.filter(accepts);
        if (values.length) {
          fields.add(key);
          count.filled++;
        }
        return values;
      };
    });
  }
  return { desired, order, active, add, supplied, props };
}

/** One plan for gaining and losing tags and for an explicit refresh. Only the
 * latter revisits existing tags. Generated rows go straight into the overlay. */
export function templatePlan(nodes: NodeGraph, node: KbNode, mode: Mode, at: string) {
  const count: Changes = { filled: 0, added: 0, changed: 0, removed: 0 };
  const written = new Set<NodeId>();
  const deletes: NodeId[] = [];
  const same = { node, written: [], deletes, count };
  const plan = prepareTemplate(nodes, node, mode, count);
  if (!plan || (!plan.desired.size && !plan.supplied.copies.size && !count.filled)) return same;
  const { desired, order, active, add, supplied, props } = plan;
  const { copies } = supplied;
  const { clean, movable, discard, keys } = classify(nodes, node, copies, desired, (tag) =>
    "update" in mode ? active.has(tag) : !order.includes(tag),
  );
  const changed = new Set<NodeId>();
  const fresh = new Set<NodeId>();
  const groups = new Map<NodeId, NodeId[]>();
  const fixed = new Set<NodeId>();
  for (const [key, source] of desired) supply(key, source);
  function supply(key: string, source: Source) {
    const copy = copies.get(key);
    if (copy ? !clean.has(copy.id) : !add.has(source.tag)) return;
    const above = source.parent === null ? node.id : copies.get(source.parent)?.id;
    if (above === undefined || (above !== node.id && !keys.has(above))) return;
    const id = copy?.id ?? copyId(nodes, node.id, key);
    const incoming = copiedRow(source.row, id, at, mode.ownFields);
    if (!copy) {
      nodes.put(incoming);
      clean.add(id);
      fresh.add(id);
      keys.set(id, key);
      copies.set(key, { id, tag: source.tag, from: source.row.id });
    } else if (!active.has(source.tag) && order.includes(copy.tag) && !active.has(copy.tag)) {
      if (nodes.parentOf(id) !== above) return;
      fixed.add(id);
    } else {
      copy.tag = source.tag;
      if (updateCopy(nodes, incoming)) changed.add(id);
      if (!movable.has(id)) return;
      // Free survivors before deciding which old headings can go.
      const was = present(nodes.parentOf(id), "the former parent");
      if (was !== above) {
        written.add(was);
        const old = present(nodes.get(was), "a parent");
        nodes.put({
          ...old,
          children: old.children.filter((child) => child !== id),
          updatedAt: at,
        });
      }
    }
    const group = groups.get(above) ?? [];
    group.push(id);
    groups.set(above, group);
  }

  removeRows();
  function removeRows() {
    // A changed or handwritten descendant keeps its ancestors. Their untouched
    // siblings can still go. Only roots of wholly disposable trees are removed.
    keepGroups(nodes, discard);
    for (const id of discard) {
      copies.delete(present(keys.get(id), "a marked row"));
      written.delete(id);
      const above = nodes.parentOf(id);
      if (above !== undefined && discard.has(above)) continue;
      const removal = planRemoval(nodes, id, { going: new Map(), referrersOf: () => [] }, at);
      for (const removed of removal.written) written.add(removed);
      deletes.push(...removal.deletes);
    }
  }
  if (!nodes.has(node.id)) nodes.put(node);
  for (const [parentId, wanted] of groups) {
    for (const id of place(nodes, parentId, wanted, fixed, at)) {
      written.add(parentId);
      if (!fresh.has(id)) changed.add(id);
    }
  }
  count.added = fresh.size;
  count.changed = changed.size;
  count.removed = discard.size;
  const children = present(nodes.get(node.id), "the instance").children;
  for (const id of fresh) written.add(id);
  for (const id of changed) written.add(id);
  written.delete(node.id);
  for (const id of written) {
    if (!clean.has(id) || discard.has(id)) continue;
    const row = present(nodes.get(id), "a supplied row");
    const key = present(keys.get(id), "its source");
    const mark = signature(
      node.id,
      present(copies.get(key), "a receipt").from,
      nodes.parentOf(id),
      row,
    );
    nodes.put({ ...row, props: { ...row.props, [TAG_IDS.copy]: [{ t: "str", v: mark }] } });
  }
  return {
    node: { ...remember({ ...node, props }, supplied), children },
    written: [...written],
    deletes,
    count,
  };
}
