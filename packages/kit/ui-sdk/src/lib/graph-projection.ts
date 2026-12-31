/**
 * The graph as rows, carried from one snapshot to the next.
 *
 * A row is read from its own node, the place it stands at, the definitions
 * it names (its tags' chips, and whether they draw a field), and, for a
 * contextual reference, whether its target can open. So a move projects the
 * nodes it changed, the children that changed parent, the rows naming a
 * definition that reads differently after it, and the references whose target
 * came to open or stopped; every other row is the object it was. A graph is
 * projected whole by the same carry, from no nodes, so there is one way to
 * build a row and one way to build them all.
 */
import type { WireNode } from "@kb/contracts";
import {
  hasQueryDef,
  isChipTag,
  isContextualRef,
  isScaffolding,
  movesTrash,
  type NodeLike,
  refName,
  refStateOf,
  shownNodeOf,
  StoreState,
  type StoreTx,
  trashedIn,
  typeRefsOf,
} from "@kb/model";
import { ReadMemo } from "@kb/query";
import { drawsFields, type FieldsDrawn, fieldsDrawnIn } from "./field-visibility";
import { type GraphRows, names, RowMap } from "./graph-rows";
import { sameOutlineNode } from "./graph-view";
import type { SchemaIndex } from "./schema";
import { isTag, tagColorOf, tagPalette, type TagPalette } from "./tag-color";
import { type NodeMap, type OutlineNode, type TagBadge, WORKSPACE_ROOT_ID } from "./types";

/** What a tag's chip says of the tag, whatever node wears it. */
type Chip = Pick<TagBadge, "name" | "state">;

/** What a row reads of the graph beside its node and its place. */
interface Definitions {
  /** The `#tag` chips `node` shows (`chipTagsOf`), each with its name and colour. */
  readonly tagsOf: (node: WireNode) => TagBadge[];
  /** The colour `node` paints as a tag; none for any other node. */
  readonly tagColor: (node: WireNode) => string | undefined;
  /** Whether a row of `node` can open ({@link canOpen}). */
  readonly opens: (node: WireNode) => boolean;
}

/**
 * Whether opening a row of `node` shows anything: the node the row shows (a
 * contextual reference's target) has children, a query or a field to draw,
 * set or not. A row that can open rests closed, so this is its default too
 * (`OutlineNode.collapsed`).
 */
function canOpen(
  node: NodeLike,
  nodeOf: (id: string) => NodeLike | undefined,
  drawn: FieldsDrawn,
): boolean {
  const shown = shownNodeOf(node, nodeOf);
  return shown.children.length > 0 || hasQueryDef(shown.props) || drawsFields(shown, drawn);
}

/** The node a row stands under in `state`: its parent, the workspace for a root, none for scaffolding. */
function parentIn(state: StoreState, id: string): string | null {
  const parent = state.parentOf(id);
  if (parent !== undefined) return parent;
  const node = state.get(id);
  return node === undefined || isScaffolding(node) ? null : WORKSPACE_ROOT_ID;
}

/**
 * Top-level outline roots: the nodes nested under no other node, but the
 * store's scaffolding (`isScaffolding`), so a top-level tag is a root as any
 * node is (DESIGN-UI.md → Outline editor, "The home outline").
 */
function rootIdsIn(state: StoreState): string[] {
  const roots = state.roots();
  return Array.from({ length: roots.length }, (_, at) => roots.at(at)).flatMap((root) =>
    root === undefined || isScaffolding(root) ? [] : [root.id],
  );
}

/** The top-level outline roots of `nodes`, in their order. */
export function forestRootIds(nodes: readonly WireNode[]): string[] {
  return rootIdsIn(StoreState.of(nodes));
}

/** The workspace's own row: the parent of every top-level root. */
function workspaceRow(state: StoreState): OutlineNode {
  return {
    id: WORKSPACE_ROOT_ID,
    text: "Home",
    parentId: null,
    children: rootIdsIn(state),
    collapsed: false,
    props: {},
    createdAt: "",
    updatedAt: "",
    tags: [],
  };
}

function rowOf(node: WireNode, state: StoreState, definitions: Definitions): OutlineNode {
  const tagColor = definitions.tagColor(node);
  return {
    id: node.id,
    text: node.text,
    parentId: parentIn(state, node.id),
    children: [...node.children],
    collapsed: definitions.opens(node),
    props: node.props,
    createdAt: node.createdAt,
    updatedAt: node.updatedAt,
    tags: definitions.tagsOf(node),
    ...(tagColor === undefined ? {} : { tagColor }),
  };
}

/** The first of `earlier`'s rows that says what `row` does, else `row`: a row keeps its object while it says the same. */
function kept(row: OutlineNode, earlier: readonly NodeMap[]): OutlineNode {
  for (const rows of earlier) {
    const before = rows.get(row.id);
    if (before !== undefined && sameOutlineNode(before, row)) return before;
  }
  return row;
}

/**
 * What moved from `last`, the snapshot `state` holds, to `wire`. A node is a
 * value, so the same object is the same node; what was written stands where it
 * stood, and what is new stands last, as a store keeps its nodes. Null when
 * `wire` is in another order, or `last` holds a node twice, which no write
 * makes.
 */
function moveBetween(
  last: readonly WireNode[],
  state: StoreState,
  wire: readonly WireNode[],
): StoreTx | null {
  if (state.size !== last.length) return null;
  const tx: StoreTx = { upserts: [], deletes: [] };
  let at = 0;
  let created = false;
  for (const node of wire) {
    if (node !== last[at] && state.get(node.id) === undefined) {
      created = true;
      tx.upserts.push(node);
      continue;
    }
    if (created) return null;
    let stood = last[at];
    for (; stood !== undefined && stood.id !== node.id; stood = last[at]) {
      tx.deletes.push(stood.id);
      at += 1;
    }
    if (stood === undefined) return null;
    if (stood !== node) tx.upserts.push(node);
    at += 1;
  }
  for (const node of last.slice(at)) tx.deletes.push(node.id);
  return tx;
}

/** The tags `after` paints another colour than `before`. */
function repainted(before: TagPalette, after: TagPalette): string[] {
  return [...after].filter(([tag, color]) => before.get(tag) !== color).map(([tag]) => tag);
}

/** Whether two maps hold the same values by the same keys. */
function sameEntries(a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>): boolean {
  return a.size === b.size && [...a].every(([key, value]) => b.get(key) === value);
}

/** The rows of a whole graph, kept as it moves. */
export class GraphProjection {
  #wire: readonly WireNode[] = [];
  #graph = new StoreState();
  /** What is in Trash (`trashedIn`): one map until something goes in or comes out. */
  #trashed: ReadonlyMap<string, string> = new Map();
  #rows = new RowMap();
  #palette: TagPalette = new Map();
  /** Each id named as a kind → what its chip says, or null where no chip shows it. */
  readonly #chips = new ReadMemo<Chip | null>(
    (id, nodeOf) =>
      isChipTag(id, nodeOf)
        ? { name: refName(id, nodeOf), state: refStateOf(id, nodeOf, this.#trashed) }
        : null,
    (id) => this.#graph.get(id),
    (a, b) => a?.name === b?.name && a?.state === b?.state,
  );
  /** Each field and each tag named → whether it draws a field ({@link FieldsDrawn}). */
  readonly #fields = new ReadMemo<boolean>(
    (field, nodeOf) => fieldsDrawnIn({ get: nodeOf }).field(field),
    (id) => this.#graph.get(id),
  );
  readonly #templates = new ReadMemo<boolean>(
    (tag, nodeOf) => fieldsDrawnIn({ get: nodeOf }).tag(tag),
    (id) => this.#graph.get(id),
  );
  /** Each contextual reference → whether its row can open, which its target says. */
  readonly #references = new ReadMemo<boolean>(
    (id, nodeOf) => {
      const row = nodeOf(id);
      return row !== undefined && canOpen(row, nodeOf, fieldsDrawnIn({ get: nodeOf }));
    },
    (id) => this.#graph.get(id),
  );
  readonly #definitions: Definitions = {
    tagsOf: (node) =>
      typeRefsOf(node).flatMap((id) => {
        const chip = this.#chips.get(id);
        if (chip === null) return [];
        return [{ id, ...chip, color: tagColorOf(id, this.#palette) }];
      }),
    tagColor: (node) => this.#palette.get(node.id),
    opens: (node) =>
      isContextualRef(node)
        ? this.#references.get(node.id)
        : canOpen(node, (id) => this.#graph.get(id), {
            field: (field) => this.#fields.get(field),
            tag: (tag) => this.#templates.get(tag),
          }),
  };

  /**
   * Move to `wire`, and answer its rows, in its order. A row that says what
   * it said in the last rows, or in one of `earlier`'s, is that object, so a
   * row's identity changes exactly when what it shows does: a reader depends
   * on the rows it read and not on the map (`lib/graph-read.ts`).
   */
  carry(wire: readonly WireNode[], earlier: readonly NodeMap[] = []): GraphRows {
    const from = [this.#rows, ...earlier];
    let tx = moveBetween(this.#wire, this.#graph, wire);
    if (tx === null) {
      this.#forget();
      tx = { upserts: [...wire], deletes: [] };
    }
    const moved = [...tx.deletes, ...tx.upserts.map((node) => node.id)];
    const was = new Map(moved.map((id) => [id, this.#graph.get(id)]));
    const { redefined, painted, references } = this.#move(tx, moved, wire);

    const stale = new Set([...moved, ...painted, ...references]);
    const relatives = [...was.values(), ...tx.upserts].flatMap((node) => node?.children ?? []);
    for (const id of relatives) if (this.#stoodElsewhere(id)) stale.add(id);
    if (redefined.size > 0) for (const node of wire) if (names(node, redefined)) stale.add(node.id);

    const isRoot = (id: string): boolean => parentIn(this.#graph, id) === WORKSPACE_ROOT_ID;
    const rootMoved = (id: string): boolean =>
      this.#stoodElsewhere(id)
        ? isRoot(id) || this.#rows.get(id)?.parentId === WORKSPACE_ROOT_ID
        : isRoot(id) && was.get(id)?.order !== this.#graph.get(id)?.order;
    const rows = new Map<string, OutlineNode | undefined>();
    if (!this.#rows.has(WORKSPACE_ROOT_ID) || [...stale].some(rootMoved))
      rows.set(WORKSPACE_ROOT_ID, kept(workspaceRow(this.#graph), from));
    for (const id of stale) {
      const node = this.#graph.get(id);
      rows.set(id, node && kept(rowOf(node, this.#graph, this.#definitions), from));
    }
    this.#rows = this.#rows.followedBy(rows, wire, this.#trashed);
    return this.#rows;
  }

  /** Whether `id` stood under another parent in the last rows than it does now. */
  #stoodElsewhere(id: string): boolean {
    return this.#rows.get(id)?.parentId !== parentIn(this.#graph, id);
  }

  /**
   * Apply `tx`, which moves `moved`, and answer what reads differently after
   * it: the definitions, the tags among them that paint another colour, and
   * the contextual references that can now open or no longer do.
   */
  #move(
    tx: StoreTx,
    moved: readonly string[],
    wire: readonly WireNode[],
  ): {
    readonly redefined: ReadonlySet<string>;
    readonly painted: readonly string[];
    readonly references: readonly string[];
  } {
    const chips = this.#chips.forget(moved);
    const fields = this.#fields.forget(moved);
    const templates = this.#templates.forget(moved);
    const references = this.#references.forget(moved);
    const tagWas = moved.some((id) => isTag(this.#graph.get(id)));
    const made = tx.upserts.some(({ id }) => !this.#graph.has(id));
    this.#wire = wire;
    this.#graph.apply(tx);
    if (movesTrash(this.#trashed, { written: moved, made }))
      for (const [id, chip] of this.#chips.forget(this.#readTrash())) chips.set(id, chip);
    const palette = tagWas || tx.upserts.some(isTag) ? tagPalette(wire) : this.#palette;
    const painted = repainted(this.#palette, palette);
    this.#palette = palette;
    return {
      redefined: new Set([
        ...this.#chips.changed(chips),
        ...this.#fields.changed(fields),
        ...this.#templates.changed(templates),
        ...painted,
      ]),
      painted,
      references: this.#references.changed(references),
    };
  }

  /**
   * Read what is in Trash again, and answer what went in or came out: the
   * map is the one it was where that is nothing.
   */
  #readTrash(): readonly string[] {
    const [was, now] = [this.#trashed, trashedIn(this.#graph)];
    if (sameEntries(was, now)) return [];
    this.#trashed = now;
    const [out, come] = [
      [...was.keys()].filter((id) => !now.has(id)),
      [...now.keys()].filter((id) => !was.has(id)),
    ];
    return [...out, ...come];
  }

  /** Hold no graph again. */
  #forget(): void {
    this.#wire = [];
    this.#graph = new StoreState();
    this.#trashed = new Map();
    this.#rows = new RowMap();
    this.#palette = new Map();
    this.#chips.clear();
    this.#fields.clear();
    this.#templates.clear();
    this.#references.clear();
  }
}

/** A graph with no snapshot before it, as rows: what a carried one is held to, and a test's way to its rows. */
export function wireToOutlineMap(wire: readonly WireNode[]): GraphRows {
  return new GraphProjection().carry(wire);
}

/** Every map projected of part of a graph: a scope's rows. */
const parts = new WeakSet<ReadonlyMap<string, OutlineNode>>();

/**
 * Whether `map` was projected from part of its graph, so it is no schema: a
 * definition outside it would be missing (`lib/schema.ts`).
 */
export function isPartialProjection(map: ReadonlyMap<string, OutlineNode>): boolean {
  return parts.has(map);
}

/**
 * Part of a graph as rows: `shown`, nodes of the graph with the children each
 * shows there. Where a row stands is read from `shown`; what its chips say,
 * whether its fields show and what it references are the whole graph's
 * (`schema`), so none depends on which content is shown. A row that says what it did in
 * `earlier` is that object.
 */
export function partOfGraph(
  shown: readonly WireNode[],
  schema: SchemaIndex,
  earlier: readonly NodeMap[] = [],
): NodeMap {
  const state = StoreState.of(shown);
  const nodeOf = (id: string) => schema.get(id);
  const drawn = fieldsDrawnIn(schema);
  const templates = new ReadMemo<boolean>((tag) => drawn.tag(tag), nodeOf);
  const definitions: Definitions = {
    tagsOf: (node) => schema.get(node.id)?.tags ?? [],
    tagColor: (node) => schema.get(node.id)?.tagColor,
    opens: (node) =>
      canOpen(node, nodeOf, { field: drawn.field, tag: (tag) => templates.get(tag) }),
  };
  const rows = new Map([[WORKSPACE_ROOT_ID, kept(workspaceRow(state), earlier)]]);
  for (const node of shown) rows.set(node.id, kept(rowOf(node, state, definitions), earlier));
  parts.add(rows);
  return rows;
}
