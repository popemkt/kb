/**
 * What ⌘K offers, as candidates of the one picker engine (`@kb/ui-sdk`,
 * `lib/picker`), which matches and ranks them. The index is built once per
 * graph snapshot; a tie in the ranking keeps its order: commands, those that
 * remove a node last, then the nodes last stood at, then the others, the last
 * edited first.
 */
import { BUNDLED_RULES } from "@kb/bundled";
import { SHORTCUT_IDS } from "@kb/keybindings";
import type { WireNode } from "@kb/contracts";
import {
  descriptionOf,
  isSysPrefixed,
  isViewNode,
  nodeTitleOf,
  plainWords,
  SYSTEM_IDS,
} from "@kb/model";
import {
  type NodeMap,
  omitted,
  orderCandidates,
  type PickerCandidate,
  type PickerRow,
  pickerRows,
  placeOf,
  schemaOf,
  schemaZoomKind,
  trashedOf,
  viewHostsIn,
} from "@kb/ui-sdk";

/** Typed searches follow the same exclusions as shown queries. Recent can reopen an unlisted page. */
export interface PaletteIndex {
  /** The commands of the node the palette acts on, in its menu's order (`withNodeCommands`). */
  readonly nodeCommands: readonly PickerCandidate[];
  /** kb's own, by label. */
  readonly commands: readonly PickerCandidate[];
  /**
   * Of the node's commands, those that remove it. They come after kb's own,
   * so a word that names both (trash) goes there on Enter, and deletes nothing.
   */
  readonly removals: readonly PickerCandidate[];
  /**
   * The person's nodes, named the first time they are asked for: naming
   * every node reads the whole graph, and a palette opens on a few.
   */
  readonly nodes: () => readonly PickerCandidate[];
  /** kb's own nodes (`sys.*`): offered to a query for one, or that nothing else answers. */
  readonly system: () => readonly PickerCandidate[];
  /** Node `id` as it is offered, or null when the palette offers none. */
  readonly node: (id: string) => PickerCandidate | null;
}

function isCommandNode(node: WireNode): boolean {
  const types = node.props[SYSTEM_IDS.typeField] ?? [];
  return types.some((v) => v.t === "ref" && v.v === SYSTEM_IDS.command);
}

/** The value of `make`, made the first time it is asked for. */
function once<T>(make: () => T): () => T {
  let held: { readonly value: T } | null = null;
  return () => (held ??= { value: make() }).value;
}

const lastEditedFirst = (a: WireNode, b: WireNode): number =>
  a.updatedAt === b.updatedAt ? 0 : a.updatedAt < b.updatedAt ? 1 : -1;

/**
 * Global discovery excludes commands that require a surface execution context,
 * and a view node no one named (`isArrangement`).
 * A node is offered by its name, its title read plain, and found by its name
 * or by the text its title is not all of (DESIGN.md → Display text; tag
 * behaviours, title).
 */
export function buildPaletteIndex(nodes: readonly WireNode[]): PaletteIndex {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const nodeOf = (id: string) => byId.get(id);
  const schema = schemaOf({ wireNodes: nodes });
  const trashed = trashedOf(schema);
  const hidden = omitted({ stored: byId, trashed, unlistedRoots: BUNDLED_RULES.unlisted });
  const hostOf = viewHostsIn(schema);
  const commands: WireNode[] = [];
  const own: WireNode[] = [];
  const system: WireNode[] = [];
  /** A view of a node that names it, with no name of its own: how that node is shown, which is what a person means. */
  const isArrangement = (node: WireNode) =>
    isViewNode(node) && node.text === "" && hostOf(node.id) !== undefined;
  for (const node of nodes) {
    if (hidden.has(node.id) || isArrangement(node)) continue;
    if (!isCommandNode(node)) (isSysPrefixed(node.id) ? system : own).push(node);
    else if (node.props[SHORTCUT_IDS.commandContext] === undefined) commands.push(node);
  }
  const words = (text: string) => plainWords(text, nodeOf);
  const offered = (node: WireNode): PickerCandidate => {
    const title = nodeTitleOf(node.id, node, nodeOf, hostOf);
    return {
      id: node.id,
      label: words(title),
      hint: descriptionOf(node),
      ...(title === node.text ? {} : { body: node.text.split("\n").map(words).join("\n") }),
    };
  };
  const listed = (part: readonly WireNode[]) =>
    once(() => part.toSorted(lastEditedFirst).map(offered));
  return {
    nodeCommands: [],
    removals: [],
    commands: commands
      .map((node) => {
        const entry = offered(node);
        return typeof entry.hint === "string" && entry.body === undefined
          ? { ...entry, body: entry.hint }
          : entry;
      })
      .toSorted((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id)),
    nodes: listed(own),
    system: listed(system),
    node: (id) => {
      const node = nodeOf(id);
      return node === undefined || trashed.has(id) || isArrangement(node) ? null : offered(node);
    },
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

/** `index` with the nodes `recent`, the last stood at first, ahead of its others. */
export function withRecent(index: PaletteIndex, recent: readonly string[]): PaletteIndex {
  return { ...index, nodes: once(() => orderCandidates(index.nodes(), { recent })) };
}

/**
 * `index` with the commands of one node (`listNodeCommands`): what the node
 * menu offers that node, found by the same search, each noted with the node
 * it acts on. A node command stands in the place of the global
 * one it is: the one it is the face of (`faceOf`), and the one with its own
 * id (a node command a key binds is a command node too). So one act is one
 * row, and no two rows share an id. What finds the global one finds its face.
 */
export function withNodeCommands(
  index: PaletteIndex,
  commands: readonly {
    readonly id: string;
    readonly label: string;
    readonly faceOf?: string | undefined;
    readonly removes: boolean;
  }[],
  target: string,
): PaletteIndex {
  const faced = new Set(
    commands.flatMap((c) => (c.faceOf === undefined ? [c.id] : [c.id, c.faceOf])),
  );
  const offered = (removes: boolean) =>
    commands
      .filter((command) => command.removes === removes)
      .map(({ id, label, faceOf }) => {
        const body = index.commands.find((command) => command.id === faceOf)?.body;
        return { id, label, note: target, ...(body === undefined ? {} : { body }) };
      });
  return {
    ...index,
    commands: index.commands.filter((c) => !faced.has(c.id)),
    nodeCommands: offered(false),
    removals: offered(true),
  };
}

/** Every command `index` offers, in the order a tie keeps. */
const commandsIn = (index: PaletteIndex): readonly PickerCandidate[] => [
  ...index.nodeCommands,
  ...index.commands,
  ...index.removals,
];

/** Whether `id` is a command `index` offers, so picking it runs it; else it is a node to open. */
export const offersCommand = (index: PaletteIndex, id: string): boolean =>
  commandsIn(index).some((command) => command.id === id);

/** At most this many rows answer a query. */
const ROW_LIMIT = 20;
/** At most this many recent nodes lead with nothing typed. */
const RECENT_ROWS = 8;

/**
 * The rows of `index` for `query`. kb's own nodes are left out, as every
 * other list leaves them out, but for a query that spells a system id and
 * for one nothing else answers.
 */
export function searchPalette(index: PaletteIndex, query: string): readonly PickerRow[] {
  const asked = { query, limit: ROW_LIMIT };
  const named = [...commandsIn(index), ...index.nodes()];
  if (isSysPrefixed(query.trim().toLowerCase())) {
    return pickerRows([...named, ...index.system()], asked);
  }
  const rows = pickerRows(named, asked);
  return rows.length > 0 ? rows : pickerRows(index.system(), asked);
}

/**
 * The rows with nothing typed: the nodes `recent`, the last stood at first,
 * then `lead`, then every command of kb's own. The commands of the node the
 * palette acts on are its menu's to list, which `lead` opens.
 */
export function browsePalette(
  index: PaletteIndex,
  recent: readonly string[],
  lead: readonly PickerCandidate[],
): readonly PickerRow[] {
  const nodes = recent.flatMap((id) => index.node(id) ?? []).filter((node) => node.label !== "");
  const offered = [...nodes.slice(0, RECENT_ROWS), ...lead, ...index.commands];
  return pickerRows(offered, { query: "" });
}

/** When a node was last edited, for a row that nothing else tells from another. */
const editedAt = (iso: string): string =>
  new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

/** What a row says of a node: two that say the same cannot be told apart. */
const says = (row: PickerRow): string =>
  row.kind === "item" ? `${row.label.toLowerCase()}\0${row.note ?? ""}` : "";

/**
 * `rows` with a note on each node that says where it lives: that it is a tag
 * or a field, else its place (`placeOf`). Two of one name in one place also
 * say when each was edited. A command keeps the note it has.
 */
export function withPlaces(
  rows: readonly PickerRow[],
  index: PaletteIndex,
  nodes: NodeMap,
): readonly PickerRow[] {
  const placed = rows.map((row): PickerRow => {
    if (row.kind !== "item" || offersCommand(index, row.id)) return row;
    const place = schemaZoomKind(nodes.get(row.id)) ?? placeOf(nodes, row.id);
    return place === undefined ? row : { ...row, note: place };
  });
  const said = new Map<string, number>();
  for (const row of placed) said.set(says(row), (said.get(says(row)) ?? 0) + 1);
  return placed.map((row) => {
    const node = nodes.get(row.id);
    if (row.kind !== "item" || node === undefined || (said.get(says(row)) ?? 0) < 2) return row;
    return { ...row, note: [row.note, editedAt(node.updatedAt)].filter(Boolean).join(" · ") };
  });
}
