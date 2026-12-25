/**
 * Cmd+K palette index — built once per graph snapshot the palette is open
 * over (DESIGN-REFINE §2 W3). Fuzzy match runs over a prebuilt lowercase haystack;
 * callers virtualize ≤20 rows.
 */
import { SHORTCUT_IDS } from "@kb/keybindings";
import type { WireNode } from "@kb/contracts";
import { SYSTEM_IDS, descriptionOf, nodeName, type ViewHostOf, viewHostsOf } from "@kb/model";

export type PaletteEntryKind = "command" | "node";

export interface PaletteEntry {
  id: string;
  text: string;
  kind: PaletteEntryKind;
  /** Prebuilt lowercase match string (title, text and id). */
  haystack: string;
  textLower: string;
  idLower: string;
  /** For a node's command: the node it acts on, by its label. */
  target?: string;
  /** A node's description (`descriptionOf`), drawn under its name; never matched. */
  hint?: string;
}

/** What the palette lists: its commands, then every other node, each part by label. */
export interface PaletteIndex {
  readonly commands: readonly PaletteEntry[];
  /**
   * The nodes, named and lowered the first time they are asked for: naming
   * every node reads the whole graph, and a palette opens on its commands.
   */
  readonly nodes: () => readonly PaletteEntry[];
}

/** By label, then by id: the order each part of the index is browsed in. */
const byLabel = (a: PaletteEntry, b: PaletteEntry): number =>
  a.text.localeCompare(b.text) || a.id.localeCompare(b.id);

function isCommandNode(node: WireNode): boolean {
  const types = node.props[SYSTEM_IDS.typeField] ?? [];
  return types.some((v) => v.t === "ref" && v.v === SYSTEM_IDS.command);
}

/**
 * Global discovery excludes commands that require a surface execution context.
 * A node is listed by its name, its title read plain, and found by its name
 * or its text (DESIGN.md → Display text; tag behaviours, title).
 */
export function buildPaletteIndex(nodes: readonly WireNode[]): PaletteIndex {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const nodeOf = (id: string) => byId.get(id);
  const commands: WireNode[] = [];
  const others: WireNode[] = [];
  for (const node of nodes) {
    if (!isCommandNode(node)) others.push(node);
    else if (node.props[SHORTCUT_IDS.commandContext] === undefined) commands.push(node);
  }
  const listed = (part: readonly WireNode[], kind: PaletteEntryKind, hostOf?: ViewHostOf) =>
    part
      .map((n) => {
        const entry = entryOf(n.id, nodeName(n.id, nodeOf, hostOf) || n.id, kind, n.text);
        const hint = descriptionOf(n);
        return hint === null ? entry : { ...entry, hint };
      })
      .toSorted(byLabel);
  let named: PaletteEntry[] | null = null;
  return {
    commands: listed(commands, "command"),
    nodes: () => (named ??= listed(others, "node", viewHostsOf(nodes))),
  };
}

const indexes = new WeakMap<readonly WireNode[], PaletteIndex>();

/** The index of a graph snapshot, built once: each keystroke reads it, and so does the palette opened again. */
export function paletteIndexOf(nodes: readonly WireNode[]): PaletteIndex {
  const kept = indexes.get(nodes);
  if (kept !== undefined) return kept;
  const index = buildPaletteIndex(nodes);
  indexes.set(nodes, index);
  return index;
}

/**
 * `entry` as the index holds it: its match strings built once. `written` is
 * the node's own text where it is shown by another (its title).
 */
function entryOf(id: string, text: string, kind: PaletteEntryKind, written = text): PaletteEntry {
  const textLower = text.toLowerCase();
  const idLower = id.toLowerCase();
  const writtenLower = written === text ? "" : `${written.toLowerCase()}\0`;
  return {
    id,
    text,
    kind,
    haystack: `${textLower}\0${writtenLower}${idLower}`,
    textLower,
    idLower,
  };
}

/**
 * `index` with the commands of one node (`listNodeCommands`) ahead of it:
 * what the node menu offers that node, found by the same search, each marked
 * with the node it acts on. A node command stands in the place of the global
 * one it is: the one it is the face of (`faceOf`), and the one with its own
 * id (a node command a key binds is a command node too). So one act is one
 * row, and no two rows share an id.
 */
export function withNodeCommands(
  index: PaletteIndex,
  commands: readonly {
    readonly id: string;
    readonly label: string;
    readonly faceOf?: string | undefined;
  }[],
  target: string,
): PaletteIndex {
  const faced = new Set(
    commands.flatMap((c) => (c.faceOf === undefined ? [c.id] : [c.id, c.faceOf])),
  );
  const own = commands.map((c) => ({ ...entryOf(c.id, c.label, "command"), target }));
  return { ...index, commands: [...own, ...withoutCommands(index, faced).commands] };
}

/** `index` without the commands `ids`: the ones ⌘K does not offer here (`declinedCommands`). */
export function withoutCommands(index: PaletteIndex, ids: ReadonlySet<string>): PaletteIndex {
  if (ids.size === 0) return index;
  return { ...index, commands: index.commands.filter((entry) => !ids.has(entry.id)) };
}

function fuzzySubsequence(hay: string, q: string): boolean {
  let i = 0;
  for (let h = 0; h < hay.length && i < q.length; h++) {
    if (hay[h] === q[i]) i += 1;
  }
  return i >= q.length;
}

export interface PaletteHit extends PaletteEntry {
  score: number;
}

function cmpHit(a: PaletteHit, b: PaletteHit): number {
  return a.score - b.score || a.text.localeCompare(b.text) || a.id.localeCompare(b.id);
}

/**
 * Fuzzy search over a prebuilt index. Default limit 20 (virtualized row budget).
 * Empty query returns leading entries (commands first).
 *
 * Two-pass: substring hits first (hot keystroke path); fuzzy subsequence
 * only fills remaining slots so 50k graphs stay under the 10ms bar.
 */
export function searchPalette(index: PaletteIndex, query: string, limit = 20): PaletteHit[] {
  const q = query.trim().toLowerCase();
  if (!q) {
    const { commands } = index;
    const browsed = commands.length < limit ? [...commands, ...index.nodes()] : commands;
    return browsed.slice(0, limit).map((e) => ({ ...e, score: 0 }));
  }

  const hits: PaletteHit[] = [];
  const parts = [index.commands, index.nodes()];

  for (const part of parts) {
    for (const e of part) {
      const idx = e.textLower.indexOf(q);
      let score: number;
      if (idx === 0) score = 0;
      else if (idx > 0) score = 1;
      else if (e.idLower.includes(q) || e.haystack.includes(q)) score = 2;
      else continue;

      if (e.kind === "command") score -= 0.1;
      hits.push({ ...e, score });
    }
  }

  // Fuzzy only when substring found nothing — keeps keystroke path O(n)
  // substring scans without a second 50k subsequence pass.
  if (hits.length > 0) return hits.toSorted(cmpHit).slice(0, limit);

  for (const part of parts) {
    for (const e of part) {
      if (hits.length >= limit) break;
      if (!fuzzySubsequence(e.haystack, q)) continue;
      hits.push({ ...e, score: 3 + (e.kind === "command" ? -0.1 : 0) });
    }
  }
  return hits.toSorted(cmpHit);
}
