/**
 * The field display axis form (DESIGN.md → Data model → field display):
 * core seeds `sys.f.form` as an option set of its own children, next to
 * `sys.f.show` on every field's template, so a person picks how a field's
 * row is drawn where show places one; and the seed's fill-absent pass
 * carries a form a family's field declares to a store seeded before it,
 * while a form a person chose is theirs and is never rewritten.
 */
import { describe, expect, test } from "bun:test";
import {
  FIELD_FORM_OPTION_IDS,
  FIELD_TYPE_OPTION_IDS,
  SYSTEM_IDS,
  seededField,
  type KbNode,
} from "@kb/model";
import { BUNDLED_DECLARATIONS, bundledFold } from "@kb/bundled";
import { ensureSystemSeed, systemSeedNodes } from "@kb/seed";
import { foldSeed, type SeedSource } from "../src/seed-fold.ts";

const AT = "2026-11-24T00:00:00.000Z";

/** The probe family: one field whose seed declares form inline. */
const PROBE_FIELD = "probe.f.payer";
const PROBE: SeedSource = {
  name: "probe",
  label: "Probe",
  seed: (at) => [seededField(PROBE_FIELD, "payer", "text", at, { form: "inline" })],
};

describe("core's seed declares form", () => {
  test("sys.f.form is an option set of its own children, on sys.field's template after show", () => {
    const byId = new Map(systemSeedNodes(AT).map((n) => [n.id, n]));
    const form = byId.get(SYSTEM_IDS.formField);
    expect(form?.props[SYSTEM_IDS.fieldTypeField]).toEqual([
      { t: "ref", v: FIELD_TYPE_OPTION_IDS.ref },
    ]);
    expect(form?.children).toEqual([
      FIELD_FORM_OPTION_IDS.row,
      FIELD_FORM_OPTION_IDS.value,
      FIELD_FORM_OPTION_IDS.inline,
    ]);
    expect(form?.children.map((id) => byId.get(id)?.text)).toEqual([
      "label and value",
      "value only",
      "on the line",
    ]);
    // Next to show, on the template every field page draws.
    const fields = byId
      .get(SYSTEM_IDS.field)
      ?.props[SYSTEM_IDS.fieldsField]?.map((v) => (v.t === "ref" ? v.v : null));
    const show = fields?.indexOf(SYSTEM_IDS.showField) ?? -1;
    expect(fields?.[show + 1]).toBe(SYSTEM_IDS.formField);
  });

  test("the form field configures every field, and reads one value", () => {
    const byId = new Map(systemSeedNodes(AT).map((n) => [n.id, n]));
    const form = byId.get(SYSTEM_IDS.formField);
    expect(form?.props[SYSTEM_IDS.configuresField]).toEqual([{ t: "ref", v: SYSTEM_IDS.field }]);
    expect(form?.props[SYSTEM_IDS.cardinalityField]).toEqual([
      { t: "ref", v: SYSTEM_IDS.cardinalityOne },
    ]);
  });
});

describe("a form the seed declares reaches older stores through the fill-absent pass", () => {
  const folded = foldSeed([...BUNDLED_DECLARATIONS, PROBE], AT);

  const withoutForm = (): KbNode[] => {
    const nodes = folded.nodes.map((n) => {
      if (n.id !== PROBE_FIELD) return n;
      const { [SYSTEM_IDS.formField]: _form, ...props } = n.props;
      return { ...n, props };
    });
    return nodes;
  };

  test("a store seeded before the family declared it gains the form, once, and keeps it", () => {
    const result = ensureSystemSeed(withoutForm(), folded);
    expect(result.nodes.find((n) => n.id === PROBE_FIELD)?.props[SYSTEM_IDS.formField]).toEqual([
      { t: "ref", v: FIELD_FORM_OPTION_IDS.inline },
    ]);
    // Idempotent: the filled store opens again with nothing to write.
    expect(ensureSystemSeed(result.nodes, folded).seeded).toBe(false);
  });

  test("a form a person chose is theirs; the seed never rewrites it", () => {
    const personPicked = withoutForm().map((n) =>
      n.id === PROBE_FIELD
        ? {
            ...n,
            props: {
              ...n.props,
              [SYSTEM_IDS.formField]: [{ t: "ref" as const, v: FIELD_FORM_OPTION_IDS.value }],
            },
          }
        : n,
    );
    const result = ensureSystemSeed(personPicked, folded);
    expect(result.nodes.find((n) => n.id === PROBE_FIELD)?.props[SYSTEM_IDS.formField]).toEqual([
      { t: "ref", v: FIELD_FORM_OPTION_IDS.value },
    ]);
    expect(ensureSystemSeed(result.nodes, folded).seeded).toBe(false);
  });

  test("a store seeded before form gains the field, its options and its place on sys.field's template", () => {
    // The shape a store seeded before form holds: no form field, no options,
    // and sys.field's template listing show and pinned with no form between
    // them. The additive union appends the new entry after everything the
    // store had — the order kb's own store now holds, since it was seeded
    // before form too.
    const before = systemSeedNodes(AT)
      .filter((n) => n.id !== SYSTEM_IDS.formField && !n.id.startsWith("sys.form."))
      .map((n) => {
        if (n.id !== SYSTEM_IDS.field) return n;
        const template = (n.props[SYSTEM_IDS.fieldsField] ?? []).filter(
          (v) => !(v.t === "ref" && v.v === SYSTEM_IDS.formField),
        );
        return { ...n, props: { ...n.props, [SYSTEM_IDS.fieldsField]: template } };
      });
    const result = ensureSystemSeed(before, bundledFold());
    const byId = new Map(result.nodes.map((n) => [n.id, n]));
    const fields = byId
      .get(SYSTEM_IDS.field)
      ?.props[SYSTEM_IDS.fieldsField]?.map((v) => (v.t === "ref" ? v.v : null));
    expect(fields).toContain(SYSTEM_IDS.formField);
    expect(fields?.at(-1)).toBe(SYSTEM_IDS.formField);
    expect(byId.get(SYSTEM_IDS.formField)?.children).toEqual([
      FIELD_FORM_OPTION_IDS.row,
      FIELD_FORM_OPTION_IDS.value,
      FIELD_FORM_OPTION_IDS.inline,
    ]);
    expect(ensureSystemSeed(result.nodes, bundledFold()).seeded).toBe(false);
  });
});
