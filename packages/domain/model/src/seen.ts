/**
 * What a write takes the place of, as its caller saw it (DESIGN.md → What a
 * call saw). A write is often decided on a graph that has moved on by the
 * time it lands: a page's, made while kb was away. So a caller says what it
 * edited and took away, and the commit is refused when it would replace
 * or take away anything else.
 */
import { canonicalJson } from "./canonical.ts";
import { excerptOf } from "./graphemes.ts";
import type { KbNode, NodeId, PropValue } from "./model.ts";
import { own } from "./own.ts";
import type { StoredGraph } from "./store-state.ts";
import { removedBy } from "./trash-write.ts";
import { changedFields, type StoreTx } from "./tx.ts";

export interface Seen {
  /**
   * Each node the write edits, with a digest of the text it had. A text
   * written again as it was is an edit; a node only placed, or given another
   * row under it, is not edited.
   */
  readonly texts: Readonly<Record<NodeId, string>>;
  /**
   * Each field the write changes on a node that stays, by node, with a digest
   * of every value it held: none where it was empty. A node written again as
   * it was says every field it has.
   */
  readonly values: Readonly<Record<NodeId, Readonly<Record<NodeId, readonly string[]>>>>;
  /** Each node the write deletes, with a digest of the text and the values it had. */
  readonly gone: Readonly<Record<NodeId, string>>;
}

/** The refusal of a write that replaces a text, or edits one, no longer the one its caller read. */
export const TEXT_CHANGED = "The node’s text changed. Read the new text before editing it.";

/**
 * A short digest (53 bits, cyrb53) of `text`: enough to tell whether words
 * changed, at the length of an id's half, since a deleted subtree names every
 * node of it. It guards against another writer, not against a forger.
 */
function digest(text: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    a = Math.imul(a ^ unit, 2654435761);
    b = Math.imul(b ^ unit, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (b & 0x1fffff) + (a >>> 0)).toString(36);
}

/** A node as far as it is asked what it holds, and where it stands. */
type SeenNode = Pick<KbNode, "id" | "text" | "props"> & Partial<Pick<KbNode, "children" | "order">>;

/** What deleting `node` takes: its text and its values. Its children are nodes of their own, and its place is no content. */
function contentDigest({ text, props }: SeenNode): string {
  const held = Object.fromEntries(Object.entries(props).filter(([, values]) => values.length > 0));
  return digest(canonicalJson([text, held]));
}

/** A digest of each value `node` holds in `field`. */
const valuesIn = ({ props }: SeenNode, field: NodeId): string[] =>
  (own(props, field) ?? []).map((value: PropValue) => digest(canonicalJson(value)));

/** Whether a write puts a node, or a row under it, somewhere else. */
const places = (before: SeenNode, after: SeenNode): boolean =>
  before.order !== after.order || String(before.children) !== String(after.children);

/** One node a write changes (`NodeWrite`), as far as what it takes the place of is read from it. */
interface SeenWrite {
  readonly before: SeenNode | undefined;
  readonly after: SeenNode | undefined;
}

/** What `writes` edit and take away of what was there, or undefined when they do neither. */
export function seenOf(writes: readonly SeenWrite[]): Seen | undefined {
  const texts: Record<NodeId, string> = {};
  const values: Record<NodeId, Record<NodeId, string[]>> = {};
  const gone: Record<NodeId, string> = {};
  for (const { before, after } of writes) {
    if (before === undefined) continue;
    const { id } = before;
    if (after === undefined) {
      gone[id] = contentDigest(before);
      continue;
    }
    const changed = changedFields(before, after);
    const asItWas = after.text === before.text && changed.length === 0;
    if (asItWas && places(before, after)) continue;
    texts[id] = digest(before.text);
    const fields = asItWas ? Object.keys(before.props) : changed;
    if (fields.length > 0)
      values[id] = Object.fromEntries(fields.map((field) => [field, valuesIn(before, field)]));
  }
  const says = [texts, gone].some((said) => Object.keys(said).length > 0);
  return says ? { texts, values, gone } : undefined;
}

/** Why a node a write would delete stays: it is not as the caller saw it, the caller never saw it, or it was to be kept in Trash. */
const STAYS = {
  changed: "was changed after you last saw it",
  added: "was added after you last saw it",
  final: "was to go to Trash, and by now it would be gone for good",
} as const;
function staysError({ text }: KbNode, why: keyof typeof STAYS): string {
  const row = text.trim() === "" ? "A row" : `“${excerptOf(text)}”`;
  return `${row} ${STAYS[why]}, so it was not deleted.`;
}

/** The refusal of a write that replaces or takes away a value its caller never saw. */
const valueError = (field: string): string =>
  `The value of “${excerptOf(field)}” was changed after you last saw it, so it stays.`;

/** The first field where `after` holds no longer a value that was in none `saw` tells of. */
const fieldTaken = (
  before: KbNode,
  after: KbNode,
  saw: Readonly<Record<NodeId, readonly string[]>> | undefined,
): NodeId | undefined =>
  changedFields(before, after).find((field) => {
    const was = own(saw, field);
    const kept = valuesIn(after, field);
    return (
      was !== undefined &&
      valuesIn(before, field).some((value) => !kept.includes(value) && !was.includes(value))
    );
  });

/** Why a write is refused: the node it is about, and the field when it is about a value. */
interface SeenRefusal {
  readonly id: NodeId;
  readonly field?: NodeId;
  readonly message: string;
}

/**
 * Why `tx`, about to land on `stored`, does not take the place of what its
 * caller saw, or null when it does: a text replaced that is another one now, a
 * value taken away that its field did not hold then, or a node that goes and
 * is not as the caller said it goes ({@link stays}). A value added beside
 * another writer's takes none away. A text or a field the caller's own
 * write did not change is replaced by the action itself (an interceptor's
 * doing), and nothing the caller can answer for.
 */
export function seenError(seen: Seen, tx: StoreTx, stored: StoredGraph): SeenRefusal | null {
  for (const after of tx.upserts) {
    const { id } = after;
    const before = stored.get(id);
    if (before === undefined) continue;
    const was = own(seen.texts, id);
    if (after.text !== before.text && was !== undefined && was !== digest(before.text))
      return { id, message: TEXT_CHANGED };
    const field = fieldTaken(before, after, own(seen.values, id));
    if (field !== undefined)
      return { id, field, message: valueError(stored.get(field)?.text ?? field) };
  }
  const deleted = new Set(tx.deletes);
  for (const id of removedBy(tx, stored)) {
    const node = stored.get(id);
    if (node === undefined) continue;
    const message = stays(seen, node, stored.parentOf(id), deleted.has(id));
    if (message !== null) return { id, message };
  }
  return null;
}

/**
 * Why `node`, which was under `parent`, stays when a write would take it; null
 * when it may. One the caller said goes must be as it was then. One it put in
 * Trash itself, as it says by editing it, goes there and no further. One it
 * did not name was filed since: it is not deleted, and it goes to Trash, where
 * nothing is lost, unless what it is in was to go for good. So a row its
 * writer drops for being empty is never put away with what someone has
 * written in it since.
 */
function stays(
  { gone, texts }: Seen,
  node: KbNode,
  parent: NodeId | undefined,
  deleted: boolean,
): string | null {
  const was = own(gone, node.id);
  if (was !== undefined) return was === contentDigest(node) ? null : staysError(node, "changed");
  if (own(texts, node.id) !== undefined) return deleted ? staysError(node, "final") : null;
  const inOneThatGoes = parent !== undefined && own(gone, parent) !== undefined;
  return deleted || inOneThatGoes ? staysError(node, "added") : null;
}
