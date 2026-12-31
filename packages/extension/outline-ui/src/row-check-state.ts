/**
 * A row's box as its tag says (DESIGN-UI.md → A tag's box): read from the
 * field the box is tied to (`checkOf`), so the box holds no state of its
 * own, and the ink the row's text takes once it is checked.
 */
import type { checkRuleOf } from "@kb/model";
import { may, refNameIn, type OutlineNode, type SchemaIndex } from "@kb/ui-sdk";

/** A row's box: whether it is checked, and the name of the field it is tied to. */
export interface RowCheckState {
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly label: string;
}

/**
 * The box of `shown`, the node a row draws, named by its field; null when
 * no tag of it names one.
 */
// GAP [[01M7CZXE92JQP5495R9XJPMM8N]] a checklist row shows no box until a tag ties one to its done field
export function rowCheckOf(
  shown: OutlineNode,
  schema: SchemaIndex,
  rule: ReturnType<typeof checkRuleOf>,
): RowCheckState | null {
  const check = rule?.(shown) ?? null;
  if (check === null) return null;
  return {
    checked: check.checked,
    disabled: may({ kind: "value", id: shown.id, field: check.field }, schema.get) !== true,
    label: refNameIn(schema, check.field),
  };
}

/**
 * The ink of a checked row's text: the muted secondary text, so it reads as
 * done. A colour only, so nothing moves.
 */
export function checkedTextClass(check: RowCheckState | null): string | undefined {
  return check?.checked === true ? "text-muted-foreground" : undefined;
}
