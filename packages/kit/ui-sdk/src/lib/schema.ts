/**
 * Where a node's schema is read from: the whole graph, whatever a projection
 * shows.
 *
 * A projection (`NodeMap`) may hold only part of the graph — under an
 * ontology scope only members, because scope decides which content is listed
 * and navigated to. What that content *means* is not scoped: a field's name,
 * declared type, cardinality, hidden flag and option set, a tag's name and
 * templated fields, and the label of a ref value are resolved against every
 * node.
 *
 * So schema is a type of its own. {@link SchemaIndex} is a read-only view of the
 * whole graph; every function that reads a definition takes a `SchemaIndex`,
 * never a `NodeMap`. Handing a projection to a schema reader is then a compile
 * error rather than a bug that only shows under a scope — which is how the
 * same bug was found four times over before the type existed.
 *
 * A schema is built from the graph snapshot alone ({@link schemaOf}): each
 * snapshot (`wireNodes` identity, which every graph move renews) builds one
 * schema map, so a selector over it is referentially stable and no reader
 * decides what it is. A node map that already is a whole graph — a fixture,
 * a story — is its own schema ({@link schemaOfGraph}).
 */
import type { WireNode } from "@kb/contracts";
import { trashedIn, typeRefsOf } from "@kb/model";
import type { QueryAnswers } from "./replica-queries";
import { GraphProjection, isPartialProjection } from "./graph-projection";
import { graphRowsOf, type GraphRows } from "./graph-rows";
import type { NodeMap, OutlineNode } from "./types";

declare const schemaBrand: unique symbol;

/** The whole graph, read-only, as every field and tag definition is resolved. */
export type SchemaIndex = GraphRows & { readonly [schemaBrand]: true };

/** What a schema is built from: the graph snapshot. */
export interface SchemaSource {
  readonly wireNodes: readonly WireNode[];
}

interface Built {
  readonly wire: readonly WireNode[];
  readonly schema: SchemaIndex;
}

/** The page's graph as rows, carried to each snapshot asked for (`GraphProjection`). */
const projection = new GraphProjection();

/**
 * The schemas built last, newest first: a move's before and after, which are
 * both read while it runs. A new one reuses, per node, the object of the
 * first of them that holds an equal node, so a node's identity changes
 * exactly when its content does, whatever order readers ask in.
 */
let built: readonly [Built?, Built?] = [];

/**
 * The schema of a graph snapshot: every node. Asking for one of the last two
 * snapshots built changes nothing; any other is carried from the newest.
 */
export function schemaOf(snapshot: SchemaSource): SchemaIndex {
  const [newest, before] = built;
  if (newest?.wire === snapshot.wireNodes) return newest.schema;
  if (before?.wire === snapshot.wireNodes) return before.schema;
  const earlier = before === undefined ? [] : [before.schema];
  const schema = schemaOfGraph(projection.carry(snapshot.wireNodes, earlier));
  built = [{ wire: snapshot.wireNodes, schema }, newest];
  return schema;
}

/**
 * A node map that is the whole graph, as its schema. The brand is asserted
 * here and nowhere else; {@link schemaOf} builds its map through it. A scope's
 * projection is refused: it is part of the graph, and a schema is all of it.
 */
export function schemaOfGraph(graph: ReadonlyMap<string, OutlineNode>): SchemaIndex {
  if (isPartialProjection(graph)) {
    throw new Error("schemaOfGraph: a scoped projection is part of the graph, not its schema");
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the one place a map becomes a SchemaIndex; the caller hands the whole graph
  return graphRowsOf(graph) as unknown as SchemaIndex;
}

const trashedByRows = new WeakMap<ReadonlyMap<string, OutlineNode>, ReadonlyMap<string, string>>();

/**
 * Every node of `nodes` that is in Trash, each with its root (`trashedIn`),
 * read once a version. A list code draws leaves them out, as the page's
 * queries do by themselves (DESIGN.md → Removal → Out of sight).
 */
export function trashedOf(nodes: ReadonlyMap<string, OutlineNode>): ReadonlyMap<string, string> {
  let trashed = trashedByRows.get(nodes);
  if (trashed === undefined) {
    trashed = trashedIn(nodes);
    trashedByRows.set(nodes, trashed);
  }
  return trashed;
}

/** The rows of `nodes` that are not in Trash: what a list that walks them all is of. */
export function liveRows(nodes: ReadonlyMap<string, OutlineNode>): readonly OutlineNode[] {
  const trashed = trashedOf(nodes);
  return [...nodes.values()].filter((row) => !trashed.has(row.id));
}

/** The rows of `schema` whose kind slot names `kind`, but for those in Trash: a picker's tags (`sys.tag`) or fields (`sys.field`). */
export function rowsOfKind(schema: SchemaIndex, kind: string): readonly OutlineNode[] {
  const trashed = trashedOf(schema);
  return schema
    .naming(kind)
    .filter((row) => typeRefsOf(row).includes(kind) && !trashed.has(row.id));
}

/**
 * Everything a field value's editor resolves against, as one value: the
 * schema, the outline as shown, and the replica's query answers a declared
 * target query is read from. Editors take this and derive the rest themselves — which option set a
 * field declares, and where its picker searches (`refSearchOf`) — so no
 * surface computes, or forgets to pass, a part of it.
 */
export interface FieldContext {
  readonly schema: SchemaIndex;
  readonly outline: ReadonlyMap<string, OutlineNode>;
  readonly queries: QueryAnswers | null;
}

/** Rows and the schema they resolve against: what a reader of rows by id takes. */
export interface RowSource {
  readonly schema: SchemaIndex;
  readonly nodes: NodeMap;
}

/** What a field context is built from: the rows, their schema and the query answers. */
export interface FieldContextSource extends RowSource {
  readonly queries: QueryAnswers | null;
}

const contexts = new WeakMap<NodeMap, FieldContext>();

/**
 * The field context of a source — the one constructor. One object per
 * projection map, schema and query answers, so a selector over it is referentially
 * stable.
 */
export function fieldContextOf(source: FieldContextSource): FieldContext {
  const cached = contexts.get(source.nodes);
  if (
    cached !== undefined &&
    cached.queries === source.queries &&
    cached.schema === source.schema
  ) {
    return cached;
  }
  const context: FieldContext = {
    schema: source.schema,
    outline: source.nodes,
    queries: source.queries,
  };
  contexts.set(source.nodes, context);
  return context;
}
