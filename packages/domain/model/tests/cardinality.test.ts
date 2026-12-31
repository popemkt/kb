/**
 * A field declared `cardinality: one` holds at most one value, and the check
 * lives where value conformance does: `txIntegrityError`, the one check every
 * write passes.
 */
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import {
  IndexedNodes,
  SYSTEM_IDS,
  cardinalityOf,
  planNodeAdd,
  editedProps,
  StoreState,
  txIntegrityError,
  type KbNode,
  type PropEntry,
} from "../src/index.ts";
import { bundledSeed } from "@kb/bundled";

const AT = "2026-01-01T00:00:00.000Z";

function node(id: string, props: KbNode["props"] = {}): KbNode {
  return { id, text: id, props, children: [], createdAt: AT, updatedAt: AT };
}

const SINGLE = node("f.single", {
  [SYSTEM_IDS.fieldTypeField]: [{ t: "ref", v: SYSTEM_IDS.ftNumber }],
  [SYSTEM_IDS.cardinalityField]: [{ t: "ref", v: SYSTEM_IDS.cardinalityOne }],
});
const MULTI = node("f.multi", {
  [SYSTEM_IDS.fieldTypeField]: [{ t: "ref", v: SYSTEM_IDS.ftNumber }],
});

const num = (v: number) => ({ t: "num" as const, v });

describe("cardinality: one", () => {
  test("absent reads as many; the declaration reads as one", () => {
    expect(cardinalityOf(MULTI.props, () => undefined)).toBe("many");
    expect(cardinalityOf(SINGLE.props, () => undefined)).toBe("one");
  });

  test("a checkbox holds one value by its type, whatever it declares", () => {
    const box = node("f.done", {
      [SYSTEM_IDS.fieldTypeField]: [{ t: "ref", v: SYSTEM_IDS.ftCheckbox }],
    });
    const declaredMany = node("f.done2", {
      [SYSTEM_IDS.fieldTypeField]: [{ t: "ref", v: SYSTEM_IDS.ftCheckbox }],
      [SYSTEM_IDS.cardinalityField]: [{ t: "ref", v: SYSTEM_IDS.cardinalityMany }],
    });
    expect(cardinalityOf(box.props, () => undefined)).toBe("one");
    expect(cardinalityOf(declaredMany.props, () => undefined)).toBe("one");
    const stored = node("n", { "f.done": [{ t: "bool", v: true }] });
    const doubled = {
      ...stored,
      props: {
        "f.done": [
          { t: "bool" as const, v: true },
          { t: "bool" as const, v: false },
        ],
      },
    };
    expect(
      txIntegrityError(StoreState.of([box, stored]), { upserts: [doubled], deletes: [] }),
    ).toContain("holds one value");
  });

  test("a second value in a single-valued field is refused, a replacement is not", () => {
    const stored = node("n", { "f.single": [num(95)] });
    const graph = [SINGLE, MULTI, stored];
    const appended = { ...stored, props: { "f.single": [num(95), num(96)] } };
    expect(txIntegrityError(StoreState.of(graph), { upserts: [appended], deletes: [] })).toContain(
      "holds one value",
    );
    const replaced = { ...stored, props: { "f.single": [num(96)] } };
    expect(txIntegrityError(StoreState.of(graph), { upserts: [replaced], deletes: [] })).toBeNull();
  });

  test("a duplicate of the held value is a second value, and is refused", () => {
    const stored = node("n", { "f.single": [num(95)] });
    const doubled = { ...stored, props: { "f.single": [num(95), num(95)] } };
    expect(
      txIntegrityError(StoreState.of([SINGLE, stored]), { upserts: [doubled], deletes: [] }),
    ).toContain("holds one value");
  });

  test("a many-valued field takes any number of values", () => {
    const n = node("n", { "f.multi": [num(1), num(2), num(3)] });
    expect(txIntegrityError(StoreState.of([MULTI]), { upserts: [n], deletes: [] })).toBeNull();
  });

  test("a legacy second value is not rechecked until the field is written", () => {
    // Stored before the field declared itself single — like a graph's
    // link-distance [95, 96] — so an unrelated edit still saves.
    const legacy = node("n", { "f.single": [num(95), num(96)] });
    const renamed = { ...legacy, text: "renamed" };
    expect(
      txIntegrityError(StoreState.of([SINGLE, legacy]), { upserts: [renamed], deletes: [] }),
    ).toBeNull();
  });

  test("the seed passes its own check, and declares its settings single", () => {
    const seed = bundledSeed(AT);
    expect(txIntegrityError(StoreState.of([]), { upserts: seed, deletes: [] })).toBeNull();
    const byId = new Map(seed.map((n) => [n.id, n]));
    for (const id of [
      SYSTEM_IDS.fieldTypeField,
      SYSTEM_IDS.cardinalityField,
      SYSTEM_IDS.lensFocusField,
      SYSTEM_IDS.viewPagesizeField,
      SYSTEM_IDS.viewField,
      SYSTEM_IDS.showField,
      SYSTEM_IDS.pinnedField,
      SYSTEM_IDS.refTargetField,
    ]) {
      expect(cardinalityOf(byId.get(id)?.props, () => undefined)).toBe("one");
    }
    for (const id of [
      SYSTEM_IDS.typeField,
      SYSTEM_IDS.fieldsField,
      SYSTEM_IDS.viewDisplayField,
      SYSTEM_IDS.viewSortField,
    ]) {
      expect(cardinalityOf(byId.get(id)?.props, () => undefined)).toBe("many");
    }
  });
});

const ref = (v: string) => ({ t: "ref" as const, v });

describe("a field holds a reference once", () => {
  const LINKS = node("f.links", {
    [SYSTEM_IDS.fieldTypeField]: [{ t: "ref", v: SYSTEM_IDS.ftRef }],
  });
  const graph = () =>
    IndexedNodes.of([
      MULTI,
      LINKS,
      ...["a", "b", "c"].map((id) => node(id)),
      node("t.job", { [SYSTEM_IDS.typeField]: [ref(SYSTEM_IDS.tag)] }),
    ]);
  const refArb = fc.constantFrom("a", "b", "c").map(ref);
  const entryArb: fc.Arbitrary<PropEntry> = fc.oneof(
    refArb.map((value) => ({ field: "f.links", value })),
    fc.constantFrom(1, 2).map((v) => ({ field: "f.multi", value: num(v) })),
  );

  test("however a write says it, and a literal as many times as it is set", () => {
    fc.assert(
      fc.property(fc.array(fc.array(entryArb, { maxLength: 4 }), { maxLength: 6 }), (writes) => {
        const g = graph();
        const { node: made } = planNodeAdd(g, { text: "n", props: writes[0] ?? [] }, "n", AT, {
          ownFields: [],
          onTagged: [],
        });
        let props = made.props;
        for (const setProps of writes.slice(1))
          props = editedProps(g, { id: "n", props }, { setProps });
        const said = writes.flat();
        const of = (field: string) => said.flatMap((e) => (e.field === field ? [e.value.v] : []));
        // In the order each was first said.
        expect((props["f.links"] ?? []).map((v) => v.v)).toEqual([...new Set(of("f.links"))]);
        expect((props["f.multi"] ?? []).map((v) => v.v)).toEqual(of("f.multi"));
      }),
    );
  });

  test("a tag named twice, as a tag and as a value, is on the node once", () => {
    const { node: made } = planNodeAdd(
      graph(),
      {
        text: "n",
        props: [{ field: SYSTEM_IDS.typeField, value: ref("t.job") }],
        tags: ["t.job", "t.job"],
      },
      "n",
      AT,
      { ownFields: [], onTagged: [] },
    );
    expect(made.props[SYSTEM_IDS.typeField]).toEqual([ref("t.job")]);
  });

  test("a pair a store holds already stays until the value is taken out, which takes both", () => {
    const held = { id: "n", props: { "f.links": [ref("a"), ref("a")] } };
    const g = graph();
    const added = editedProps(g, held, { setProps: [{ field: "f.links", value: ref("b") }] });
    expect(added["f.links"]).toEqual([ref("a"), ref("a"), ref("b")]);
    const out = editedProps(g, held, { unsetProps: [{ field: "f.links", value: ref("a") }] });
    expect(out["f.links"]).toBeUndefined();
  });
});
