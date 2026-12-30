/**
 * A field value's form: how raw input becomes a value of a declared type, and
 * which values of the right kind are still not in that type's form.
 *
 * One statement for every surface. The CLI parses `--prop due=…` through
 * {@link parseTypedValue}, the UI's value slots parse what was typed through
 * it, and the write check (`txIntegrityError`) refuses — through
 * {@link valueConformanceError} — a value in no type's form, whoever wrote it
 * (MCP and HTTP hand over `PropValue`s directly). So a url the CLI accepts is
 * the url the UI accepts is the url the store accepts.
 *
 * Pure and isomorphic: no DOM, no `URL` global (the iso preset has no DOM
 * types), no locale lookup — a surface that has a locale passes it in.
 */
import { z } from "zod";
import { acceptsValueKind, fieldTypeOf, shownRefusedValue, type FieldType } from "./field-type.ts";
import type { NodeLike } from "./node-like.ts";
import { sameValue, type NodeId, type PropValue } from "./model.ts";
import { own } from "./own.ts";
import { parseDateInput, parseDay, type LocalDate } from "./local-date.ts";
import { parseSecretRef } from "./secret-ref.ts";
import { addressScheme, isLinkAddress } from "./link-address.ts";

/** Why a secret field refuses what it was handed: it holds where a key is, not a key. */
const NOT_A_SECRET_REF =
  "is not a secret reference (env:NAME, dotenv:/absolute/path#KEY or keychain:service[/account]); a key is never stored";

/** A bare host: labels separated by dots (or `localhost`), then anything. */
const BARE_HOST = /^(localhost|[a-z\d-]+(\.[a-z\d-]+)+)(:\d+)?([/?#]|$)/i;

/**
 * A url value's canonical form, or null when the input is not a link.
 *
 * Trims; keeps an address a link may open (`isLinkAddress`) as written;
 * makes a bare host (`example.com/x`, `localhost:3000`) and a
 * protocol-relative `//host` an `https://` link; and refuses every other
 * scheme and anything with whitespace in it. Empty stays empty: an unset
 * url is not an invalid one. Idempotent: a canonical url normalizes to itself.
 */
export function normalizeUrl(raw: string): string | null {
  const text = raw.trim();
  if (text === "") return "";
  if (/\s/.test(text)) return null;
  if (isLinkAddress(text)) return text;
  if (text.startsWith("//")) return BARE_HOST.test(text.slice(2)) ? `https:${text}` : null;
  if (addressScheme(text) !== null) return null;
  return BARE_HOST.test(text) ? `https://${text}` : null;
}

/** Raw input read as a value, or why it cannot be one. */
export type ParsedValue = { ok: true; value: PropValue } | { ok: false; reason: string };

const INSTANT = /* @__PURE__ */ z.regexes.datetime({ offset: true });
const LOCAL_TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function parseClockTime(raw: string): ParsedValue {
  const time = raw.trim();
  return time === "" || LOCAL_TIME.test(time)
    ? ok({ t: "str", v: time })
    : refuse("expected HH:MM (00:00–23:59)");
}

const CHECKBOX_VALUES: Readonly<Record<string, boolean>> = { true: true, false: false };

const ok = (value: PropValue): ParsedValue => ({ ok: true, value });
const refuse = (reason: string): ParsedValue => ({ ok: false, reason });

/**
 * How a surface writes numbers: its decimal and grouping separators. The UI
 * passes its locale's; the CLI passes none and reads JavaScript's own form.
 */
export interface NumberSeparators {
  readonly decimal: string;
  readonly group: string;
}

const JS_NUMBERS: NumberSeparators = { decimal: ".", group: "" };

/** Spaces a locale may group with (plain, no-break, narrow no-break, thin). */
const NUMBER_SPACES = /[\s\u00a0\u202f\u2009]/g;

/** A number as a surface writes it, in JavaScript's form, or NaN. */
function readNumber(raw: string, { decimal, group }: NumberSeparators): number {
  let text = raw.replace(NUMBER_SPACES, "");
  if (group !== "" && group !== decimal) text = text.replaceAll(group, "");
  if (decimal !== ".") text = text.replaceAll(decimal, ".");
  return text === "" ? Number.NaN : Number(text);
}

/** What a surface knows that raw input may be read against. */
export interface ParseContext {
  /** How the writer writes numbers; JavaScript's own form when absent. */
  readonly numbers?: NumberSeparators;
  /** The writer's today, so relative dates (`tomorrow`, `fri`) read; absolute ones only when absent. */
  readonly today?: LocalDate;
}

/**
 * Raw input read as a value of `type`. The type decides the value kind; the
 * input's shape never does, so `42` for a text field is the string "42".
 * Input the type cannot read is refused, never coerced. A number is read in
 * the writer's own separators, grouping and spaces ignored; a date is any
 * phrase `parseDateInput` reads, stored as its local `YYYY-MM-DD`.
 */
export function parseTypedValue(
  raw: string,
  type: FieldType,
  { numbers = JS_NUMBERS, today }: ParseContext = {},
): ParsedValue {
  switch (type) {
    case "number": {
      const n = readNumber(raw, numbers);
      return Number.isFinite(n) ? ok({ t: "num", v: n }) : refuse(`not a number: ${raw}`);
    }
    case "checkbox": {
      const v = own(CHECKBOX_VALUES, raw);
      return v === undefined ? refuse(`expected true|false: ${raw}`) : ok({ t: "bool", v });
    }
    case "url": {
      const href = normalizeUrl(raw);
      return href === null ? refuse(`not a link: ${raw}`) : ok({ t: "str", v: href });
    }
    case "ref":
      return ok({ t: "ref", v: raw });
    case "date": {
      if (raw.trim() === "") return ok({ t: "str", v: "" });
      const date = parseDateInput(raw, today);
      return date === null ? refuse(`not a date: ${raw}`) : ok({ t: "str", v: date });
    }
    case "instant": {
      const value = { t: "str", v: raw.trim() } as const;
      const error = valueFormError(type, value);
      return error === null ? ok(value) : refuse(error);
    }
    case "time":
      return parseClockTime(raw);
    case "text":
      return ok({ t: "str", v: raw });
    case "secret": {
      const text = raw.trim();
      if (text === "" || parseSecretRef(text) !== null) return ok({ t: "str", v: text });
      return refuse(`input ${NOT_A_SECRET_REF}`);
    }
    default: {
      const unhandled: never = type;
      throw new Error(`unhandled field type: ${String(unhandled)}`);
    }
  }
}

/**
 * A value as the text {@link parseTypedValue} reads back: a string as it is,
 * a number and a checkbox as JavaScript writes them, and a ref as its
 * `[[id]]` token, which every reader of text reads as the same node. So for
 * a value in its type's form, `parseTypedValue(valueSource(v), type)` is `v`
 * (a ref through the token's id). An export writes values with it.
 */
export function valueSource(value: PropValue): string {
  switch (value.t) {
    case "ref":
      return `[[${value.v}]]`;
    case "str":
    case "date":
      return value.v;
    case "num":
    case "bool":
      return String(value.v);
    default: {
      const unhandled: never = value;
      throw new Error(`unhandled value: ${JSON.stringify(unhandled)}`);
    }
  }
}

/**
 * Why a value of an accepted kind is still not in its type's form, or null.
 * A url must be a link in canonical form (`normalizeUrl` of itself), a date a
 * real local `YYYY-MM-DD`, a secret a reference to where a key lives; each
 * may be unset.
 */
function valueFormError(type: FieldType, value: PropValue): string | null {
  if (value.t !== "str" || value.v === "") return null;
  if (type === "instant" && !INSTANT.test(value.v)) {
    return "expected a real date and time with Z or an offset (2027-01-15T15:00:00+07:00)";
  }
  if (type === "time" && !LOCAL_TIME.test(value.v)) {
    return "is not a local time (HH:MM)";
  }
  if (type === "date" && parseDay(value.v) === null) {
    const date = parseDateInput(value.v);
    return date === null ? "is not a date" : `is not in date form (${date})`;
  }
  if (type === "secret" && parseSecretRef(value.v) === null) {
    return NOT_A_SECRET_REF;
  }
  if (type === "url" && normalizeUrl(value.v) !== value.v) {
    const href = normalizeUrl(value.v);
    return href === null ? "is not a link" : `is not in link form (${href})`;
  }
  return null;
}

/** Whether `value` is a value a field of `type` may hold: its kind and its form. */
export function conformsToType(type: FieldType, value: PropValue): boolean {
  return acceptsValueKind(type, value) && valueFormError(type, value) === null;
}

/**
 * Why the field `fieldId` cannot hold `value`, or null when it can.
 *
 * Conformance is three facts about the graph: the value's kind is one the
 * field's declared type accepts, the value is in that type's form, and a ref
 * names a node the graph holds. `nodes` is the graph the value would land in,
 * so the field node and the ref target are both read from it — a field
 * declared, or a target created, in the same transaction counts. A key with
 * no field node behind it declares nothing, which `fieldTypeOf` reads as text
 * like any other undeclared type.
 *
 * GAP [[01M39YM7FQ9S231XW8JBA5MG0E]] — a ref field's target constraint
 * (`allowedRefIdsOf`) is not checked here; only the UI picker applies it.
 */
export function valueConformanceError(
  fieldId: NodeId,
  value: PropValue,
  nodes: Pick<ReadonlyMap<NodeId, Pick<NodeLike, "props">>, "get" | "has">,
): string | null {
  const type = fieldTypeOf(nodes.get(fieldId)?.props, (id) => nodes.get(id));
  if (!acceptsValueKind(type, value)) {
    return `field ${fieldId} is ${type} and cannot hold ${shownRefusedValue(type, value)}`;
  }
  const form = valueFormError(type, value);
  if (form !== null)
    return `field ${fieldId} is ${type}: ${shownRefusedValue(type, value.v)} ${form}`;
  if (value.t === "ref" && !nodes.has(value.v)) {
    return `field ${fieldId} refs missing node ${value.v}`;
  }
  return null;
}

/**
 * `values` with `value` added, as a field that holds many holds it (DESIGN.md
 * → Data model, "A field holds a reference once"): the list as it was when it
 * holds that reference already, since a node is related to another or is
 * not; a literal after the others, even one equal to one of them.
 */
export function withValue(values: readonly PropValue[], value: PropValue): PropValue[] {
  const held = value.t === "ref" && values.some((one) => sameValue(one, value));
  return held ? [...values] : [...values, value];
}

/**
 * Rewrite the legacy date carrier, `{t:"date"}`, to the one date values have:
 * `{t:"str"}`. Run on open beside `migrateFieldTypeValues`, for the same
 * reason — one representation in the store, so a sort, a filter or an
 * editor never has to match two. Idempotent, and a node with no legacy value
 * is returned as it was.
 */
export function migrateDateValues<T extends { props: Record<string, PropValue[]> }>(
  nodes: T[],
): { nodes: T[]; changed: boolean } {
  const out = nodes.map((node) => {
    if (!Object.values(node.props).some((values) => values.some((v) => v.t === "date"))) {
      return node;
    }
    const props = Object.fromEntries(
      Object.entries(node.props).map(([field, values]) => [
        field,
        values.map((v): PropValue => (v.t === "date" ? { t: "str", v: v.v } : v)),
      ]),
    );
    return { ...node, props };
  });
  const changed = out.some((node, i) => node !== nodes[i]);
  return { nodes: changed ? out : nodes, changed };
}
