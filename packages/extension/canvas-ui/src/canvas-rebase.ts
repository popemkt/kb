/**
 * Two edits of one canvas that met (DESIGN.md → Canvas documents → Two
 * writers): the document is written whole, and what each edit changed of it
 * is told apart record by record, and property by property.
 */
import type { CanvasDoc } from "@kb/canvas";

/** Whether two parts of a document say the same: in whatever order they name their properties. */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  const [one, other] = [new Map(Object.entries(a)), new Map(Object.entries(b))];
  const keys = new Set([...one.keys(), ...other.keys()]);
  return [...keys].every((key) => same(one.get(key), other.get(key)));
}

/** The one run of `base` that `edited` has otherwise: where it starts and ends, and what stands there now. */
function runOf(base: string, edited: string) {
  const shorter = Math.min(base.length, edited.length);
  let start = 0;
  while (start < shorter && base[start] === edited[start]) start++;
  let kept = 0;
  while (kept < shorter - start && base.at(-1 - kept) === edited.at(-1 - kept)) kept++;
  return { start, end: base.length - kept, put: edited.slice(start, edited.length - kept) };
}

/**
 * `theirs`, with what `mine` changed of `base` changed in it too. Where both
 * rewrote the same words, both stand: theirs, then mine on a line of its own.
 */
function rebaseWords(base: string, mine: string, theirs: string): string {
  if (mine === theirs) return mine;
  const own = runOf(base, mine);
  const other = runOf(base, theirs);
  if (own.start < other.end && own.end > other.start) {
    if (own.put === "") return theirs;
    return other.put === "" ? mine : `${theirs}\n${mine}`;
  }
  const by = own.start < other.end ? 0 : theirs.length - base.length;
  return theirs.slice(0, own.start + by) + own.put + theirs.slice(own.end + by);
}

/** The properties of an item or an edge that hold a person's words. */
const WORDS: ReadonlySet<string> = new Set(["text", "label"]);
const wordsIn = (value: unknown): string => (typeof value === "string" ? value : "");

/** `theirs`, with each property `mine` changed of `base` as it is there; of words, with what it changed of them. */
function rebaseRecord<T extends object>(base: T, mine: T, theirs: T): T {
  const was = new Map<string, unknown>(Object.entries(base));
  const own = new Map<string, unknown>(Object.entries(mine));
  const there = new Map<string, unknown>(Object.entries(theirs));
  const changed = [...new Set([...was.keys(), ...own.keys()])].flatMap((key) => {
    const [before, after] = [was.get(key), own.get(key)];
    if (same(before, after)) return [];
    const words = WORDS.has(key)
      ? rebaseWords(wordsIn(before), wordsIn(after), wordsIn(there.get(key)))
      : "";
    return [[key, words === "" ? after : words] as const];
  });
  return { ...theirs, ...Object.fromEntries(changed) };
}

/** `theirs`, with what `mine` changed of `base` changed in it. Its order is `mine`'s where that edit restacked. */
function rebaseRecords<T extends { readonly id: string }>(
  base: readonly T[],
  mine: readonly T[],
  theirs: readonly T[],
): T[] {
  const was = new Map(base.map((record) => [record.id, record]));
  const own = new Map(mine.map((record) => [record.id, record]));
  const there = new Set(theirs.map(({ id }) => id));
  const untouched = (id: string) => was.has(id) && same(was.get(id), own.get(id));
  const kept = theirs.filter((record) => own.has(record.id) || !same(was.get(record.id), record));
  const added = mine.filter(({ id }) => !there.has(id) && !untouched(id));
  const met = (record: T): T => {
    const [before, after] = [was.get(record.id), own.get(record.id)];
    return before === undefined || after === undefined
      ? record
      : rebaseRecord(before, after, record);
  };
  const merged = [...kept.map(met), ...added];
  const order = (records: readonly T[]) =>
    records.flatMap(({ id }) => (was.has(id) && own.has(id) ? [id] : []));
  if (same(order(base), order(mine))) return merged;
  const rank = new Map(mine.map(({ id }, at) => [id, at]));
  const rankOf = ({ id }: T) => rank.get(id) ?? mine.length;
  return merged.toSorted((a, b) => rankOf(a) - rankOf(b));
}

/**
 * `theirs`, the document as another writer left it, with the edit from
 * `base` to `mine` made on it too. Each property of an item or an edge is as
 * the one who changed it left it, one both changed is as `mine` has it, and
 * words both changed keep what each put in them. What one removed and the
 * other changed stays, so nothing either wrote is dropped; an edge goes with
 * an item it joined.
 */
export function rebaseCanvasDoc(base: CanvasDoc, mine: CanvasDoc, theirs: CanvasDoc): CanvasDoc {
  const nodes = rebaseRecords(base.nodes, mine.nodes, theirs.nodes);
  const items = new Set(nodes.map(({ id }) => id));
  const removed = new Set(
    [...base.nodes, ...theirs.nodes].map(({ id }) => id).filter((id) => !items.has(id)),
  );
  const edges = rebaseRecords(base.edges, mine.edges, theirs.edges).filter(
    ({ fromNode, toNode }) => !removed.has(fromNode) && !removed.has(toNode),
  );
  const { unread, extra } = mine;
  return {
    ...theirs,
    nodes,
    edges,
    ...(same(base.unread, unread) || unread === undefined ? {} : { unread }),
    ...(same(base.extra, extra) || extra === undefined ? {} : { extra }),
  };
}
