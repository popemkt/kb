/**
 * A field's values drawn on the node's own line (DESIGN-UI.md → Field
 * values → inline fields): each value read-only at rest, after the node's
 * text and before its tag chips, reading as its type reads at rest. A
 * press opens the field as a row among the rows, the way a hidden field's
 * chip does, with the keyboard on the value. The line owns no editor —
 * there is nothing to edit here — and the row's text keys do not change.
 */
import { Fragment, type ReactNode } from "react";
import {
  cn,
  formatPropValue,
  resolveFieldTypeById,
  type PropValue,
  type SchemaIndex,
} from "@kb/ui-sdk";
import { parseDay, type FieldType } from "@kb/model";
import { CheckMark } from "./check-mark";
import { relativeDateLabel } from "./date-display";
import { formatNumber } from "./number-format";
import { urlLabel } from "./url-label";

/** One field drawn on the line: its values, as the row resolved them. */
export interface InlineField {
  readonly fieldId: string;
  readonly fieldName: string;
  readonly values: readonly PropValue[];
}

/**
 * How a value reads on the line, as its type reads at rest: a number
 * grouped in the locale, a date labelled near today, a url short, a
 * checkbox its box; anything else, its words (`formatPropValue`).
 */
function valueReading(value: PropValue, fieldType: FieldType, schema: SchemaIndex): ReactNode {
  switch (fieldType) {
    case "number":
      return value.t === "num" ? formatNumber(value.v) : formatPropValue(value, schema);
    case "date": {
      const day = value.t === "str" ? parseDay(value.v) : null;
      return day === null ? formatPropValue(value, schema) : relativeDateLabel(day);
    }
    case "url":
      return value.t === "str" ? urlLabel(value.v) : formatPropValue(value, schema);
    case "checkbox":
      return value.t === "bool" ? (
        <span className="inline-flex -translate-y-px items-center">
          <CheckMark checked={value.v} />
        </span>
      ) : (
        formatPropValue(value, schema)
      );
    case "text":
    case "time":
    case "ref":
    case "secret":
      return formatPropValue(value, schema);
    default:
      return formatPropValue(value, schema);
  }
}

/** What a value's button says: whose field it is, and what it holds. */
function valueName(fieldName: string, reading: ReactNode, value: PropValue): string {
  if (value.t === "bool") return `${fieldName}: ${value.v ? "checked" : "unchecked"}`;
  return `${fieldName}: ${typeof reading === "string" ? reading : ""}`;
}

/** A key per value that survives the others changing (a field may hold one value twice). */
function inlineValueKeys(values: readonly PropValue[]): Array<{ key: string; value: PropValue }> {
  const seen = new Map<string, number>();
  return values.map((value) => {
    const content = JSON.stringify(value);
    const n = seen.get(content) ?? 0;
    seen.set(content, n + 1);
    return { key: `${content}#${n}`, value };
  });
}

export function InlineFieldValues({
  fields,
  schema,
  onOpen,
}: {
  /** The fields drawn on the line, in the node's order, each holding a value. */
  fields: readonly InlineField[];
  schema: SchemaIndex;
  /** Open a value's field as a row among the rows, as a chip's press does. */
  onOpen: (fieldId: string) => void;
}) {
  if (fields.length === 0) return null;
  return (
    <span
      data-inline-fields="true"
      className="kb-inline-fields ml-2 inline-flex min-w-0 flex-wrap items-baseline gap-x-1 select-none"
      // The line is not the text: a press on any part of it that is not a
      // value (a separator, the gaps) opens nothing, and the row's text keys
      // and its editor stay out of it (DESIGN-UI.md → Field values → a
      // field's form). A value's own press stops propagation first, so this
      // only ever sees presses beside the values.
      onClick={(e) => e.stopPropagation()}
    >
      {fields.flatMap((field, fi) =>
        inlineValueKeys(field.values).map(({ key, value }, vi) => {
          const reading = valueReading(value, resolveFieldTypeById(field.fieldId, schema), schema);
          return (
            <Fragment key={`${field.fieldId}#${key}`}>
              {(fi > 0 || vi > 0) && (
                <span aria-hidden className="shrink-0 text-foreground/25">
                  ·
                </span>
              )}
              <button
                type="button"
                // One line, cut short rather than widening the row; the rest
                // of the values wrap onto their own lines (DESIGN-UI.md →
                // inline fields → a narrow pane).
                className={cn(
                  "inline-flex min-w-0 max-w-40 items-center overflow-hidden text-ellipsis whitespace-nowrap rounded-sm px-0.5",
                  "text-muted-foreground hover:bg-foreground/10 hover:text-foreground",
                  "transition-colors duration-100 motion-reduce:transition-none",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60",
                )}
                data-inline-value={field.fieldId}
                title={valueName(field.fieldName, reading, value)}
                aria-label={valueName(field.fieldName, reading, value)}
                onClick={(e) => {
                  e.stopPropagation();
                  onOpen(field.fieldId);
                }}
              >
                {/* An inner span so the ellipsis can render: text-overflow
                    needs a block-level text carrier, and the button itself is
                    a flex container (`tag-chip.tsx`'s pattern). */}
                <span className="min-w-0 truncate">{reading}</span>
              </button>
            </Fragment>
          );
        }),
      )}
    </span>
  );
}
