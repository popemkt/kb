/**
 * The outline family's settings, read off its extension node
 * (`sys.extension.outline`), where they are written like any field.
 */
import {
  declaredChoice,
  declaredOptionId,
  firstBool,
  refValuesOf,
  type NodeLike,
  type PropValue,
  type RefForm,
} from "@kb/model";
import type { TextFormats, ExportOptions } from "@kb/outline-paste";
import { COPY_FORMAT_OPTIONS, copyIndentOption, copyRefsOption, OUTLINE_IDS } from "./ids.ts";

/**
 * Whether a collapsed parent's bullet shows how many children it has
 * (DESIGN-UI.md → "A collapsed parent's halo says it is closed; its count
 * is a setting"); off when the node says nothing.
 */
export function showsChildCounts(family: Pick<NodeLike, "props"> | undefined): boolean {
  return family !== undefined && firstBool(OUTLINE_IDS.childCountsField)(family.props) === true;
}

const REF_FORMS: readonly RefForm[] = ["label", "link", "id"];
const INDENTS: readonly ExportOptions["indent"][] = ["spaces", "tabs"];

/** The value among `values` whose option the family's `field` names, else `fallback`. */
function chosen<T>(
  family: Pick<NodeLike, "props"> | undefined,
  field: string,
  values: readonly T[],
  optionOf: (value: T) => string,
  fallback: T,
): T {
  const [option] = refValuesOf(family, field);
  return values.find((value) => optionOf(value) === option) ?? fallback;
}

/**
 * What Copy as… opens on (DESIGN-UI.md → Outline editor, "Copy, cut and
 * Copy as…"): the choice the family's node holds, each setting it leaves
 * unset, or sets to an option it does not know, read as the build's defaults.
 */
export function copyChoiceOf(
  formats: TextFormats,
  family: Pick<NodeLike, "props"> | undefined,
): ExportOptions {
  const { copy } = OUTLINE_IDS;
  const defaults = formats.defaults;
  const checked = (field: string, fallback: boolean) =>
    (family === undefined ? undefined : firstBool(field)(family.props)) ?? fallback;
  return {
    format: declaredChoice(COPY_FORMAT_OPTIONS, [family?.props], formats.ids) ?? defaults.format,
    refs: chosen(family, copy.refsField, REF_FORMS, copyRefsOption, defaults.refs),
    indent: chosen(family, copy.indentField, INDENTS, copyIndentOption, defaults.indent),
    children: checked(copy.childrenField, defaults.children),
    fieldsAndTags: checked(copy.fieldsAndTagsField, defaults.fieldsAndTags),
  };
}

/** Each copy setting's value as `choice` writes it, by field. */
export function copyChoiceValues(choice: ExportOptions): Readonly<Record<string, PropValue>> {
  const { copy } = OUTLINE_IDS;
  return {
    [copy.formatField]: { t: "ref", v: declaredOptionId(COPY_FORMAT_OPTIONS, choice.format) },
    [copy.refsField]: { t: "ref", v: copyRefsOption(choice.refs) },
    [copy.indentField]: { t: "ref", v: copyIndentOption(choice.indent) },
    [copy.childrenField]: { t: "bool", v: choice.children },
    [copy.fieldsAndTagsField]: { t: "bool", v: choice.fieldsAndTags },
  };
}
