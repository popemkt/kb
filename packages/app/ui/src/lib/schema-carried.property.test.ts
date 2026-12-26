/**
 * The page's rows are carried from one snapshot to the next (`schemaOf`), so
 * five things must hold whatever moved: the rows are those the snapshot
 * projects to on its own, in its order; a row that says what it said is the
 * object it was; so is the list of rows naming a definition while none of
 * them changed; the rows of a snapshot read the same whatever moves after;
 * and a move reads the nodes it reaches, not the graph.
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { WireNode } from "@kb/contracts";
import { SYSTEM_IDS } from "@kb/model";
import {
  changedRows,
  schemaOf,
  type SchemaIndex,
  wireToOutlineMap,
  WORKSPACE_ROOT_ID,
} from "@kb/ui-sdk";

const AT = "2026-01-01T00:00:00.000Z";
const ref = (v: string) => ({ t: "ref" as const, v });
const is = (...kinds: string[]) => ({ [SYSTEM_IDS.typeField]: kinds.map(ref) });

const node = (id: string, extra: Partial<WireNode> = {}): WireNode => ({
  id,
  text: id,
  props: {},
  children: [],
  createdAt: AT,
  updatedAt: AT,
  ...extra,
});

/**
 * Three tags, one named by a reference and one that brings a field; a field
 * shown and one hidden; rows that name them; and a row that shows another.
 */
const START: readonly WireNode[] = [
  node(SYSTEM_IDS.typeField, { props: { [SYSTEM_IDS.showField]: [ref(SYSTEM_IDS.showNever)] } }),
  node("t.todo", { props: is(SYSTEM_IDS.tag) }),
  node("t.of", { text: "of [[n.word]]", props: is(SYSTEM_IDS.tag) }),
  node("n.word", { text: "word" }),
  node("t.with", { props: { ...is(SYSTEM_IDS.tag), [SYSTEM_IDS.fieldsField]: [ref("f.shown")] } }),
  node("f.shown", { props: is(SYSTEM_IDS.field) }),
  node("f.hidden", {
    props: { ...is(SYSTEM_IDS.field), [SYSTEM_IDS.showField]: [ref(SYSTEM_IDS.showNever)] },
  }),
  node("n.a", { children: ["n.a1", "n.a2"], order: "a" }),
  node("n.a1", { props: is("t.todo", "t.of"), children: ["n.a11"] }),
  node("n.a11", { props: { "f.hidden": [{ t: "str", v: "x" }] } }),
  node("n.a2", { props: { ...is("t.of"), "f.shown": [{ t: "str", v: "x" }] } }),
  node("n.b", { props: is("t.todo"), order: "b" }),
  node("n.with", { props: is("t.with"), order: "b" }),
  node("n.shows", { props: { [SYSTEM_IDS.refTargetField]: [ref("n.with")] }, order: "b" }),
];

/** What a move may set of a node besides its text and its place: what other rows read of it. */
const PROPS: readonly WireNode["props"][] = [
  {},
  is(SYSTEM_IDS.tag),
  { ...is(SYSTEM_IDS.tag), [SYSTEM_IDS.colorField]: [{ t: "str", v: "#ef4444" }] },
  is(SYSTEM_IDS.field),
  { ...is(SYSTEM_IDS.field), [SYSTEM_IDS.showField]: [ref(SYSTEM_IDS.showNever)] },
  is("t.todo"),
  is("t.of", "n.word"),
  { "f.shown": [{ t: "str", v: "y" }], "f.hidden": [{ t: "str", v: "y" }] },
  { [SYSTEM_IDS.queryField]: [{ t: "str", v: "[:find ?id]" }] },
  is("t.with"),
  { ...is(SYSTEM_IDS.tag), [SYSTEM_IDS.fieldsField]: [ref("f.hidden")] },
  { ...is(SYSTEM_IDS.tag), [SYSTEM_IDS.extendsField]: [ref("t.with")] },
  { [SYSTEM_IDS.refTargetField]: [ref("n.a2")] },
  { [SYSTEM_IDS.refTargetField]: [ref("n.b")] },
];

/** The definitions whose rows are asked for: the kinds, a tag, and two fields. */
const NAMED = [SYSTEM_IDS.tag, "t.todo", "f.shown", SYSTEM_IDS.queryField];

type Move =
  | { readonly kind: "text" | "same" | "delete"; readonly at: number }
  | { readonly kind: "props"; readonly at: number; readonly props: number }
  | { readonly kind: "order"; readonly at: number; readonly order: string }
  | { readonly kind: "place" | "create" | "list"; readonly at: number; readonly under: number }
  | { readonly kind: "drop"; readonly at: number };

const at = fc.nat(40);
const move: fc.Arbitrary<Move> = fc.oneof(
  fc.record({ kind: fc.constantFrom("text" as const, "same" as const, "delete" as const), at }),
  fc.record({ kind: fc.constant("props" as const), at, props: fc.nat(PROPS.length - 1) }),
  fc.record({ kind: fc.constant("order" as const), at, order: fc.constantFrom("a", "b", "c") }),
  fc.record({ kind: fc.constantFrom("place" as const, "create" as const), at, under: at }),
);

/** What only a hand edit leaves: a child listed besides where it is listed already, and one that is no node. */
const handEdit: fc.Arbitrary<Move> = fc.oneof(
  fc.record({ kind: fc.constant("list" as const), at, under: at }),
  fc.record({ kind: fc.constant("drop" as const), at }),
);

/** The ids under `id`, itself included. */
function subtree(nodes: ReadonlyMap<string, WireNode>, id: string): Set<string> {
  const ids = new Set([id]);
  for (const each of ids) for (const child of nodes.get(each)?.children ?? []) ids.add(child);
  return ids;
}

/** `id` under `parent` as its last child, or among the roots when `parent` is `id` itself or under it. */
function placed(nodes: Map<string, WireNode>, id: string, parent: string): void {
  for (const [each, holder] of nodes)
    if (holder.children.includes(id))
      nodes.set(each, { ...holder, children: holder.children.filter((child) => child !== id) });
  const to = subtree(nodes, id).has(parent) ? undefined : nodes.get(parent);
  if (to !== undefined) nodes.set(parent, { ...to, children: [...to.children, id] });
}

/** `nodes` after `moves`, each on the node its number picks. */
function moved(nodes: readonly WireNode[], moves: readonly Move[], serial: number): WireNode[] {
  const next = new Map(nodes.map((each) => [each.id, each]));
  for (const [i, each] of moves.entries()) {
    const ids = [...next.keys()];
    const id = ids[each.at % ids.length];
    const was = id === undefined ? undefined : next.get(id);
    if (was === undefined) continue;
    if (each.kind === "text") next.set(was.id, { ...was, text: `${was.text}!` });
    if (each.kind === "same") next.set(was.id, { ...was });
    if (each.kind === "props") next.set(was.id, { ...was, props: PROPS[each.props] ?? {} });
    if (each.kind === "order") next.set(was.id, { ...was, order: each.order });
    if (each.kind === "place") placed(next, was.id, ids[each.under % ids.length] ?? was.id);
    if (each.kind === "list") {
      const parent = next.get(ids[each.under % ids.length] ?? "");
      if (parent !== undefined)
        next.set(parent.id, { ...parent, children: [...parent.children, was.id] });
    }
    if (each.kind === "drop") next.delete(was.id);
    if (each.kind === "create") {
      const made = node(`n.${serial}.${i}`);
      next.set(made.id, made);
      placed(next, made.id, ids[each.under % ids.length] ?? made.id);
    }
    if (each.kind === "delete") {
      const gone = subtree(next, was.id);
      placed(next, was.id, was.id);
      for (const under of gone) next.delete(under);
    }
  }
  return [...next.values()];
}

/** The rows of `to` that are not `from`'s objects, by their ids. */
const changedIds = (from: SchemaIndex, to: SchemaIndex): string[] =>
  [...to].filter(([id, row]) => from.get(id) !== row).map(([id]) => id);

describe("the rows carried from one snapshot to the next", () => {
  it.each([
    ["of an outline a store writes", move],
    ["of one a hand edit left unsound", fc.oneof({ weight: 4, arbitrary: move }, handEdit)],
  ])(
    "are the rows the snapshot projects to on its own, each the object it was while it says the same: %s",
    (_, any) => {
      fc.assert(
        fc.property(fc.array(fc.array(any, { maxLength: 4 }), { maxLength: 8 }), (steps) => {
          let nodes: readonly WireNode[] = [...START];
          let rows = schemaOf({ wireNodes: nodes });
          const versions = [{ rows, read: [...rows], walk: rows.entries() }];
          for (const [serial, moves] of steps.entries()) {
            const named = NAMED.map((definition) => rows.naming(definition));
            nodes = moved(nodes, moves, serial);
            const next = schemaOf({ wireNodes: nodes });
            const whole = wireToOutlineMap(nodes);
            expect([...next]).toEqual([...whole]);
            for (const [id, row] of next) {
              const was = rows.get(id);
              if (was !== undefined && was !== row) expect(row, id).not.toEqual(was);
            }
            for (const [n, was] of named.entries()) {
              const definition = NAMED[n] ?? "";
              const naming = next.naming(definition);
              expect(naming).toEqual(whole.naming(definition));
              const stands =
                naming.length === was.length && naming.every((row, i) => row === was[i]);
              if (stands) expect(naming, definition).toBe(was);
            }
            rows = next;
            versions.push({ rows, read: [...rows], walk: rows.entries() });
          }
          for (const { rows: version, read, walk } of versions) {
            const same = (now: readonly (readonly [string, unknown])[]) =>
              now.length === read.length &&
              now.every(([id, row], i) => {
                const stood = read[i];
                return stood !== undefined && stood[0] === id && stood[1] === row;
              });
            expect(version.size).toBe(read.length);
            expect(same([...walk])).toBe(true);
            expect(same([...version])).toBe(true);
            for (const [id] of rows) expect(version.get(id)).toBe(new Map(read).get(id));
            expect(
              changedRows(version, rows)
                ?.map(({ id }) => id)
                .toSorted(),
            ).toEqual(changedIds(version, rows).toSorted());
          }
        }),
        { numRuns: 100 },
      );
    },
  );

  it("follow a snapshot in another order, one that shares nothing with the last, and one that holds a node twice", () => {
    const nodes = [...START];
    schemaOf({ wireNodes: nodes });
    const reversed = nodes.toReversed();
    expect([...schemaOf({ wireNodes: reversed })]).toEqual([...wireToOutlineMap(reversed)]);
    const other = [node("x.1", { children: ["x.2"] }), node("x.2")];
    expect([...schemaOf({ wireNodes: other })]).toEqual([...wireToOutlineMap(other)]);
    const twice = [...other, node("x.1")];
    expect([...schemaOf({ wireNodes: twice })]).toEqual([...wireToOutlineMap(twice)]);
    expect([...schemaOf({ wireNodes: other })]).toEqual([...wireToOutlineMap(other)]);
  });

  it("stand as the snapshot says while a node has two parents, and after", () => {
    let wireNodes = [node("p", { children: ["x"] }), node("q"), node("x")];
    const follow = (id: string, change: Partial<WireNode>): void => {
      wireNodes = wireNodes.map((each) => (each.id === id ? { ...each, ...change } : each));
      expect([...schemaOf({ wireNodes })]).toEqual([...wireToOutlineMap(wireNodes)]);
    };
    follow("q", { children: ["x"] });
    follow("p", { text: "written" });
    follow("q", { children: [] });
    follow("q", { children: ["x"] });
    follow("p", { children: [] });
    follow("x", { text: "written" });
  });

  it("read the node a text edit changed, and no other", () => {
    const read = new Set<string>();
    // Every node tells what is read of it; which node it is, and its place in the array, is free.
    const told = (each: WireNode): WireNode => {
      const fields = Object.entries(each).filter(([key]) => key !== "id");
      const spied = fields.map(([key, value]) => {
        const get = () => {
          read.add(each.id);
          return value;
        };
        return [key, { enumerable: true, get }] as const;
      });
      return Object.defineProperties({ ...each }, Object.fromEntries(spied));
    };
    const nodes = START.map(told);
    const before = schemaOf({ wireNodes: nodes });
    const edited = nodes.map((each) => (each.id === "n.a1" ? told({ ...each, text: "a" }) : each));
    read.clear();
    const after = schemaOf({ wireNodes: edited });
    expect(after.get("n.a1")?.text).toBe("a");
    expect([...read]).toEqual(["n.a1"]);
    expect(changedIds(before, after)).toEqual(["n.a1"]);
  });

  it("read a definition's rows again when what it says changed, and only then", () => {
    const nodes = [...START];
    const before = schemaOf({ wireNodes: nodes });
    const described = nodes.map((each) =>
      each.id === "t.of" ? { ...each, updatedAt: "2026-01-02T00:00:00.000Z" } : each,
    );
    const after = schemaOf({ wireNodes: described });
    expect(changedIds(before, after)).toEqual(["t.of"]);
    // The tag's name is read through the word it references.
    const renamed = schemaOf({
      wireNodes: described.map((each) => (each.id === "n.word" ? { ...each, text: "deed" } : each)),
    });
    expect(changedIds(after, renamed)).toEqual(["n.word", "n.a1", "n.a2"]);
    expect(renamed.get("n.a2")?.tags[0]?.name).toBe("of deed");
    expect(renamed.get(WORKSPACE_ROOT_ID)).toBe(before.get(WORKSPACE_ROOT_ID));
  });

  it("read a tag's rows and the rows that show them again when what its template draws changed", () => {
    const nodes = [...START];
    const before = schemaOf({ wireNodes: nodes });
    expect(["n.with", "n.shows"].map((id) => before.get(id)?.collapsed)).toEqual([true, true]);
    const bare = nodes.map((each) =>
      each.id === "t.with" ? { ...each, props: is(SYSTEM_IDS.tag) } : each,
    );
    const after = schemaOf({ wireNodes: bare });
    expect(changedIds(before, after)).toEqual(["t.with", "n.with", "n.shows"]);
    expect(["n.with", "n.shows"].map((id) => after.get(id)?.collapsed)).toEqual([false, false]);
  });
});
