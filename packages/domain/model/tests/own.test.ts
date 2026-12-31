/**
 * A field's id, and a word a person types, is a name from outside the code,
 * so it may be one every object answers to (`constructor`, `toString`).
 * Reading it where nothing holds it is reading nothing (`own.ts`).
 */
import { describe, expect, test } from "bun:test";
import {
  changedFields,
  IndexedNodes,
  own,
  parseDateInput,
  parseTypedValue,
  planNodeAdd,
  editedProps,
  refValuesOf,
  StoreState,
  strValueOf,
  SYSTEM_IDS,
  txIntegrityError,
  writeChange,
  type KbNode,
  type PropValue,
} from "../src/index.ts";

const AT = "2026-12-25T00:00:00.000Z";
const node = (id: string, props: Record<string, PropValue[]> = {}): KbNode => ({
  id,
  text: id,
  props,
  children: [],
  createdAt: AT,
  updatedAt: AT,
});

describe.each(["constructor", "toString", "hasOwnProperty", "__proto__"])("a field %s", (field) => {
  const plain = node("plain");
  // Defined, not assigned: `{}["__proto__"] = …` sets the prototype.
  const holder = node("holder", Object.fromEntries([[field, [{ t: "str", v: "held" }]]]));

  test("is held by the node that holds it, and by no other", () => {
    expect(own(plain.props, field)).toBeUndefined();
    expect(own(undefined, field)).toBeUndefined();
    expect(own(holder.props, field)).toEqual([{ t: "str", v: "held" }]);
    expect([strValueOf(plain, field), strValueOf(holder, field)]).toEqual([null, "held"]);
    expect(refValuesOf(plain, field)).toEqual([]);
    expect([...StoreState.of([plain, holder]).holding(field)]).toEqual([holder]);
  });

  test("is a change from nothing when a node gains it", () => {
    const after = { ...holder, id: plain.id };
    expect(changedFields(plain, after)).toEqual([field]);
    const { parts } = writeChange({ before: plain, after }, () => undefined);
    expect(parts).toContainEqual(
      expect.objectContaining({
        part: field,
        before: [],
        after: [{ value: { t: "str", v: "held" } }],
      }),
    );
  });

  test("takes a value when a node is made and when one is changed, and gives it back", () => {
    const named = node(field, { [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }] });
    const nodes = IndexedNodes.over(StoreState.of([named, plain]));
    const value: PropValue = { t: "str", v: "held" };
    const added = planNodeAdd(nodes, { text: "n", props: [{ field, value }] }, "n", AT, {
      ownFields: [],
      onTagged: [],
    });
    expect(Object.entries(added.node.props)).toEqual([[field, [value]]]);
    const held = editedProps(nodes, plain, { setProps: [{ field, value }] });
    expect(Object.entries(held)).toEqual([[field, [value]]]);
    const tx = { upserts: [{ ...plain, props: held }], deletes: [] };
    expect(txIntegrityError(StoreState.of([named, plain]), tx)).toBeNull();
    const unsetProps = [{ field, value }];
    expect(editedProps(nodes, { ...plain, props: held }, { unsetProps })).toEqual({});
    expect(editedProps(nodes, plain, { unsetProps })).toEqual({});
  });
});

test("a word every object answers to is no day, no unit and no yes or no", () => {
  const today = { year: 2026, month: 12, day: 25 };
  expect(parseDateInput("constructor", today)).toBeNull();
  expect(parseDateInput("in 3 constructor", today)).toBeNull();
  expect(parseTypedValue("constructor", "checkbox").ok).toBe(false);
});
