import { GraphWrites, KbCtx, type ExtensionAction } from "@kb/contracts";
import {
  canonicalJson,
  currentIso,
  domainError,
  freshId,
  IndexedNodes,
  isA,
  isUnder,
  judgedWrite,
  present,
  ResolveError,
  subtreesOf,
  syncDomain,
  SYSTEM_IDS,
  trashRootOf,
  type DomainError,
  type JudgedWrite,
  type NodeId,
  type StoredGraph,
} from "@kb/model";
import { Effect } from "effect";
import { z } from "zod";
import { TAG_IDS } from "./ids.ts";
import { contributed, copiedRow, pageId, templatePlan } from "./template.ts";

const openInput = z.object({
  tag: z.string(),
  from: z.string().optional().describe("Copy this row and its children into the template."),
  id: z.string().optional(),
});

function template(
  stored: StoredGraph,
  input: z.infer<typeof openInput>,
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

const opened = z.object({ page: z.string(), id: z.string() });
const open = Effect.fn("ext.tags.template")(function* (
  input: z.infer<typeof openInput>,
): Effect.fn.Return<z.infer<typeof opened>, DomainError, GraphWrites> {
  const page = pageId(input.tag);
  const id = input.from === undefined ? page : (input.id ?? (yield* freshId));
  const at = yield* currentIso;
  yield* (yield* GraphWrites).commit((stored, rules) =>
    syncDomain(() => template(stored, input, id, at, rules.ownFields)),
  );
  return { page, id };
});

const scope = { tag: z.string().optional(), node: z.string().optional() };
const summary = z.object({
  added: z.number(),
  changed: z.number(),
  removed: z.number(),
  affected: z.number(),
});
export const templatePreview = summary.extend({
  blocked: z.array(z.object({ id: z.string(), text: z.string() })).optional(),
});
const previewInput = z.object(scope);
const updateInput = z.object({ ...scope, expected: summary });
type Scope = z.infer<typeof previewInput>;
type Summary = z.infer<typeof summary>;

function updates(
  stored: StoredGraph,
  { tag, node }: Scope,
  at: string,
  ownFields: readonly NodeId[],
  refused?: (id: NodeId, change: JudgedWrite) => boolean,
) {
  if ((tag === undefined) === (node === undefined))
    throw new ResolveError("invalid_input", "Choose one tag or one note.");
  const one = node === undefined ? undefined : stored.get(node);
  if (node !== undefined && !one) throw new ResolveError("not_found", "The note is gone.");
  const nodes = IndexedNodes.over(stored);
  const total: z.infer<typeof templatePreview> = { added: 0, changed: 0, removed: 0, affected: 0 };
  const written: NodeId[] = [];
  const deletes = new Set<NodeId>();
  for (const original of one ? [one] : stored.values()) {
    if (deletes.has(original.id)) continue;
    const row = present(nodes.get(original.id), "a candidate note");
    if (tag !== undefined && !isA(row, tag, (key) => stored.get(key))) continue;
    if (trashRootOf(nodes, row.id) !== undefined || isUnder(nodes, row.id, TAG_IDS.templates))
      continue;
    const change = templatePlan(nodes, row, nodes.parentOf(row.id), { update: tag, ownFields }, at);
    const { added, changed, removed } = change.count;
    if (!added && !changed && !removed) continue;
    total.affected++;
    total.added += added;
    total.changed += changed;
    total.removed += removed;
    nodes.put({ ...change.node, updatedAt: at });
    const ids = [row.id, ...change.written];
    if (
      refused?.(
        row.id,
        judgedWrite({ upserts: nodes.upserts(ids), deletes: change.deletes }, stored),
      ) === true
    )
      (total.blocked ??= []).push({ id: row.id, text: row.text });
    written.push(...ids);
    for (const id of change.deletes) deletes.add(id);
  }
  return { upserts: nodes.upserts(written), deletes: [...deletes], answer: total };
}
const preview = Effect.fn("ext.tags.preview")(function* (
  input: Scope,
): Effect.fn.Return<z.infer<typeof templatePreview>, DomainError, KbCtx> {
  const { index, rules } = yield* KbCtx;
  const at = yield* currentIso;
  const get = (id: NodeId) => index.stored.get(id);
  const refused = (id: NodeId, change: JudgedWrite) =>
    rules.gesture({ kind: "change", id, change }, get) !== null;
  return yield* syncDomain(() => updates(index.stored, input, at, rules.ownFields, refused).answer);
});
const update = Effect.fn("ext.tags.update")(function* (
  input: z.infer<typeof updateInput>,
): Effect.fn.Return<Summary, DomainError, GraphWrites> {
  const at = yield* currentIso;
  const result = yield* (yield* GraphWrites).commit(
    Effect.fnUntraced(function* (stored, rules) {
      const plan = yield* syncDomain(() => updates(stored, input, at, rules.ownFields));
      if (canonicalJson(plan.answer) !== canonicalJson(input.expected))
        return yield* domainError("conflict", "The changes have moved. Preview the update again.");
      return plan.answer.affected ? plan : null;
    }),
  );
  return result?.answer ?? input.expected;
});

export const templateActions = [
  {
    id: "template",
    title: "Open template",
    description: "Open a tag’s Template page. Give from to add a copy of a row and its children.",
    mode: { kind: "write" },
    inputSchema: openInput,
    outputSchema: opened,
    mints: "id",
    effect: open,
  },
  {
    id: "preview",
    title: "Preview template update",
    description:
      "Count the rows an update will add, change or delete on one note or all notes with a tag.",
    mode: { kind: "read" },
    inputSchema: previewInput,
    outputSchema: templatePreview,
    effect: preview,
  },
  {
    id: "update",
    title: "Update from template",
    description:
      "Apply a preview to one note or all notes with a tag. Pass the preview counts as expected.",
    mode: { kind: "write" },
    inputSchema: updateInput,
    outputSchema: summary,
    effect: update,
  },
] satisfies readonly ExtensionAction[];
