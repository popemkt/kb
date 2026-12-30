import { Effect, Predicate, Result } from "effect";
import { z } from "zod";
import {
  type ActionDefinition,
  type CaptureTarget,
  CreateFieldsSchema,
  KbCtx,
  type KbStore,
  type Place,
  RestoredSchema,
  sayingRestored,
} from "@kb/contracts";
import {
  ResolveError,
  cardinalityOf,
  currentIso,
  currentLocalDate,
  declaresOptionSet,
  domainError,
  fieldTypeOf,
  freshId,
  isSysPrefixed,
  mentionSpans,
  nodeName,
  parseTypedValue,
  present,
  replaceMentions,
  resolveFieldIn,
  resolveTagIn,
  typeRefsOf,
  SYSTEM_IDS,
  type DomainError,
  type FieldType,
  type KbNode,
  type LocalDate,
  type NodeId,
  type NodeGraph,
  type ParsedValue,
  type StoredGraph,
  type TagRules,
  IndexedNodes,
  planNodeAdd,
  syncDomain,
  type PropEntry,
} from "@kb/model";
import {
  OUTLINE_FORMAT_IDS,
  outlineFieldNames,
  outlineFormat,
  type OutlineFormat,
  type OutlineItem,
} from "@kb/outline-paste";
import { forcedBy, nodeAddDef, planMissingFields } from "./actions.ts";
import { InTrashSchema, sayingInTrash } from "./in-trash.ts";
import { placeOf } from "./place.ts";
import { persistPlannedEffect } from "./session.ts";

export const nodeAddTreeDef = {
  id: "node.addTree",
  title: "Add outline",
  description:
    "Create a whole outline in one transaction from text in an outline format: tana (Tana " +
    "Paste, the default), md (Markdown, read as Tana Paste loosened: * and + bullets, and " +
    "unbulleted lines under an item as its property lines or further text), logseq (as md), " +
    "plain (each line an item, nested by indent, nothing in it a tag or a field) or json (the " +
    "tree node.export writes). The grammar: " +
    "nested `- ` items (indent nests), `#tag` / `#[[multi word tag]]`, `field:: value` " +
    "(or `field::` with nested `- value` items for several values), and `[[ref]]` / " +
    "`[[id|label]]` naming a node id or another item of the same outline by its text. " +
    "Top-level items go under parent at position (the end when omitted); an omitted " +
    "parent puts them where captures go, the capture target (today's node while days is " +
    "on and its captures setting says today), and parent: null at the top level. All or " +
    "nothing, unless unresolved is text: then a tag, field or ref that is not here stays text " +
    "and the rest lands. Returns the created ids in tree order and each item's line.",
  mode: { kind: "write" } as const,
  targets: ["parent"],
  mints: "ids",
  places: "parent",
  // Every call is a batch of node.adds: a guard on node.add governs it too,
  // by node.add's own mode.
  batchOf: [nodeAddDef.id],
  inputSchema: z.object({
    outline: z.string(),
    /** The format the outline is written in; html has no reader. */
    format: z.enum(OUTLINE_FORMAT_IDS).optional(),
    parent: z
      .string()
      .nullable()
      .optional()
      .describe(
        "the node its top-level items go under; null for the top level; omitted, the capture target (today's node while days is on)",
      ),
    position: z.number().int().nonnegative().optional(),
    ids: z
      .array(z.string())
      .optional()
      .describe("one id per item in tree order, minted if omitted"),
    createFields: CreateFieldsSchema,
    source: z
      .literal("import")
      .optional()
      .describe("Use import when copying an existing tree, as in a paste."),
    unresolved: z
      .enum(["refuse", "text"])
      .optional()
      .describe(
        "what a tag, a field or a ref that is not here does: refuse the whole outline (the default), or text, stay as it is written, listed in the answer's text",
      ),
    /** Bypass sys.* write-guard (browse yes / break no), as node.add's. */
    force: z.boolean().optional(),
  }),
  outputSchema: z.object({
    /** Every created node, in tree order (an item, then its children). */
    ids: z.array(z.string()),
    /** Each item's 1-based source line → the id it was created with. */
    lines: z.record(z.string(), z.string()),
    /** What `unresolved: "text"` left as text, by line; absent when nothing was. */
    text: z
      .array(
        z.object({ kind: z.enum(["tag", "field", "ref"]), line: z.number(), text: z.string() }),
      )
      .optional(),
    restored: RestoredSchema,
    /** Of the first item: the others of the top level are where it is. */
    inTrash: InTrashSchema,
  }),
} satisfies ActionDefinition;

type NodeAddTreeInput = z.infer<typeof nodeAddTreeDef.inputSchema>;
/** An outline add with its place decided: under `parent`, or the top level for null. */
type PlacedTreeInput = Omit<NodeAddTreeInput, "parent"> & { readonly parent: NodeId | null };

/** One item in tree order: its parent's index in that order (null: top level) and its position. */
interface FlatItem {
  item: OutlineItem;
  parentIndex: number | null;
  position: number | undefined;
}

/** One item in tree order with the id it is created with, and the node it goes under. */
interface PlannedItem {
  item: OutlineItem;
  id: NodeId;
  parent: NodeId | undefined;
  position: number | undefined;
}

/**
 * The items in tree order (an item, then its children). Top-level items take
 * consecutive positions from the caller's position, so the outline lands as
 * one block wherever a single `node.add` would have put its first item.
 */
function flatten(items: readonly OutlineItem[], position: number | undefined): FlatItem[] {
  const out: FlatItem[] = [];
  const walk = (list: readonly OutlineItem[], parentIndex: number | null): void => {
    for (const [index, item] of list.entries()) {
      const self = out.length;
      const start = parentIndex === null ? position : 0;
      out.push({ item, parentIndex, position: start === undefined ? undefined : start + index });
      walk(item.children, self);
    }
  };
  walk(items, null);
  return out;
}

/**
 * How an outline names a node in a ref: by an id the graph holds, else by the
 * text of one of the outline's own items (an earlier or a later one — the
 * outline lands at once). A name no item has, or that two items share, is
 * refused; nothing is ever guessed or created for it.
 */
function refResolver(graph: NodeGraph, planned: readonly { item: OutlineItem; id: NodeId }[]) {
  const byText = new Map<string, NodeId[]>();
  for (const { item, id } of planned) byText.set(item.text, [...(byText.get(item.text) ?? []), id]);
  return (target: string): NodeId => {
    if (graph.has(target)) return target;
    const local = byText.get(target) ?? [];
    const [only] = local;
    if (local.length === 1 && only !== undefined) return only;
    if (local.length > 1) {
      throw new ResolveError(
        "ambiguous",
        `[[${target}]] names ${local.length} items of this outline; link one by its id instead`,
        { ref: target, ids: local },
      );
    }
    throw new ResolveError(
      "not_found",
      `unresolved reference [[${target}]]: no node has that id and no item of this outline has that text`,
      { ref: target },
    );
  };
}

type Resolve = ReturnType<typeof refResolver>;

/** `text` with every ref pointing at its id: an existing id's token is kept as written. */
function linkText(text: string, resolve: Resolve): string {
  return replaceMentions(text, (span) => {
    const id = resolve(span.id);
    return id === span.id ? text.slice(span.start, span.end) : `[[${id}|${span.label ?? span.id}]]`;
  });
}

/** A field's own options, when its options are its children (an option set), each with its name. */
interface FieldOption {
  readonly id: NodeId;
  readonly name: string;
}

function optionsOf(fieldId: NodeId, graph: NodeGraph): readonly FieldOption[] {
  const field = graph.get(fieldId);
  if (!declaresOptionSet(field)) return [];
  const nodeOf = (id: NodeId) => graph.get(id);
  return (field?.children ?? []).map((id) => ({ id, name: nodeName(id, nodeOf) }));
}

/**
 * A bare ref value: an id the graph holds; else, for a field whose options
 * are its children, exactly one option's name, as its picker shows it (a
 * name a person types resolves to an id once, here); else an item of the
 * outline, by its text. A name two options share is refused.
 */
function bareRef(raw: string, resolve: Resolve, graph: NodeGraph, options: readonly FieldOption[]) {
  if (graph.has(raw)) return raw;
  const named = options.filter((option) => option.name === raw.trim());
  const [only] = named;
  if (named.length > 1) {
    throw new ResolveError(
      "ambiguous",
      `${named.length} options are named ${raw.trim()}; name one by its id instead`,
      { option: raw.trim(), ids: named.map((option) => option.id) },
    );
  }
  return only === undefined ? resolve(raw) : only.id;
}

/** What an item's field values are read against. */
interface ValueReading {
  readonly resolve: Resolve;
  readonly graph: NodeGraph;
  /** The field's options, when it is a ref field. */
  readonly options: readonly FieldOption[];
  /** The writer's today, for a relative date. */
  readonly today: LocalDate;
}

/**
 * One field value read as its field's type. A ref field's value is one ref:
 * a whole `[[id]]` / `[[item text]]` token, or a bare id, option name or
 * item text (`bareRef`), resolved like any ref; text around a token is
 * refused, since a ref holds no prose. Every other type reads the text, its
 * refs linked, through the one `parseTypedValue`, a relative date against the
 * writer's `today`.
 */
function readValue(
  raw: string,
  type: FieldType,
  { resolve, graph, options, today }: ValueReading,
): ParsedValue {
  if (type !== "ref") return parseTypedValue(linkText(raw, resolve), type, { today });
  const spans = mentionSpans(raw);
  const [only] = spans;
  if (only === undefined) {
    return { ok: true, value: { t: "ref", v: bareRef(raw, resolve, graph, options) } };
  }
  if (spans.length === 1 && only.start === 0 && only.end === raw.length) {
    return { ok: true, value: { t: "ref", v: resolve(only.id) } };
  }
  return {
    ok: false,
    reason: `a ref value is one [[id]] or [[item text]] token alone, or a bare id or item text: ${raw}`,
  };
}

/** Prefix a failure with the outline line it belongs to. */
const atLine =
  (line: number) =>
  (err: DomainError): DomainError =>
    domainError(err.code, `outline line ${line}: ${err.message}`, {
      line,
      ...(Predicate.isObject(err.details) ? err.details : {}),
    });

/**
 * The outline line a commit's refusal belongs to: the item it names, or the
 * first item when it names the parent the outline is pasted under (only the
 * top level is placed there). Null when it names neither.
 */
function refusedLine(
  err: DomainError,
  parent: NodeId | undefined,
  lines: Readonly<Record<string, NodeId>>,
): number | null {
  const refused = Predicate.isObject(err.details) ? err.details.id : undefined;
  if (typeof refused !== "string") return null;
  const numbers = Object.keys(lines).map(Number);
  const own = numbers.find((line) => lines[String(line)] === refused);
  if (own !== undefined) return own;
  return refused === parent && numbers.length > 0 ? Math.min(...numbers) : null;
}

/** What an item's fields are read against: what refs name, the graph, and the writer's today. */
type FieldReading = Pick<ValueReading, "resolve" | "graph" | "today">;

/**
 * One field of an item as prop entries, each value read as the field's declared
 * type. A field that holds one value (`cardinalityOf`) and is given a second by
 * the same item, here or by a field line already read (`held`), is refused at
 * the second value's line — the commit's integrity check would refuse it too,
 * but could not say where.
 */
const fieldEntries = Effect.fnUntraced(function* (
  field: OutlineItem["fields"][number],
  { graph, resolve, today }: FieldReading,
  held: readonly PropEntry[],
) {
  const fieldId = yield* syncDomain(() => resolveFieldIn(graph, field.name)).pipe(
    Effect.mapError(atLine(field.line)),
  );
  const props = graph.get(fieldId)?.props;
  const nodeOf = (id: NodeId) => graph.get(id);
  const type = fieldTypeOf(props, nodeOf);
  const single = cardinalityOf(props, nodeOf) === "one";
  const options = type === "ref" ? optionsOf(fieldId, graph) : [];
  const entries: PropEntry[] = [];
  for (const { line, raw } of field.values) {
    if (single && (entries.length > 0 || held.some((entry) => entry.field === fieldId))) {
      return yield* domainError(
        "invalid_input",
        `outline line ${line}: ${field.name} holds one value, and this item gives it another`,
        { line, field: field.name },
      );
    }
    const read = yield* syncDomain(() =>
      readValue(raw, type, { resolve, graph, options, today }),
    ).pipe(Effect.mapError(atLine(line)));
    if (!read.ok) {
      return yield* domainError(
        "invalid_input",
        `outline line ${line}: ${field.name} is a ${type} field; ${read.reason}`,
        { line, field: field.name },
      );
    }
    entries.push({ field: fieldId, value: read.value });
  }
  return entries;
});

/** An item's fields as prop entries. */
const itemProps = Effect.fnUntraced(function* (item: OutlineItem, reading: FieldReading) {
  const entries: PropEntry[] = [];
  for (const field of item.fields) entries.push(...(yield* fieldEntries(field, reading, entries)));
  return entries;
});

/** One mark or ref `unresolved: "text"` left as text. */
type LeftAsText = NonNullable<z.infer<typeof nodeAddTreeDef.outputSchema>["text"]>[number];

/** Whether `resolve` names one thing: false for what it refuses to name. */
function names(resolve: () => unknown): boolean {
  try {
    resolve();
    return true;
  } catch (err) {
    if (err instanceof ResolveError) return false;
    throw err;
  }
}

/** Whether `name` is one tag or field here, by its name or its id: another node's id is neither. */
function isOne(kind: "tag" | "field", name: string, graph: NodeGraph): boolean {
  const resolve = kind === "tag" ? resolveTagIn : resolveFieldIn;
  return names(() => {
    const node = graph.get(resolve(graph, name));
    if (!typeRefsOf(node).includes(SYSTEM_IDS[kind])) {
      throw new ResolveError("not_found", `${name} is no ${kind}`);
    }
  });
}

/** What refs among `items` name, before the items have ids: each is known by its line. */
const refsAmong = (items: readonly OutlineItem[], graph: NodeGraph): Resolve =>
  refResolver(
    graph,
    items.map((item) => ({ item, id: String(item.line) })),
  );

/**
 * Write each ref of `items` that names nothing as its words, and answer those.
 * A text that changes may be the one another ref names, so it is asked again
 * until every ref left names one node.
 */
function refsToWords(items: readonly OutlineItem[], graph: NodeGraph): LeftAsText[] {
  const left: LeftAsText[] = [];
  for (let before = -1; before !== left.length;) {
    before = left.length;
    const resolve = refsAmong(items, graph);
    const written = (raw: string, line: number) =>
      replaceMentions(raw, (span) => {
        if (names(() => resolve(span.id))) return raw.slice(span.start, span.end);
        const text = span.label ?? span.id;
        left.push({ kind: "ref", line, text });
        return text;
      });
    for (const item of items) {
      item.text = written(item.text, item.line);
      for (const value of item.fields.flatMap((field) => field.values)) {
        value.raw = written(value.raw, value.line);
      }
    }
  }
  return left;
}

/**
 * The outline read with each tag, field and ref that is not here left as the
 * text it is written in (`unresolved: "text"`), so the plan refuses none of
 * them. A field line whose value does not read as its field's type stays text
 * too. That changes what its line is, so the outline is read again until every
 * field in it reads.
 */
const readLeavingText = Effect.fnUntraced(function* (
  read: NonNullable<OutlineFormat["read"]>,
  { outline, createFields }: Pick<NodeAddTreeInput, "outline" | "createFields">,
  graph: NodeGraph,
) {
  const today = yield* currentLocalDate;
  const unread = new Set<number>();
  const isMade = (name: string) => createFields === true && !isSysPrefixed(name);
  for (;;) {
    const parsed = read(outline, (mark) =>
      mark.kind === "tag"
        ? isOne("tag", mark.name, graph)
        : !unread.has(mark.line) && (isOne("field", mark.name, graph) || isMade(mark.name)),
    );
    if (!parsed.ok) return parsed;
    const items = flatten(parsed.items, undefined).map(({ item }) => item);
    const refs = refsToWords(items, graph);
    const reading = { graph, resolve: refsAmong(items, graph), today };
    const before = unread.size;
    for (const item of items) {
      const entries: PropEntry[] = [];
      for (const field of item.fields) {
        // A field this same write makes is a text one, which any value reads as.
        if (!isOne("field", field.name, graph)) continue;
        const values = yield* Effect.result(fieldEntries(field, reading, entries));
        if (Result.isSuccess(values)) entries.push(...values.success);
        else unread.add(field.line);
      }
    }
    if (unread.size > before) continue;
    const words: LeftAsText[] = [...parsed.words, ...refs];
    return { ...parsed, words: words.toSorted((x, y) => x.line - y.line) };
  }
});

/**
 * The plan of `node.addTree` over `graph`, checked but not stored: every
 * item planned by `node.add`'s own planner (`planNodeAdd`: tag and field
 * resolution, cardinality, placement), each step `put`ting
 * its upserts into `graph` so the next one sees them. Beyond what `node.add`
 * does, refs in text and values are resolved and rewritten first
 * (`linkText`), a dangling one is refused, and a one-valued field given two
 * values by one item is refused at its line, unless the caller asked for what
 * is not here to stay text (`readLeavingText`). Any failure names its line,
 * a refusal of the commit's system-write rule included (`refusedLine`).
 */
export const planNodeAddTreeEffect = Effect.fn("node.addTree.plan")(function* (
  input: PlacedTreeInput,
  graph: NodeGraph,
  rules: TagRules,
): Effect.fn.Return<
  z.infer<typeof nodeAddTreeDef.outputSchema> & { upserts: KbNode[] },
  DomainError
> {
  const format = outlineFormat(input.format ?? "tana");
  if (format.read === undefined) {
    return yield* domainError(
      "invalid_input",
      `${format.label} (${format.id}) has no reader: it is written for other programs, never read back`,
    );
  }
  const parsed =
    input.unresolved === "text"
      ? yield* readLeavingText(format.read, input, graph)
      : format.read(input.outline);
  if (!parsed.ok) {
    return yield* domainError("invalid_input", `outline line ${parsed.line}: ${parsed.reason}`, {
      line: parsed.line,
    });
  }
  if (parsed.items.length === 0) {
    return yield* domainError("invalid_input", "the outline has no items");
  }
  const at = yield* currentIso;
  const today = yield* currentLocalDate;
  const flat = flatten(parsed.items, input.position);
  const ids: NodeId[] = input.ids ?? [];
  if (input.ids !== undefined && ids.length !== flat.length) {
    return yield* domainError(
      "invalid_input",
      `expected ${flat.length} outline ids, got ${ids.length}`,
    );
  }
  while (ids.length < flat.length) ids.push(yield* freshId);
  const idAt = (index: number): NodeId =>
    present(ids[index], "node.addTree has one id per flattened item");
  const planned: PlannedItem[] = flat.map(({ item, parentIndex, position }, index) => ({
    item,
    id: idAt(index),
    parent: parentIndex === null ? (input.parent ?? undefined) : idAt(parentIndex),
    position,
  }));

  const written = new Set<NodeId>(
    yield* planMissingFields(graph, input.createFields, outlineFieldNames(parsed.items), at, rules),
  );
  const resolve = refResolver(graph, planned);

  for (const { item, id, parent, position } of planned) {
    const props = yield* itemProps(item, { graph, resolve, today });
    const { written: wrote } = yield* syncDomain(() =>
      planNodeAdd(
        graph,
        {
          source: input.source,
          text: linkText(item.text, resolve),
          props,
          tags: item.tags,
          ...(parent === undefined ? {} : { parent }),
          ...(position === undefined ? {} : { position }),
          ...(input.force === true ? { force: true } : {}),
        },
        id,
        at,
        rules,
      ),
    ).pipe(Effect.mapError(atLine(item.line)));
    for (const w of wrote) written.add(w);
  }

  return {
    ids,
    lines: Object.fromEntries(planned.map(({ item, id }) => [String(item.line), id])),
    ...(parsed.words.length > 0 ? { text: [...parsed.words] } : {}),
    upserts: [...written].map((id) => present(graph.get(id), "a written node is in the graph")),
  };
});

/**
 * `node.addTree`: a whole outline as one transaction — its plan at its
 * place (`placeOf`, with what the capture target makes there) over the
 * session's stored graph, committed once on the state it was
 * planned from (`persistPlannedEffect`): one integrity check, one
 * transaction-log entry, one undo step. Any failure, on any line, writes
 * nothing.
 */
export const nodeAddTreeEffect = Effect.fn("node.addTree")(function* (
  input: NodeAddTreeInput,
): Effect.fn.Return<
  z.infer<typeof nodeAddTreeDef.outputSchema>,
  DomainError,
  KbCtx | KbStore | CaptureTarget
> {
  const ctx = yield* KbCtx;
  // The last plan made, so a refused commit can name the line it refused.
  let last: { readonly place: Place; readonly lines: Record<string, NodeId> } | null = null;
  const plan = Effect.fn("node.addTree.placed")(function* (stored: StoredGraph) {
    const place = yield* placeOf(input.parent, stored, ctx.rules);
    const graph = IndexedNodes.over(stored, place.upserts);
    const tree = yield* planNodeAddTreeEffect({ ...input, parent: place.parent }, graph, ctx.rules);
    last = { place, lines: tree.lines };
    return {
      ...tree,
      upserts: graph.upserts(tree.upserts.map(({ id }) => id)),
      deletes: [],
      place,
    };
  });
  const planned = yield* persistPlannedEffect(ctx, plan, forcedBy(input)).pipe(
    Effect.mapError((err) => {
      const line =
        last === null ? null : refusedLine(err, last.place.parent ?? undefined, last.lines);
      return line === null ? err : atLine(line)(err);
    }),
  );
  const { ids, lines, text, place } = present(planned, "an outline add always writes");
  const first = present(ids[0], "an outline has an item");
  return {
    ids,
    lines,
    ...(text === undefined ? {} : { text }),
    ...sayingRestored(place),
    ...sayingInTrash(ctx.index.stored, first),
  };
});
