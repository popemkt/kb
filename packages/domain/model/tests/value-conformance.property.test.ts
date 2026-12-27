/**
 * A written value conforms to its field, or the transaction is invalid.
 *
 * `txIntegrityError` is the one check every write passes, so conformance is
 * asserted through it rather than through `valueConformanceError` alone: what
 * matters is which transactions the store refuses. Three properties carry the
 * rule — kind acceptance per declared type, refs naming a stored node, and
 * "written" meaning new relative to the stored node — plus the seed, which
 * every store starts from and which must pass its own check.
 */
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import {
  FIELD_TYPES,
  SYSTEM_IDS,
  acceptsValueKind,
  fieldTypeValue,
  StoreState,
  txIntegrityError,
  type FieldType,
  type KbNode,
  type PropValue,
} from "../src/index.ts";
import { normalizeUrl, valueConformanceError } from "../src/field-value.ts";
import { parseDay } from "../src/local-date.ts";
import { parseSecretRef } from "../src/secret-ref.ts";
import { bundledSeed } from "@kb/bundled";

const AT = "2026-01-01T00:00:00.000Z";

function node(id: string, props: KbNode["props"] = {}): KbNode {
  return { id, text: id, props, children: [], createdAt: AT, updatedAt: AT };
}

function field(id: string, type: FieldType | null): KbNode {
  return node(id, type === null ? {} : { [SYSTEM_IDS.fieldTypeField]: [fieldTypeValue(type)] });
}

const TARGET = "n.target";

const valueArb: fc.Arbitrary<PropValue> = fc.oneof(
  fc.string({ maxLength: 6 }).map((v): PropValue => ({ t: "str", v })),
  fc.integer().map((v): PropValue => ({ t: "num", v })),
  fc.boolean().map((v): PropValue => ({ t: "bool", v })),
  fc.constant<PropValue>({ t: "date", v: "2026-09-24" }),
  fc.constantFrom<PropValue>({ t: "ref", v: TARGET }, { t: "ref", v: "n.missing" }),
);

const typeArb = fc.option(fc.constantFrom(...FIELD_TYPES), { nil: null });

function expectedTime(value: string): boolean {
  const [hour, minute, extra] = value.split(":");
  return (
    extra === undefined &&
    hour?.length === 2 &&
    minute?.length === 2 &&
    /^\d+$/.test(hour) &&
    /^\d+$/.test(minute) &&
    Number(hour) <= 23 &&
    Number(minute) <= 59
  );
}

/** Whether `value` may be held by a field declared `type` (null: undeclared). */
function expectedOk(type: FieldType | null, value: PropValue): boolean {
  if (!acceptsValueKind(type ?? "text", value)) return false;
  // A url is held only as a link in canonical form, a date only as a real
  // local YYYY-MM-DD; each may be unset.
  if (type === "url" && value.t === "str" && normalizeUrl(value.v) !== value.v) return false;
  if (type === "date" && value.t === "str" && value.v !== "" && parseDay(value.v) === null) {
    return false;
  }
  if (type === "time" && value.t === "str" && value.v !== "" && !expectedTime(value.v))
    return false;
  // A secret is held only as a reference to where a key lives.
  if (
    type === "secret" &&
    value.t === "str" &&
    value.v !== "" &&
    parseSecretRef(value.v) === null
  ) {
    return false;
  }
  return value.t !== "ref" || value.v === TARGET;
}

describe("written values conform to their field", () => {
  test("a new value is accepted exactly when its field's type accepts it and a ref names a stored node", () => {
    fc.assert(
      fc.property(typeArb, valueArb, (type, value) => {
        const base = [field("f", type), node(TARGET)];
        const err = txIntegrityError(StoreState.of(base), {
          upserts: [node("n.a", { f: [value] })],
          deletes: [],
        });
        expect(err === null).toBe(expectedOk(type, value));
      }),
    );
  });

  test("a value the stored node already held is carried, not rechecked", () => {
    fc.assert(
      fc.property(typeArb, valueArb, (type, value) => {
        const holder = node("n.a", { f: [value] });
        const base = [field("f", type), node(TARGET), holder];
        const renamed = { ...holder, text: "renamed" };
        expect(
          txIntegrityError(StoreState.of(base), { upserts: [renamed], deletes: [] }),
        ).toBeNull();
      }),
    );
  });

  test("the field and the ref target may arrive in the same transaction", () => {
    const tx = {
      upserts: [field("f", "ref"), node("n.new"), node("n.a", { f: [{ t: "ref", v: "n.new" }] })],
      deletes: [],
    };
    // Over the seed: writing a field node writes its own sys.f.fieldType value.
    expect(txIntegrityError(StoreState.of(bundledSeed(AT)), tx)).toBeNull();
  });

  test("a ref to a node the same transaction deletes is refused", () => {
    const base = [field("f", "ref"), node(TARGET)];
    const err = txIntegrityError(StoreState.of(base), {
      upserts: [node("n.a", { f: [{ t: "ref", v: TARGET }] })],
      deletes: [TARGET],
    });
    expect(err).toContain(`refs missing node ${TARGET}`);
  });

  test("the refusal names the node, the field and its type", () => {
    const base = [field("f.estimate", "number")];
    const err = txIntegrityError(StoreState.of(base), {
      upserts: [node("n.a", { "f.estimate": [{ t: "str", v: "banana" }] })],
      deletes: [],
    });
    expect(err).toBe(
      'node n.a: field f.estimate is number and cannot hold {"t":"str","v":"banana"}',
    );
  });

  test("every value the seed writes conforms to the field it is under", () => {
    const seed = bundledSeed(AT);
    const byId = new Map(seed.map((n) => [n.id, n]));
    const failures = seed.flatMap((n) =>
      Object.entries(n.props).flatMap(([fieldId, values]) =>
        values.flatMap((value) => {
          const err = valueConformanceError(fieldId, value, byId);
          return err === null ? [] : [`${n.id}: ${err}`];
        }),
      ),
    );
    expect(failures).toEqual([]);
    expect(txIntegrityError(StoreState.of([]), { upserts: seed, deletes: [] })).toBeNull();
  });
});
