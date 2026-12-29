import {
  inlineSpanSource,
  type InlineSpan,
  isScaffolding,
  isViewNode,
  parseInlineSource,
} from "@kb/model";
import {
  changedRows,
  type EdnRunner,
  formatRefToken,
  nameIn,
  type OutlineNode,
  type SchemaIndex,
  trashedOf,
} from "@kb/ui-sdk";
import { otherBacklinks, rowBreadcrumbs } from "./backlinks";

export interface UnlinkedMentionRow {
  readonly node: OutlineNode;
  readonly linkedText: string;
}

const graphemes = new Intl.Segmenter();

/** Search for the displayed title as a whole word or phrase, including Unicode letters. */
function titlePattern(title: string): RegExp {
  const word = "[\\p{L}\\p{M}\\p{N}_]";
  const prefix = /^[\p{L}\p{M}\p{N}_]/u.test(title) ? `(?<!${word})` : "";
  const suffix = /[\p{L}\p{M}\p{N}_]$/u.test(title) ? `(?!${word})` : "";
  const literal = title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`${prefix}${literal}${suffix}`, "giu");
}

/** The parser's segment and its range in the original text at this offset. */
function inlineSpanAt(
  text: string,
  offset: number,
): { start: number; end: number; span: InlineSpan } | null {
  let start = 0;
  for (const span of parseInlineSource(text)) {
    const end = start + inlineSpanSource(span).length;
    if (offset < end) return { start, end, span };
    start = end;
  }
  return null;
}

function linkedTextFor(text: string, pattern: RegExp, targetId: string): string | null {
  for (const hit of text.matchAll(pattern)) {
    const start = hit.index;
    const end = start + hit[0].length;
    const source = inlineSpanAt(text, start);
    if (source?.span.seg.t !== "text" || end > source.end) continue;

    const token = formatRefToken(targetId, hit[0]);
    const linkedText = text.slice(0, start) + token + text.slice(end);
    const linked = inlineSpanAt(linkedText, start);
    if (linked?.span.seg.t === "ref" && linked.start === start && linked.span.open === token) {
      return linkedText;
    }
  }
  return null;
}

/** A node no mention is offered in: the store's scaffolding, or a view. A tag is content, as any node is. */
function isScaffoldingOrView(node: OutlineNode): boolean {
  return isScaffolding(node) || isViewNode(node);
}

/** The target and the tree around it, walking through any already-linked rows. */
function surroundingIds(schema: SchemaIndex, target: OutlineNode): Set<string> {
  const subtree = new Set<string>();
  const pending = [target.id];
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    if (subtree.has(id)) continue;
    subtree.add(id);
    pending.push(...(schema.get(id)?.children ?? []));
  }
  for (const crumb of rowBreadcrumbs(schema, target.id)) subtree.add(crumb.id);
  return subtree;
}

/** Reads plain-text matches outside the target's tree, the replica's mention edges and Trash. */
type MentionRead = (run: EdnRunner, schema: SchemaIndex) => UnlinkedMentionRow[];

/** The rows of `schema` that name `title` in plain text, in its order. */
interface Named {
  readonly title: string;
  readonly schema: SchemaIndex;
  readonly rows: readonly UnlinkedMentionRow[];
}

/** What a row's text says of the title asked for: itself with the title linked, or nothing. */
type ReadRow = (node: OutlineNode) => UnlinkedMentionRow[];

/**
 * `last`'s rows as they stand in `schema`, read from the rows that changed
 * between the two; null when a row came to name the title, whose place among
 * the others only the graph says, or when `schema` is no later version.
 */
function carried(last: Named, schema: SchemaIndex, read: ReadRow): UnlinkedMentionRow[] | null {
  const changed = changedRows(last.schema, schema);
  const listed = new Set(last.rows.map((row) => row.node.id));
  if (changed?.every((node) => listed.has(node.id) || read(node).length === 0) !== true)
    return null;
  return last.rows.flatMap((row) => {
    const node = schema.get(row.node.id);
    if (node === undefined) return [];
    return node === row.node ? [row] : read(node);
  });
}

/**
 * Reads the unlinked mentions of `nodeId`, again and again as the graph
 * moves. It keeps the rows that name the title in the schema it last read and
 * carries them to the next, so a write scans the texts it wrote.
 */
export function unlinkedMentionsOf(nodeId: string): MentionRead {
  let last: Named | null = null;

  return (run, schema) => {
    const target = schema.get(nodeId);
    const title = nameIn(schema, nodeId).trim();
    if (target === undefined || [...graphemes.segment(title)].length < 3) {
      last = null;
      return [];
    }

    const pattern = titlePattern(title);
    const read: ReadRow = (node) => {
      if (isScaffoldingOrView(node) || node.text.length < title.length) return [];
      const linkedText = linkedTextFor(node.text, pattern, nodeId);
      return linkedText === null ? [] : [{ node, linkedText }];
    };
    const kept = last?.title === title ? carried(last, schema, read) : null;
    const rows = kept ?? [...schema.values()].flatMap(read);
    last = { title, schema, rows };

    const excluded = surroundingIds(schema, target);
    for (const row of otherBacklinks(run, nodeId)) excluded.add(row.id);
    const trashed = trashedOf(schema);
    return rows.filter(({ node }) => !excluded.has(node.id) && !trashed.has(node.id));
  };
}
