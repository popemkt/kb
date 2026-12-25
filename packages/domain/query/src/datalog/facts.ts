/**
 * The graph as the datalog engine reads it: every attribute as a relation
 * between nodes and values, read straight off the node table.
 *
 * Nothing is built ahead of a question. A relation reads a node's own values
 * from the node, scans the table the first time a query needs everyone who
 * holds the attribute, and keeps the reverse (value → who holds it) the first
 * time a query looks a value up. A transaction then moves only the relations
 * some query has read, and says which facts of theirs it changed.
 */
import { own, type KbNode, type NodeId } from "@kb/model";
import { derivedTargets, type DerivedRef } from "../index/derived.ts";
import type { NodeChange, NodeTable } from "../index/node-table.ts";

/**
 * A node as a value of the engine. It is an object and not a number or a
 * string, so a scalar a field stores is never equal to a node, whatever it
 * reads as. A reference whose target does not exist is its id, a string
 * (DESIGN.md → Data model).
 */
export class Entity {
  readonly id: NodeId;
  /** The node as it stands; undefined once it is deleted. */
  node: KbNode | undefined;

  constructor(node: KbNode) {
    this.id = node.id;
    this.node = node;
  }

  toString(): string {
    return this.id;
  }
}

/** What a variable can be bound to: a node, a scalar, or what a function answered. */
export type Value = unknown;

/** The id a lookup ref, `[:node/id "x"]`, names its node by; undefined for any other value. */
export function idLookedUp(value: Value): string | undefined {
  if (!Array.isArray(value) || value.length !== 2 || value[0] !== ":node/id") return undefined;
  const id: unknown = value[1];
  return typeof id === "string" ? id : undefined;
}

/** A fact a transaction added or retracted. */
export interface ChangedFact {
  readonly e: Entity;
  readonly v: Value;
}

/** One attribute, as the engine asks it. A value is listed once per node, however often the node states it. */
export interface Relation {
  /** The one value of an attribute every node holds exactly one of (its id, its text); null for any other. */
  readonly one: ((e: Entity) => Value) | null;
  /** The values `e` holds. */
  of(e: Entity): readonly Value[];
  /** Who holds `v`. */
  holding(v: Value): Iterable<Entity>;
  /** Everyone who holds a value. */
  all(): Iterable<Entity>;
  /** {@link all}, with the values. */
  scan(): Iterable<readonly [Entity, readonly Value[]]>;
  /** About how many nodes hold a value: what a plan is chosen by, never what it answers. */
  size(): number;
  /** About how many nodes hold one given value. */
  sharing(): number;
}

/** A relation as {@link Facts} keeps it in step with the table. */
interface KeptRelation extends Relation {
  /** Of the nodes read so far, those that hold `target`: whom to read again once it is gone. */
  naming(target: Entity): Iterable<Entity>;
  /** Take `e` as it now stands, having stood as `was`; the facts that came and went go to `changed`. */
  restate(e: Entity, was: KbNode | undefined, changed: ChangedFact[]): void;
}

const NONE: readonly Value[] = [];

/** Who holds each value. Most values have one holder, kept bare; a second makes it a set. */
class Holders {
  readonly #of = new Map<Value, Entity | Set<Entity>>();

  get distinct(): number {
    return this.#of.size;
  }

  get(v: Value): Iterable<Entity> {
    const held = this.#of.get(v);
    return held === undefined ? [] : held instanceof Entity ? [held] : held;
  }

  /** Who holds `v`, and nobody after. */
  take(v: Value): Iterable<Entity> {
    const held = this.get(v);
    this.#of.delete(v);
    return held;
  }

  add(v: Value, e: Entity): void {
    const held = this.#of.get(v);
    if (held === undefined) this.#of.set(v, e);
    else if (held instanceof Set) held.add(e);
    else if (held !== e) this.#of.set(v, new Set([held, e]));
  }

  delete(v: Value, e: Entity): void {
    const held = this.#of.get(v);
    if (held === e) this.#of.delete(v);
    else if (held instanceof Set) {
      held.delete(e);
      if (held.size === 0) this.#of.delete(v);
    }
  }
}

/** How many lookups by value a column answers by reading every node before it keeps who holds what. */
const SCANS_BEFORE_KEEPING = 2;

/** An attribute every node holds one value of, read off the node each time. */
class Column implements KeptRelation {
  readonly one: (e: Entity) => Value;
  readonly #entities: ReadonlyMap<NodeId, Entity>;
  readonly #read: (node: KbNode) => Value;
  #lookups = 0;
  #holders: Holders | null = null;

  constructor(entities: ReadonlyMap<NodeId, Entity>, read: (node: KbNode) => Value) {
    this.#entities = entities;
    this.#read = read;
    this.one = (e) => (e.node === undefined ? undefined : read(e.node));
  }

  of(e: Entity): readonly Value[] {
    return e.node === undefined ? NONE : [this.#read(e.node)];
  }

  holding(v: Value): Iterable<Entity> {
    if (this.#holders !== null) return this.#holders.get(v);
    this.#lookups += 1;
    if (this.#lookups <= SCANS_BEFORE_KEEPING) {
      const found: Entity[] = [];
      for (const e of this.#entities.values())
        if (e.node !== undefined && this.#read(e.node) === v) found.push(e);
      return found;
    }
    const holders = new Holders();
    for (const e of this.#entities.values())
      if (e.node !== undefined) holders.add(this.#read(e.node), e);
    this.#holders = holders;
    return holders.get(v);
  }

  all(): Iterable<Entity> {
    return this.#entities.values();
  }

  *scan(): Iterable<readonly [Entity, readonly Value[]]> {
    for (const e of this.#entities.values()) yield [e, this.of(e)];
  }

  size(): number {
    return this.#entities.size;
  }

  sharing(): number {
    return this.#holders === null
      ? Math.sqrt(this.#entities.size)
      : this.#entities.size / Math.max(1, this.#holders.distinct);
  }

  /** None: a node's own text or time is no other node. */
  naming(): Iterable<Entity> {
    return [];
  }

  restate(e: Entity, was: KbNode | undefined, changed: ChangedFact[]): void {
    const before = was === undefined ? undefined : this.#read(was);
    const after = e.node === undefined ? undefined : this.#read(e.node);
    if (before === after) return;
    if (before !== undefined) {
      changed.push({ e, v: before });
      this.#holders?.delete(before, e);
    }
    if (after !== undefined) {
      changed.push({ e, v: after });
      this.#holders?.add(after, e);
    }
  }
}

/** `:node/id`: a column whose holder is the table's own lookup. */
class Identity extends Column {
  readonly #byId: ReadonlyMap<NodeId, Entity>;

  constructor(entities: ReadonlyMap<NodeId, Entity>) {
    super(entities, (node) => node.id);
    this.#byId = entities;
  }

  override holding(v: Value): Iterable<Entity> {
    const e = typeof v === "string" ? this.#byId.get(v) : undefined;
    return e === undefined ? [] : [e];
  }

  override sharing(): number {
    return 1;
  }
}

/** What a {@link Values} reads off a node, which is `e`'s. */
type Reading = (node: KbNode, e: Entity) => readonly Value[];

/**
 * An attribute a node holds any number of values of: its children, a field,
 * a derived reference. The values are remembered as they are first read, one
 * node at a time or all at once, because what they were is not always
 * readable from the node afterwards: a reference is its target while the
 * target exists, and a derived one reads the graph around the node.
 */
class Values implements KeptRelation {
  readonly one = null;
  readonly #entities: ReadonlyMap<NodeId, Entity>;
  readonly #read: Reading;
  /** What is remembered: every node read so far, or once `#whole`, every node that holds a value. */
  readonly #values = new Map<Entity, readonly Value[]>();
  #whole = false;
  /** Who holds each value of `#values`, from the first time it is asked. */
  #holders: Holders | null = null;

  constructor(entities: ReadonlyMap<NodeId, Entity>, read: Reading) {
    this.#entities = entities;
    this.#read = read;
  }

  of(e: Entity): readonly Value[] {
    const known = this.#values.get(e);
    if (known !== undefined) return known;
    if (this.#whole || e.node === undefined) return NONE;
    const values = this.#read(e.node, e);
    this.#remember(e, values);
    return values;
  }

  holding(v: Value): Iterable<Entity> {
    this.#readAll();
    if (!Array.isArray(v)) return this.#held().get(v);
    // A vector is found by what it holds, which no map keyed by value can say.
    return [...this.#values].flatMap(([e, values]) => (includes(values, v) ? [e] : []));
  }

  naming(target: Entity): Iterable<Entity> {
    return this.#held().get(target);
  }

  all(): Iterable<Entity> {
    this.#readAll();
    return this.#values.keys();
  }

  scan(): Iterable<readonly [Entity, readonly Value[]]> {
    this.#readAll();
    return this.#values;
  }

  size(): number {
    return this.#whole ? this.#values.size : this.#entities.size / 2;
  }

  sharing(): number {
    return this.#holders === null
      ? Math.sqrt(this.#entities.size)
      : this.#values.size / Math.max(1, this.#holders.distinct);
  }

  restate(e: Entity, _was: KbNode | undefined, changed: ChangedFact[]): void {
    const known = this.#values.get(e);
    // Never read: no answer was made from what it held, so what it holds now is all the news.
    const before = known ?? NONE;
    const after = e.node === undefined ? NONE : this.#read(e.node, e);
    // A node that is gone is not remembered, not even as one read to hold nothing.
    if (after.length > 0 || (!this.#whole && e.node !== undefined)) this.#values.set(e, after);
    else this.#values.delete(e);
    if (before.length === after.length && before.every((v, i) => sameValue(v, after[i]))) return;
    const [stood, stands] = [among(before), among(after)];
    for (const v of before) {
      if (stands(v)) continue;
      changed.push({ e, v });
      this.#holders?.delete(v, e);
    }
    for (const v of after) {
      if (stood(v)) continue;
      changed.push({ e, v });
      this.#holders?.add(v, e);
    }
  }

  #readAll(): void {
    if (this.#whole) return;
    for (const e of this.#entities.values()) {
      const known = this.#values.get(e);
      if (known?.length === 0) this.#values.delete(e);
      if (known !== undefined || e.node === undefined) continue;
      const values = this.#read(e.node, e);
      if (values.length > 0) this.#remember(e, values);
    }
    this.#whole = true;
  }

  #remember(e: Entity, values: readonly Value[]): void {
    this.#values.set(e, values);
    if (this.#holders !== null) for (const v of values) this.#holders.add(v, e);
  }

  #held(): Holders {
    if (this.#holders !== null) return this.#holders;
    const holders = new Holders();
    for (const [e, values] of this.#values) for (const v of values) holders.add(v, e);
    this.#holders = holders;
    return holders;
  }
}

/**
 * What is read off a node's children as a list: `:node/children`, and
 * `:node/child-order`. A value is a list or a place in one, and does not say
 * whom it names; {@link Facts} keeps that.
 */
class Listing extends Values {
  override naming(): Iterable<Entity> {
    return [];
  }
}

/** A value made of others: a vector, a set or a map, told from another by what it holds. */
type Collection = readonly Value[] | ReadonlySet<Value> | ReadonlyMap<Value, Value>;

export function isCollection(v: Value): v is Collection {
  return Array.isArray(v) || v instanceof Set || v instanceof Map;
}

/** One value or another: the same scalar, the same node, or two collections of a kind that hold the same. */
export function sameValue(a: Value, b: Value): boolean {
  if (a === b) return true;
  if (Array.isArray(a))
    return Array.isArray(b) && a.length === b.length && a.every((v, i) => sameValue(v, b[i]));
  if (a instanceof Set)
    return b instanceof Set && a.size === b.size && [...a].every((v) => b.has(keyIn(b, v)));
  if (!(a instanceof Map && b instanceof Map) || a.size !== b.size) return false;
  return [...a].every(([key, v]) => {
    const kept = keyIn(b, key);
    return b.has(kept) && sameValue(v, b.get(kept));
  });
}

/** `key` as `from` holds it, whose object for the same collection may be another; itself where `from` does not. */
export function keyIn(from: ReadonlySet<Value> | ReadonlyMap<Value, Value>, key: Value): Value {
  if (!isCollection(key)) return key;
  return [...from.keys()].find((each) => sameValue(each, key)) ?? key;
}

/** A map of `pairs`; a key written again keeps its last value. */
export function mapOf(pairs: Iterable<readonly [Value, Value]>): ReadonlyMap<Value, Value> {
  const map = new Map<Value, Value>();
  for (const [key, value] of pairs) map.set(keyIn(map, key), value);
  return map;
}

/** What a collection holds, in its order, a map its pairs; nothing for any other value. */
export function itemsOf(v: Value): readonly Value[] {
  if (Array.isArray(v)) return v;
  return isCollection(v) ? [...v] : [];
}

export function includes(values: readonly Value[], v: Value): boolean {
  return values.some((each) => sameValue(each, v));
}

/** {@link includes} over `values`, asked of many: only a vector is looked for one by one. */
function among(values: readonly Value[]): (v: Value) => boolean {
  const plain = new Set(values);
  return (v) => plain.has(v) || (Array.isArray(v) && includes(values, v));
}

/** `values`, each once, in the order they are first met. */
export function distinct(values: readonly Value[]): readonly Value[] {
  if (values.length < 2) return values;
  const met = [...new Set(values)];
  return met.some(isCollection)
    ? met.filter((v, i) => met.findIndex((each) => sameValue(each, v)) === i)
    : met;
}

/** A field's attribute, `:f/<field id>`. */
const FIELD = ":f/";

/** The attributes a node states itself, in the order a wildcard lists them; its fields are `:f/<id>`. */
const STATED = [
  ":node/id",
  ":node/text",
  ":node/created-at",
  ":node/updated-at",
  ":node/child",
  ":node/child-order",
  ":node/children",
] as const;

/** The node table as relations, each made when a query first names its attribute. */
export class Facts {
  readonly #table: NodeTable;
  readonly #derived: readonly DerivedRef[];
  readonly #entities = new Map<NodeId, Entity>();
  readonly #relations = new Map<string, KeptRelation>();
  /**
   * Each id a relation looked up that no value of it names, and the entities
   * it was read for: an id no node has, and a child in a {@link Listing}.
   * They are read again when that id appears or vanishes.
   */
  readonly #askers = new Holders();

  constructor(table: NodeTable, derived: readonly DerivedRef[]) {
    this.#table = table;
    this.#derived = derived;
    for (const node of table.allNodes()) this.#entities.set(node.id, new Entity(node));
  }

  /** How many nodes there are. */
  get size(): number {
    return this.#entities.size;
  }

  entity(id: NodeId): Entity | undefined {
    return this.#entities.get(id);
  }

  /**
   * A lookup ref, `[:node/id "x"]`, as the node it names, or nothing when
   * there is none; any other value as it is. It reads the ids as a clause
   * does, so {@link follow} says when that node is made or goes.
   */
  resolved(value: Value): Value {
    const id = idLookedUp(value);
    if (id === undefined) return value;
    const [node] = this.relation(":node/id").holding(id);
    return node;
  }

  relation(attr: string): Relation {
    let relation = this.#relations.get(attr);
    if (relation === undefined) {
      relation = this.#make(attr);
      this.#relations.set(attr, relation);
    }
    return relation;
  }

  /** Every attribute the graph may hold a fact of: what a query with a variable attribute ranges over. */
  attributes(): readonly string[] {
    const fields = new Set<string>();
    for (const { node } of this.#entities.values())
      for (const field of Object.keys(node?.props ?? {})) fields.add(`${FIELD}${field}`);
    return [...STATED, ...this.#derived.map(({ attr }) => attr), ...fields];
  }

  /** The attributes `node` may hold a fact of: what a pull of everything reads. */
  attributesOf(node: KbNode): readonly string[] {
    const fields = Object.keys(node.props).map((field) => `${FIELD}${field}`);
    return [...STATED, ...this.#derived.map(({ attr }) => attr), ...fields];
  }

  /** Whether a node holds at most one value of `attr`: its own columns, its children as one vector, a derived attribute that says so. */
  holdsOne(attr: string): boolean {
    if (attr.startsWith(FIELD) || attr === ":node/child" || attr === ":node/child-order")
      return false;
    return this.#derived.find((each) => each.attr === attr)?.cardinality !== "many";
  }

  /**
   * Follow a change the table took: the entities it made, moved and dropped,
   * then every relation a query has read, at each of those, at each node the
   * change restates, and at each read to name one it made or dropped.
   * Answers the facts that came and went, by attribute; an attribute no
   * query has read is not among them.
   */
  follow(change: NodeChange): ReadonlyMap<string, readonly ChangedFact[]> {
    const was = new Map<Entity, KbNode | undefined>();
    const reread = (e: Entity): void => {
      if (!was.has(e)) was.set(e, e.node);
    };
    for (const id of change.removed) {
      const e = this.#entities.get(id);
      if (e === undefined) continue;
      for (const relation of this.#relations.values())
        for (const holder of relation.naming(e)) reread(holder);
      was.set(e, e.node);
      e.node = undefined;
      this.#entities.delete(id);
    }
    for (const node of change.now) {
      const e = this.#entities.get(node.id);
      if (e === undefined) {
        const made = new Entity(node);
        this.#entities.set(node.id, made);
        was.set(made, undefined);
      } else {
        was.set(e, e.node);
        e.node = node;
      }
    }
    for (const { id } of change.restated) {
      const e = this.#entities.get(id);
      if (e !== undefined) reread(e);
    }
    for (const id of [...change.created, ...change.removed])
      for (const e of this.#askers.take(id)) reread(e);
    const changed = new Map<string, readonly ChangedFact[]>();
    for (const [attr, relation] of this.#relations) {
      const facts: ChangedFact[] = [];
      for (const [e, before] of was) relation.restate(e, before, facts);
      if (facts.length > 0) changed.set(attr, facts);
    }
    return changed;
  }

  #make(attr: string): KeptRelation {
    const entities = this.#entities;
    switch (attr) {
      case ":node/id":
        return new Identity(entities);
      case ":node/text":
        return new Column(entities, (node) => node.text);
      case ":node/created-at":
        return new Column(entities, (node) => node.createdAt);
      case ":node/updated-at":
        return new Column(entities, (node) => node.updatedAt);
      case ":node/child":
        return new Values(entities, (node, e) =>
          distinct(node.children.flatMap((id) => this.#target(id, e) ?? [])),
        );
      case ":node/child-order":
        return new Listing(entities, (node, e) =>
          node.children.flatMap((id, i) => (this.#listed(id, e) === undefined ? [] : [i])),
        );
      case ":node/children":
        return new Listing(entities, (node, e) => {
          const children = node.children.flatMap((id) => this.#listed(id, e) ?? []);
          return children.length === 0 ? NONE : [children];
        });
      default:
        return new Values(entities, this.#reader(attr));
    }
  }

  /** How a field's or a derived attribute's values are read off a node; an attribute nobody states has none. */
  #reader(attr: string): Reading {
    if (attr.startsWith(FIELD)) {
      const field = attr.slice(FIELD.length);
      return (node, e) => {
        const values = own(node.props, field);
        if (values === undefined) return NONE;
        return distinct(
          values.map((pv) => (pv.t === "ref" ? (this.#target(pv.v, e) ?? pv.v) : pv.v)),
        );
      };
    }
    const entry = this.#derived.find((each) => each.attr === attr);
    if (entry === undefined) return () => NONE;
    return (node, e) => {
      const targets = derivedTargets(node, entry, this.#table.readsOf(node.id));
      return distinct(targets.flatMap(({ id }) => this.#target(id, e) ?? []));
    };
  }

  /** The node `id` names, looked up for `e`, which holds it. */
  #target(id: NodeId, e: Entity): Entity | undefined {
    const target = this.#entities.get(id);
    if (target === undefined) this.#askers.add(id, e);
    return target;
  }

  /** The node `id` names, looked up for `e`, which holds only its place in a list. */
  #listed(id: NodeId, e: Entity): Entity | undefined {
    this.#askers.add(id, e);
    return this.#entities.get(id);
  }
}
