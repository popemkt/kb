/**
 * The three ways a field drawn as a row may be drawn (DESIGN.md → Data
 * model → field display), and the option node of `sys.f.form` that names
 * each: the one vocabulary the seed writes (`seededField`'s `form`) and
 * the form reader (`field-display.ts`) reads.
 */
import { SYSTEM_IDS, type NodeId } from "./model.ts";

/**
 * How a field's row is drawn: the label beside its values, the values
 * alone, or the values on the node's own line (after its text and before
 * its tag chips), read-only at rest.
 */
export const FIELD_FORMS = ["row", "value", "inline"] as const;
export type FieldForm = (typeof FIELD_FORMS)[number];

/** Each form's option node: a child of `sys.f.form`. */
export const FIELD_FORM_OPTION_IDS: Readonly<Record<FieldForm, NodeId>> = {
  row: SYSTEM_IDS.formRow,
  value: SYSTEM_IDS.formValue,
  inline: SYSTEM_IDS.formInline,
};
