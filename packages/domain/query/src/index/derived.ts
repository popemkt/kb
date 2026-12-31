import {
  extractMentions,
  fieldTypeOf,
  own,
  SYSTEM_IDS,
  tagChains,
  typeRefsOf,
  type FieldType,
  type KbNode,
  type NodeId,
  type PropValue,
} from "@kb/model";

/**
 * The ref attributes an index derives from a node, beside the ones a
 * node states (its id, text, children and props): each is one entry of one
 * table (`CORE_DERIVED`), named once with its cardinality and fed by the
 * carriers declared for it. The index reads only the table, so a new way of
 * pointing at a node is a carrier added to an entry, and a new derived
 * relation is an entry — never a second pass beside it.
 *
 * `:node/mentions` is THE reference relation — "this node references that
 * one" — and it is carrier-independent by design. A question about the
 * relation ("what references X?" — `kb backlinks`, the UI's References
 * section) never has to remember which carrier was used; asking twice and
 * unioning at every call site is the second `if` on one distinction that
 * Rule 1 forbids. The carrier distinction survives only where it is
 * genuinely a lens: the graph's `mention` / `ref-prop` edge kinds, which
 * label provenance and scan text and props separately for exactly that
 * reason.
 */

/**
 * The declared type of each field, in the graph a node is read in: how a
 * carrier tells a date from text when both are stored as `{t:"str"}`.
 */
export type FieldTypes = (field: NodeId) => FieldType;

/** {@link FieldTypes} over the graph `nodeOf` reads, as every surface reads a field's type (`fieldTypeOf`). */
export function fieldTypesIn(nodeOf: (id: NodeId) => KbNode | undefined): FieldTypes {
  return (field) => fieldTypeOf(nodeOf(field)?.props, nodeOf);
}

/**
 * A reference by key: the nodes whose `field` holds the text `value`,
 * whatever their ids. A family whose nodes are found by a key it manages
 * (a day by its date) names them so, and a node it reaches this way is
 * referenced under any id, made by any path.
 */
export interface KeyRef {
  readonly field: NodeId;
  readonly value: string;
}

/**
 * What a carrier may read of the graph beyond the node it reads. The index
 * that hands it over knows what each read depends on, so it reads a node
 * again when any of that changes: a field's type, or which nodes hold a key.
 */
export interface GraphReads {
  /** Each field's declared type (`FieldTypes`). */
  readonly fieldType: FieldTypes;
  /** The nodes holding `key` ({@link KeyRef}), in no particular order. */
  readonly holders: (key: KeyRef) => readonly NodeId[];
  /** `tag`, then every tag it extends (`tagAncestors`): what a node of it is. */
  readonly ancestors: (tag: NodeId) => readonly NodeId[];
}

/**
 * {@link GraphReads} over the graph `nodeOf` reads, held for one read of
 * it and dropped: who holds a key is a scan of `nodes`, once per field, and
 * each tag's chain is walked once (`tagChains`), however many nodes carry it.
 */
export function graphReadsIn(
  nodeOf: (id: NodeId) => KbNode | undefined,
  nodes: () => Iterable<KbNode>,
): GraphReads {
  const byField = new Map<NodeId, Map<string, NodeId[]>>();
  return {
    fieldType: fieldTypesIn(nodeOf),
    ancestors: tagChains(nodeOf).ancestors,
    holders: (key) => {
      let values = byField.get(key.field);
      if (values === undefined) {
        values = keyHolders(nodes(), key.field);
        byField.set(key.field, values);
      }
      return values.get(key.value) ?? [];
    },
  };
}

/** Who holds each text value of `field` among `nodes`: value → their ids, in node order. */
export function keyHolders(nodes: Iterable<KbNode>, field: NodeId): Map<string, NodeId[]> {
  const values = new Map<string, NodeId[]>();
  for (const node of nodes)
    for (const value of keysOf(node, field)) {
      const holders = values.get(value);
      if (holders === undefined) values.set(value, [node.id]);
      else holders.push(node.id);
    }
  return values;
}

/** The text values `node` holds in `field`: the keys it holds there. */
export function keysOf(node: Pick<KbNode, "props"> | undefined, field: NodeId): Set<string> {
  const out = new Set<string>();
  for (const pv of own(node?.props, field) ?? []) if (pv.t === "str") out.add(pv.v);
  return out;
}

/**
 * One reference a carrier reads off a node: the id it names, and the field
 * whose value names it. A reference in no field (the node's own text, the
 * owner a host hands the index) has none.
 */
export interface CarriedRef {
  readonly id: NodeId;
  readonly field?: NodeId;
}

/**
 * One way a node points at other nodes: the references it reads, resolvable
 * or not, in order. What it reads is the node itself and the declared type of
 * each field the node holds, and nothing else of the graph, so the index
 * knows when to read it again: when the node changes, when a target starts
 * or stops existing, or when a field it holds changes type.
 */
interface RefCarrier {
  readonly refsOf: (node: KbNode, reads: GraphReads) => Iterable<CarriedRef>;
  readonly unwritten: Unwritten;
}

/**
 * What a carrier may read a reference from where the id it names is not
 * written: the value a node holds as its key in a field, any value of the
 * fields it says, or the nodes it says. None of them where it says none. Who
 * refers to a node is looked for among the nodes its id is written in
 * ({@link mayReferTo}), so each of these is looked for or read besides.
 */
interface Unwritten {
  readonly key?: NodeId;
  readonly field?: (field: NodeId) => boolean;
  readonly node?: (id: NodeId) => boolean;
}

/**
 * A derived ref attribute: one fact per (node, target that
 * exists) from every carrier feeding it, deduplicated, so the attribute
 * reads the same whichever carrier produced a reference.
 */
export interface DerivedRef {
  readonly attr: `:node/${string}`;
  readonly cardinality: "one" | "many";
  readonly carriers: readonly RefCarrier[];
}

/**
 * Every id a node mentions in text: `[[id]]` tokens in its own text and in
 * each text (`{t:"str"}`) value it holds. A token is a mention wherever the
 * text lives — a text field's value is written, rendered and followed exactly
 * like node text, so it references exactly like node text. In order, with
 * repeats (a caller that wants a set dedupes).
 */
export function nodeMentions(node: Pick<KbNode, "text" | "props">): NodeId[] {
  return textTokens(node).map((ref) => ref.id);
}

/** {@link nodeMentions} as references: a token in a text value is in that value's field. */
function textTokens(node: Pick<KbNode, "text" | "props">): CarriedRef[] {
  const out: CarriedRef[] = extractMentions(node.text).map((id) => ({ id }));
  for (const [field, values] of Object.entries(node.props)) {
    for (const pv of values)
      if (pv.t === "str") out.push(...extractMentions(pv.v).map((id) => ({ id, field })));
  }
  return out;
}

/** A `[[id]]` token in text, the node's own or a text value's (`nodeMentions`). */
const TEXT_TOKENS: RefCarrier = { refsOf: textTokens, unwritten: {} };

/** A `{t:"ref"}` prop value, in any field except the creation record (origin metadata, not a mention). */
const REF_PROPS: RefCarrier = {
  refsOf: (node) =>
    Object.entries(node.props).flatMap(([field, values]) =>
      field === SYSTEM_IDS.createdByField
        ? []
        : values.flatMap((pv) => (pv.t === "ref" ? [{ id: pv.v, field }] : [])),
    ),
  unwritten: {},
};

/**
 * Each tag a node is: each it carries (`sys.f.type`) and every tag each
 * extends, the chain read off the graph, so a node of `#meeting` that
 * extends `#event` is an `#event` too.
 */
const KINDS: RefCarrier = {
  refsOf: (node, reads) =>
    typeRefsOf(node).flatMap((tag) => reads.ancestors(tag).map((id) => ({ id }))),
  unwritten: { field: (id) => id === SYSTEM_IDS.typeField },
};

/** The reference relation's attribute: "this node references that one" (`CORE_DERIVED`). */
const REFERENCE_ATTR = ":node/mentions";

/** The carriers that feed the reference relation in `derived`. */
function referenceCarriers(derived: readonly DerivedRef[]): readonly RefCarrier[] {
  return derived.find((d) => d.attr === REFERENCE_ATTR)?.carriers ?? [];
}

/**
 * The derived ref attributes every index builds:
 * - `:node/mentions`, the reference relation, fed by text and ref props;
 * - `:node/owner`, the declaration a seeded node came from, as its family's
 *   node. It is fed only by the owners a host hands the index
 *   (`derivedWith`), so an index built without them derives none;
 * - `:node/is`, each tag a node is, subtypes included: `sys.f.type` closed
 *   over `sys.f.extends` (`KINDS`). `[?n :f/sys.f.type ?t]` stays "tagged
 *   exactly", and `[?n :node/is ?t]` is "is a".
 */
const CORE_DERIVED: readonly DerivedRef[] = [
  { attr: REFERENCE_ATTR, cardinality: "many", carriers: [TEXT_TOKENS, REF_PROPS] },
  { attr: ":node/owner", cardinality: "one", carriers: [] },
  { attr: ":node/is", cardinality: "many", carriers: [KINDS] },
];

/** The field a value is in, as a {@link ValueRefCarrier} reads it: its id and declared type. */
interface ValueField {
  readonly id: NodeId;
  readonly type: FieldType;
}

/**
 * Values that carry references a family knows how to read, beyond `[[id]]`
 * tokens and ref values: a canvas document's cards in the canvas field, or
 * a date in any date-typed field. A family declares it
 * (`ExtensionDeclaration.refCarriers`), and the reference relation reads it
 * as one more carrier.
 */
export interface ValueRefCarrier {
  /** The one field whose values it reads; absent, it reads every field's. */
  readonly field?: NodeId;
  /**
   * What one value points at, given the field it is in: node ids, or keys
   * the nodes it means hold ({@link KeyRef}); none for a value it cannot read.
   */
  readonly refsOf: (value: PropValue, field: ValueField) => Iterable<NodeId | KeyRef>;
  /**
   * What is written, in a value it reads, of each node the value points at: its
   * `id`, or what it holds in the field `key` ({@link KeyRef}), as it is or
   * spelled with a backslash. Who refers to a node (`NodeIndex.referrersOf`)
   * is looked for by what is written. Unsaid, as for an id worked out from the
   * value, every value it reads is read for that, which is always right and
   * takes longer.
   */
  readonly writes?: "id" | { readonly key: NodeId };
}

/** The values `node` holds that a carrier of `field` reads, by the field they are in, in prop order. */
function valuesIn(node: KbNode, field: NodeId | undefined): [NodeId, readonly PropValue[]][] {
  if (field === undefined) return Object.entries(node.props);
  const values = own(node.props, field);
  return values === undefined ? [] : [[field, values]];
}

/** `carrier` as a node's carrier: what each value it reads points at, in prop order. */
function valueCarrier({ field, refsOf, writes }: ValueRefCarrier): RefCarrier {
  const anywhere: Unwritten = { field: (held) => (field ?? held) === held };
  return {
    unwritten: writes === undefined ? anywhere : writes === "id" ? {} : writes,
    refsOf: (node, reads) => {
      const refs: CarriedRef[] = [];
      for (const [held, values] of valuesIn(node, field)) {
        const at: ValueField = { id: held, type: reads.fieldType(held) };
        for (const value of values)
          for (const target of refsOf(value, at))
            for (const id of typeof target === "string" ? [target] : reads.holders(target))
              refs.push({ id, field: held });
      }
      return refs;
    },
  };
}

/**
 * Each seeded node's owner, as the id of the node it is owned by: the
 * family node (`sys.extension.<name>`) of the declaration whose seed holds
 * it. A family's own node is one of its seed's, but a node is never its own
 * owner, so it carries none.
 */
function ownerCarrier(owners: ReadonlyMap<NodeId, NodeId>): RefCarrier {
  return {
    unwritten: { node: (id) => owners.has(id) },
    refsOf: (node) => {
      const owner = owners.get(node.id);
      return owner === undefined || owner === node.id ? [] : [{ id: owner }];
    },
  };
}

/** What the families of a host add to `CORE_DERIVED`, read from their declarations and their fold. */
export interface DerivedSources {
  /** The values they say carry references (`ValueRefCarrier`). */
  readonly carriers?: readonly ValueRefCarrier[];
  /** Who owns each node they seed, as the owner's node id (`ownerCarrier`). */
  readonly owners?: ReadonlyMap<NodeId, NodeId>;
}

/**
 * `CORE_DERIVED`, each entry fed by what `sources` add to it: each value
 * carrier feeds the reference relation, and the owners feed `:node/owner`
 * and, an owner being a node its seed points at, the reference relation too,
 * so a family's node lists what it seeds among its References.
 */
export function derivedWith({ carriers = [], owners }: DerivedSources): readonly DerivedRef[] {
  const owner = owners === undefined ? [] : [ownerCarrier(owners)];
  const fed: Readonly<Record<DerivedRef["attr"], readonly RefCarrier[]>> = {
    [REFERENCE_ATTR]: [...carriers.map(valueCarrier), ...owner],
    ":node/owner": owner,
  };
  return CORE_DERIVED.map((entry) => ({
    ...entry,
    carriers: [...entry.carriers, ...(fed[entry.attr] ?? [])],
  }));
}

/**
 * What each derived attribute's carriers read off `node`, its fields typed
 * by `reads`: the references it makes by them, in order.
 */
function carriedBy(
  node: KbNode,
  derived: readonly DerivedRef[],
  reads: GraphReads,
): { readonly attr: string; readonly refs: readonly CarriedRef[] }[] {
  return derived.map((entry) => ({ attr: entry.attr, refs: derivedTargets(node, entry, reads) }));
}

/**
 * What `entry`'s carriers read off `node`, the graph read by `reads`: the
 * ids it points at by that attribute, each with the field it was read from,
 * in order, resolvable or not, repeats kept (its facts keep each target
 * that exists, once).
 */
export function derivedTargets(node: KbNode, entry: DerivedRef, reads: GraphReads): CarriedRef[] {
  return entry.carriers.flatMap((carrier) => [...carrier.refsOf(node, reads)]);
}

/**
 * Every id `node` points at ({@link nodeRefs}), given what its carriers
 * read: its children, each prop's key (the field node the values are of)
 * and each ref value.
 */
function pointedAt(node: KbNode, carried: ReturnType<typeof carriedBy>): Set<NodeId> {
  const refs = new Set<NodeId>(node.children);
  for (const [field, values] of Object.entries(node.props)) {
    refs.add(field);
    for (const pv of values) if (pv.t === "ref") refs.add(pv.v);
  }
  for (const carriedRefs of carried) for (const { id } of carriedRefs.refs) refs.add(id);
  return refs;
}

/**
 * Every id `node` points at — a child, a ref value, or any carrier of a
 * derived attribute — resolvable or not. It reads the node and no index, so
 * a node only planned can be asked too.
 */
export function nodeRefs(
  node: KbNode,
  derived: readonly DerivedRef[],
  reads: GraphReads,
): Set<NodeId> {
  return pointedAt(node, carriedBy(node, derived, reads));
}

/**
 * The fields through which `node` references `target`, read by the
 * reference relation's carriers in `derived`, the graph read by `reads`:
 * a ref value's field, a text value's field holding a `[[target]]` token,
 * the field of any value a family's carrier reads as naming `target`. A
 * reference in no field (the node's own text, its owner) adds none.
 */
export function referenceFields(
  node: KbNode,
  target: NodeId,
  derived: readonly DerivedRef[],
  reads: GraphReads,
): Set<NodeId> {
  const fields = new Set<NodeId>();
  for (const carrier of referenceCarriers(derived))
    for (const { id, field } of carrier.refsOf(node, reads))
      if (id === target && field !== undefined) fields.add(field);
  return fields;
}

/**
 * The ids `node` refers to, as who refers to a node is asked
 * (`NodeIndex.referrersOf`): each field it holds, and what the reference
 * relation's carriers in `derived` read off it, less what they read in a
 * field that does not keep what it names (`weak`, `isWeakField`). Its
 * children are not among them: a parent holds a node, and refers to none.
 */
export function refersTo(
  node: KbNode,
  derived: readonly DerivedRef[],
  reads: GraphReads,
  weak: (field: NodeId) => boolean,
): Set<NodeId> {
  const refs = new Set<NodeId>(Object.keys(node.props));
  for (const carrier of referenceCarriers(derived))
    for (const { id, field } of carrier.refsOf(node, reads))
      if (field === undefined || !weak(field)) refs.add(id);
  return refs;
}

/** The most names looked for as one pattern: above it, reading what every node refers to costs no more. */
const MOST_NAMES_IN_A_PATTERN = 1000;

/** Whether one of `names` may be written in a text: one is, or an escape, or there are too many to look for. */
function mayBeWritten(names: ReadonlySet<string>): (text: string) => boolean {
  if (names.size > MOST_NAMES_IN_A_PATTERN) return () => true;
  const plain = ["\\", ...names].map((name) =>
    name.replace(/[\\^$.*+?()[\]{}|]/gu, String.raw`\$&`),
  );
  const pattern = new RegExp(plain.join("|"));
  return (text) => pattern.test(text);
}

/**
 * Whether a node may refer to one of `ids`, asked before what it refers to is
 * read ({@link refersTo}), which costs far more: one is written in its text or
 * in a value, or is a field of it, or a carrier may read one off it that is
 * not written there ({@link Unwritten}). `nodeOf` reads the nodes asked about.
 */
export function mayReferTo(
  ids: ReadonlySet<NodeId>,
  derived: readonly DerivedRef[],
  nodeOf: (id: NodeId) => KbNode | undefined,
): (node: KbNode) => boolean {
  const unwritten = referenceCarriers(derived).map((carrier) => carrier.unwritten);
  const keys = unwritten.flatMap(({ key }) => key ?? []);
  const held = [...ids].flatMap((id) => keys.flatMap((key) => [...keysOf(nodeOf(id), key)]));
  const isWritten = mayBeWritten(new Set([...ids, ...held]));
  const ofField = unwritten.flatMap(({ field }) => field ?? []);
  const ofNode = unwritten.flatMap(({ node }) => node ?? []);
  return ({ id, text, props }) => {
    if (isWritten(text) || ofNode.some((mayRefer) => mayRefer(id))) return true;
    for (const field in props) {
      if (ids.has(field) || ofField.some((mayRefer) => mayRefer(field))) return true;
      for (const { v } of props[field] ?? [])
        if (typeof v === "string" && isWritten(v)) return true;
    }
    return false;
  };
}
