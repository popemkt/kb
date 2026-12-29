/** Apply a declared retirement table without rewriting user edits. */
import type { KbNode, NodeId, PropValue } from "./model.ts";
import type { SeedRetirement } from "./seed-retirement.ts";
import { changedFields } from "./tx.ts";

/** What each retired id becomes: its replacement, or null where nothing replaced it. */
type Replacements = ReadonlyMap<NodeId, NodeId | null>;

/** `values` with each ref to a retired id moved to its replacement (or dropped), once each. */
function remapValues(values: readonly PropValue[], to: Replacements): readonly PropValue[] {
  if (!values.some((value) => value.t === "ref" && to.has(value.v))) return values;
  const seen = new Set<NodeId>();
  const out: PropValue[] = [];
  for (const value of values) {
    if (value.t !== "ref") {
      out.push(value);
      continue;
    }
    const target = to.has(value.v) ? to.get(value.v) : value.v;
    if (target === null || target === undefined || seen.has(target)) continue;
    seen.add(target);
    out.push(target === value.v ? value : { t: "ref", v: target });
  }
  return out;
}

/** `values` followed by those of `more` it does not hold yet, compared whole. */
function unionValues(values: readonly PropValue[], more: readonly PropValue[]): PropValue[] {
  const held = new Set(values.map((value) => JSON.stringify(value)));
  return [...values, ...more.filter((value) => !held.has(JSON.stringify(value)))];
}

/**
 * `props` with each key a retired field moved to its replacement's key
 * (where the node holds none under it already: the replacement's own value
 * wins) or dropped, and each ref value remapped. Two retired fields one
 * replacement took over pool their values under it, once each. The same
 * object when nothing changes.
 */
function remapProps(props: KbNode["props"], to: Replacements): KbNode["props"] {
  if (!namesRetired(props, to)) return props;
  const out = new Map<NodeId, PropValue[]>();
  for (const [field, values] of Object.entries(props)) {
    const key = to.has(field) ? to.get(field) : field;
    const remapped = remapValues(values, to);
    if (key === null || key === undefined) continue;
    if (key !== field && Object.hasOwn(props, key)) continue;
    const pooled = out.get(key);
    out.set(key, pooled === undefined ? [...remapped] : unionValues(pooled, remapped));
  }
  return Object.fromEntries(out);
}

/** Whether `props` has a key or a ref value that names a retired id: few nodes of a store do. */
function namesRetired(props: KbNode["props"], to: Replacements): boolean {
  for (const field of Object.keys(props)) {
    if (to.has(field)) return true;
    for (const value of props[field] ?? []) if (value.t === "ref" && to.has(value.v)) return true;
  }
  return false;
}

/** `children` with each retired id moved to its replacement (or dropped), once each. */
function remapChildren(children: readonly NodeId[], to: Replacements): readonly NodeId[] {
  if (!children.some((id) => to.has(id))) return children;
  const seen = new Set<NodeId>();
  const out: NodeId[] = [];
  for (const id of children) {
    const next = to.has(id) ? to.get(id) : id;
    if (next === null || next === undefined || seen.has(next)) continue;
    seen.add(next);
    out.push(next);
  }
  return out;
}

/** `text` with each `[[id]]` or `[[id|label]]` of a replaced id naming its replacement. */
function remapText(text: string, to: Replacements): string {
  if (!text.includes("[[")) return text;
  let out = text;
  for (const [from, next] of to) {
    if (next === null || !out.includes(`[[${from}`)) continue;
    out = out.split(`[[${from}]]`).join(`[[${next}]]`).split(`[[${from}|`).join(`[[${next}|`);
  }
  return out;
}

/**
 * `node` with what the seed wrote on it before, and `row` retires, as it
 * writes it `now`; the same node where the owner changed all of that.
 */
function renewed(
  node: KbNode,
  now: KbNode,
  { text: was, values = {} }: Pick<SeedRetirement, "text" | "values">,
): KbNode {
  const chosen = changedFields({ props: values }, node);
  const old = Object.keys(values).filter((field) => !chosen.includes(field));
  if (node.text !== was && old.length === 0) return node;
  const kept = Object.entries(node.props).filter(([field]) => !old.includes(field));
  const written = Object.entries(now.props).filter(([field]) => old.includes(field));
  return {
    ...node,
    text: node.text === was ? now.text : node.text,
    props: Object.fromEntries([...kept, ...written]),
  };
}

/**
 * Apply `rows` to the store's nodes, by id, in place, before the seed is
 * merged in:
 *
 * - a retired node is deleted. Where its replacement is not in the store
 *   yet, it is renamed in place, keeping its text, props and children (an
 *   edit made on the old id survives); where it is, the replacement keeps
 *   its own and gains the props it lacks and the children it does not
 *   list.
 * - on every node, a prop keyed by a retired field is keyed by its
 *   replacement, a ref value naming a retired id names its replacement, a
 *   child list names the replacement in the old one's place, and a
 *   `[[ref]]` in text follows too. Where nothing replaced an id, its key,
 *   values and child entries are dropped (a mention in text is left, and
 *   shows as missing).
 * - a replacement that still reads a retired label, or holds retired values,
 *   takes what the seed writes on it now (`seeded`).
 *
 * Returns the ids deleted and whether anything changed.
 */
export function retireSeeded(
  byId: Map<NodeId, KbNode>,
  rows: readonly SeedRetirement[],
  seeded: (id: NodeId) => KbNode | undefined,
): { readonly deletes: NodeId[]; readonly changed: boolean } {
  const renames = rows.filter(({ from, to }) => from !== to);
  const to: Replacements = new Map(renames.map(({ from, to: next }) => [from, next ?? null]));
  const deletes: NodeId[] = [];
  let changed = false;
  for (const { from, to: next } of renames) {
    const old = byId.get(from);
    if (old === undefined) continue;
    byId.delete(from);
    deletes.push(from);
    changed = true;
    if (next === undefined) continue;
    const kept = byId.get(next);
    if (kept === undefined) {
      byId.set(next, { ...old, id: next });
      continue;
    }
    const children = [
      ...kept.children,
      ...old.children.filter((id) => !kept.children.includes(id)),
    ];
    byId.set(next, { ...kept, props: { ...old.props, ...kept.props }, children });
  }
  for (const [id, node] of byId) {
    const props = remapProps(node.props, to);
    const children = remapChildren(node.children, to);
    const text = remapText(node.text, to);
    if (props === node.props && children === node.children && text === node.text) continue;
    byId.set(id, { ...node, props, children: [...children], text });
    changed = true;
  }
  for (const row of rows) {
    const node = row.to === undefined ? undefined : byId.get(row.to);
    const now = node === undefined ? undefined : seeded(node.id);
    if (node === undefined || now === undefined) continue;
    const next = renewed(node, now, row);
    if (next === node) continue;
    byId.set(node.id, next);
    changed = true;
  }
  return { deletes, changed };
}
