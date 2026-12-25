/**
 * A field declared `cardinality: one` holds at most one value, and the check
 * lives where value conformance does: `txIntegrityError`, the one check every
 * write passes.
 */
import { describe, expect, test } from "bun:test";
import {
  SYSTEM_IDS,
  cardinalityOf,
  StoreState,
  txIntegrityError,
  type KbNode,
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
      SYSTEM_IDS.ontoIncludeField,
    ]) {
      expect(cardinalityOf(byId.get(id)?.props, () => undefined)).toBe("many");
    }
  });
});
