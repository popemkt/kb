/**
 * Whether, where and how a field is drawn, as its field node says
 * (DESIGN.md → Data model → field display): its show option, its form, and
 * whether it is pinned. This module is the one reader of the three, and of
 * the order they give a list of fields; every surface that draws or lists
 * fields asks it.
 */
import { SYSTEM_IDS, type KbNode, type NodeId, type PropValue } from "./model.ts";
import { FIELD_SHOWS, FIELD_SHOW_OPTION_IDS, type FieldShow } from "./field-show.ts";
import { FIELD_FORMS, FIELD_FORM_OPTION_IDS, type FieldForm } from "./field-form.ts";
import { seededField } from "./seed-builders.ts";

/** What this module reads of a field node: its props. */
type FieldProps = Readonly<Record<string, readonly PropValue[]>> | undefined;

/** Each show's label, as the seed writes its option. */
const FIELD_SHOW_LABELS: Readonly<Record<FieldShow, string>> = {
  always: "always",
  filled: "when filled",
  hidden: "hidden",
  tucked: "tucked",
  never: "never",
};

/** Each form's label, as the seed writes its option. */
const FIELD_FORM_LABELS: Readonly<Record<FieldForm, string>> = {
  row: "label and value",
  value: "value only",
  inline: "on the line",
};

/**
 * The show field as core's seed declares it, stamped `at`: one value, a ref
 * to one of its own children, which are its options (the option-set shape),
 * followed by those options. `props` adds to the field's own. Then the
 * checkbox show took over from, `sys.f.hidden`: shown never and on no
 * template, so a store seeded before show stops drawing its row, while the
 * values it holds still count (`fieldShowOf`).
 */
export function seededShowField(at: string, props: KbNode["props"] = {}): KbNode[] {
  const options = FIELD_SHOWS.map(
    (show): KbNode => ({
      id: FIELD_SHOW_OPTION_IDS[show],
      text: FIELD_SHOW_LABELS[show],
      props: {},
      children: [],
      createdAt: at,
      updatedAt: at,
    }),
  );
  const field = seededField(SYSTEM_IDS.showField, "show", "ref", at, { one: true, props });
  const retired = seededField(SYSTEM_IDS.hiddenField, "hidden", "checkbox", at, {
    one: true,
    show: "never",
  });
  return [{ ...field, children: options.map((option) => option.id) }, ...options, retired];
}

/**
 * The form field as core's seed declares it, stamped `at`: one value, a ref
 * to one of its own children, which are its options (the option-set shape,
 * like `sys.f.show`'s), followed by those options. `props` adds to the
 * field's own. Absent reads row, which is what every field drew before
 * form: a store seeded before it reads as it is, with nothing to migrate.
 */
export function seededFormField(at: string, props: KbNode["props"] = {}): KbNode[] {
  const options = FIELD_FORMS.map(
    (form): KbNode => ({
      id: FIELD_FORM_OPTION_IDS[form],
      text: FIELD_FORM_LABELS[form],
      props: {},
      children: [],
      createdAt: at,
      updatedAt: at,
    }),
  );
  const field = seededField(SYSTEM_IDS.formField, "form", "ref", at, { one: true, props });
  return [{ ...field, children: options.map((option) => option.id) }, ...options];
}

/**
 * A field node's show: the option its `sys.f.show` names; else hidden where
 * the checkbox show took over from (`sys.f.hidden`) holds `true`, so a store
 * written before show reads as it is, with nothing to migrate; else always.
 */
export function fieldShowOf(props: FieldProps): FieldShow {
  const raw = props?.[SYSTEM_IDS.showField]?.[0];
  const named = FIELD_SHOWS.find(
    (show) => raw?.t === "ref" && FIELD_SHOW_OPTION_IDS[show] === raw.v,
  );
  if (named !== undefined) return named;
  const hid = props?.[SYSTEM_IDS.hiddenField]?.some((value) => value.t === "bool" && value.v);
  return hid === true ? "hidden" : "always";
}

/**
 * A field node's form: the option its `sys.f.form` names; else row, which
 * is how every field drew before form existed, so a store seeded before it
 * reads as it is, with nothing to migrate.
 */
export function fieldFormOf(props: FieldProps): FieldForm {
  const raw = props?.[SYSTEM_IDS.formField]?.[0];
  const named = FIELD_FORMS.find(
    (form) => raw?.t === "ref" && FIELD_FORM_OPTION_IDS[form] === raw.v,
  );
  return named ?? "row";
}

/** Whether a field node says it is pinned. */
function isFieldPinned(props: FieldProps): boolean {
  const raw = props?.[SYSTEM_IDS.pinnedField]?.[0];
  return raw?.t === "bool" && raw.v;
}

/**
 * `items` with the pinned fields first, each part in the order it had: the
 * one order every list of fields takes (a node's rows, the query builder's
 * subjects, the view settings' fields). `fieldOf` names an item's field id.
 */
export function pinnedFirst<T>(
  items: readonly T[],
  fieldOf: (item: T) => NodeId,
  nodeOf: (id: NodeId) => { readonly props: FieldProps } | undefined,
): T[] {
  const pinned = (item: T) => isFieldPinned(nodeOf(fieldOf(item))?.props);
  return [...items.filter(pinned), ...items.filter((item) => !pinned(item))];
}
