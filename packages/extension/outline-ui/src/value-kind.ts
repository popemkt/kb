/**
 * What one field value *is* to the slot that shows it, as data.
 *
 * Every value of every field sits in one kind of slot (`ValueSlot`), and the
 * slot owns every gesture: focus, click routing, the keys. What a declared
 * type contributes is only the columns of its row here — which editor it
 * uses, how its value reads as text and back — so a new type is a row, and a
 * gesture is written once for all of them.
 *
 * Pure on purpose: no React, no DOM. The components that draw each kind are
 * keyed by the same union in `field-value.tsx`.
 */
import {
  nodeTarget,
  type EditorMode,
  type FollowTarget,
  type PropValue,
  type ValueKindSpec,
} from "@kb/ui-sdk";
import {
  declaresOptionSet,
  normalizeUrl,
  parseTypedValue,
  type NodeLike,
  type ParsedValue,
  SYSTEM_IDS,
  type FieldType,
} from "@kb/model";
import { todayLocal, parseInstantInput } from "./date-display";
import { numberEditText, numberSeparators } from "./number-format";

/**
 * The kinds of value slot. A declared type names one; a field may name its
 * own (`sys.f.color` stores a hex string — text by type — and picks from
 * swatches); and a ref field that declares its values by parenting them holds
 * options (`declaresOptionSet`), which are chosen from a list and drawn as
 * chips.
 */
export type ValueKind = FieldType | "color" | "option";

/** What a slot's own gestures do, per editor mode. */
interface EditorModeSpec {
  /**
   * The slot opens straight into its editor when the gesture that created it
   * asks (`autoOpen`): a new value's slot is where the typing goes.
   */
  readonly autoOpens: boolean;
  /**
   * What Tab stops at: the value's slot, or what the kind draws in it (a box,
   * a row of swatches). Nothing opens because Tab arrived.
   */
  readonly tabStop: "slot" | "editor";
  /**
   * Whose keys these are while the slot edits. `slot`: the slot's keymap
   * (Enter commits, Escape reverts), after any the editor takes for itself
   * (the date editor's arrows). `editor`: the editor's own — a picker moves
   * through its candidates with the same keys.
   */
  readonly keys: "slot" | "editor";
}

export const EDITOR_MODES: Readonly<Record<EditorMode, EditorModeSpec>> = {
  caret: { autoOpens: true, tabStop: "slot", keys: "slot" },
  calendar: { autoOpens: true, tabStop: "slot", keys: "slot" },
  picker: { autoOpens: true, tabStop: "slot", keys: "editor" },
  toggle: { autoOpens: false, tabStop: "editor", keys: "slot" },
  swatch: { autoOpens: false, tabStop: "editor", keys: "editor" },
};

/** A scalar reads as unset when it holds its type's zero. */
function isBlankScalar(value: PropValue): boolean {
  return value.v === "" || value.v === 0 || value.v === false;
}

const asText = (value: PropValue): string => (value.t === "str" ? value.v : String(value.v));
const nowhere = (): FollowTarget | null => null;
const accept = (value: PropValue): ParsedValue => ({ ok: true, value });

/** A ref's row: an option is the same value, laid out as a chip. */
const REF: ValueKindSpec = {
  editor: "picker",
  text: (value) => (value.t === "ref" ? value.v : ""),
  parse: (text) => parseTypedValue(text, "ref"),
  isBlank: (value) => value.t !== "ref" || value.v === "",
  layout: "stack",
  follow: (value) => (value.t === "ref" && value.v !== "" ? nodeTarget(value.v) : null),
};

export const VALUE_KINDS: Readonly<Record<ValueKind, ValueKindSpec>> = {
  text: {
    editor: "caret",
    text: asText,
    parse: (text) => parseTypedValue(text, "text"),
    isBlank: isBlankScalar,
    layout: "stack",
    follow: nowhere,
  },
  url: {
    editor: "caret",
    text: asText,
    parse: (text) => parseTypedValue(text, "url"),
    isBlank: isBlankScalar,
    layout: "stack",
    follow: (value) => {
      const href = value.t === "str" ? normalizeUrl(value.v) : null;
      return href === null || href === "" ? null : { kind: "href", href };
    },
  },
  number: {
    editor: "caret",
    // Edited in the locale's own decimal separator, and read back in it.
    text: (value) => (value.t === "num" ? numberEditText(value.v) : asText(value)),
    parse: (text) => parseTypedValue(text, "number", { numbers: numberSeparators() }),
    isBlank: (value) => value.t !== "num",
    layout: "stack",
    follow: nowhere,
  },
  time: {
    editor: "caret",
    text: asText,
    parse: (text) => parseTypedValue(text, "time"),
    isBlank: isBlankScalar,
    layout: "stack",
    follow: nowhere,
  },
  instant: {
    editor: "calendar",
    text: asText,
    parse: (text) => parseInstantInput(text),
    isBlank: isBlankScalar,
    layout: "stack",
    follow: nowhere,
  },
  date: {
    editor: "calendar",
    text: (value) => (value.t === "str" ? value.v : ""),
    // Phrases (`tomorrow`, `next fri`) read against this browser's today.
    parse: (text) => parseTypedValue(text, "date", { today: todayLocal() }),
    isBlank: (value) => value.t !== "str" || value.v === "",
    layout: "stack",
    // A date leads where the page's date target says: its day, with days on.
    follow: (value) =>
      value.t === "str" && value.v !== "" ? { kind: "date", date: value.v } : null,
  },
  checkbox: {
    editor: "toggle",
    text: (value) => String(value.t === "bool" && value.v),
    parse: (text) => accept({ t: "bool", v: text === "true" }),
    isBlank: (value) => value.t !== "bool" || !value.v,
    layout: "stack",
    follow: nowhere,
  },
  ref: REF,
  option: { ...REF, layout: "inline" },
  // Where a key lives, as plain text: the form check refuses a key itself.
  secret: {
    editor: "caret",
    text: asText,
    parse: (text) => parseTypedValue(text, "secret"),
    isBlank: isBlankScalar,
    layout: "stack",
    follow: nowhere,
  },
  color: {
    editor: "swatch",
    text: asText,
    parse: (text) => accept({ t: "str", v: text }),
    isBlank: isBlankScalar,
    layout: "stack",
    follow: nowhere,
  },
};

/**
 * Fields that name their own kind, whatever type they declare. One row here
 * replaces the three `if (fieldId === SYSTEM_IDS.colorField)` this once was.
 */
const FIELD_ID_KINDS: Readonly<Record<string, ValueKind>> = {
  [SYSTEM_IDS.colorField]: "color",
};

/**
 * The kind of slot a field's values sit in: its own if it names one; an
 * option when it is a ref field whose node declares its values by parenting
 * them; else its type's.
 */
export function valueKindOf(
  fieldType: FieldType,
  fieldId?: string,
  fieldNode?: NodeLike,
): ValueKind {
  const named = fieldId === undefined ? undefined : FIELD_ID_KINDS[fieldId];
  if (named !== undefined) return named;
  return fieldType === "ref" && declaresOptionSet(fieldNode) ? "option" : fieldType;
}

/**
 * The value a toggle slot's activation writes. A checkbox reads as off for
 * anything that is not a true bool, so activating it writes `true`.
 */
export function toggledValue(value: PropValue): PropValue {
  return { t: "bool", v: !(value.t === "bool" && value.v) };
}
