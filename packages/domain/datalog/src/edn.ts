/**
 * The EDN reader and writer the query IR is read and printed through: the
 * values a stored query is made of, and the lexical forms they are read from.
 * One home for the grammar, so the parser (EDN → IR), the printer
 * (IR → EDN) and the canonical domain (`isCanonicalIr`) agree on what reads
 * as what.
 */
import { own } from "./own.ts";

export type Edn =
  | { k: "kw"; v: string }
  | { k: "sym"; v: string }
  | { k: "str"; v: string }
  | { k: "num"; v: number }
  | { k: "bool"; v: boolean }
  | { k: "vec"; v: Edn[] }
  | { k: "list"; v: Edn[] }
  | { k: "map"; v: [Edn, Edn][] }
  | { k: "set"; v: Edn[] };

/** The escapes an EDN string may hold besides `\uXXXX`, and what each stands for. */
const STRING_ESCAPES: Readonly<Record<string, string>> = {
  '"': '"',
  "\\": "\\",
  n: "\n",
  t: "\t",
  r: "\r",
  b: "\b",
  f: "\f",
};

/** Where the reader is in a text, and how many values it is inside of there. */
type Src = { readonly s: string; i: number; depth: number };

/** What keeps a text from being one EDN value, and where in it. */
class EdnFault extends Error {
  constructor({ s }: Src, at: number, what: string) {
    super(`${placeIn(s, at)}: ${what}`);
  }
}

function placeIn(s: string, at: number): string {
  const lines = s.slice(0, at).split("\n");
  return `line ${lines.length}, column ${(lines.at(-1)?.length ?? 0) + 1}`;
}

/** `text` as one EDN value, or null when it is not exactly one value the reader reads. */
export function readEdn(text: string): Edn | null {
  const read = reading(text);
  return read instanceof EdnFault ? null : read;
}

/**
 * What keeps `text` from being one EDN value, and where: `line 1, column 8:
 * this '[' is never closed`. Null when it is one, whatever it says.
 */
export function ednFault(text: string): string | null {
  const read = reading(text);
  return read instanceof EdnFault ? read.message : null;
}

function reading(text: string): Edn | EdnFault {
  const src: Src = { s: text, i: 0, depth: 0 };
  try {
    const value = readValue(src);
    skip(src);
    const c = text[src.i];
    if (c === undefined) return value;
    const what = CLOSERS.has(c) ? `this '${c}' closes nothing` : "more follows the one value read";
    return new EdnFault(src, src.i, what);
  } catch (err) {
    if (err instanceof EdnFault) return err;
    throw err;
  }
}

/** Whether `name` is a keyword's text the reader reads back as that keyword (`:node/id`). */
export function isKeywordText(name: string): boolean {
  return readsAs(name, "kw");
}

/** Whether `name` is a symbol's text the reader reads back as that symbol (`?n`, `clojure.string/includes?`). */
export function isSymbolText(name: string): boolean {
  return readsAs(name, "sym");
}

/** Whether `n` is a number the reader reads back exactly from `String(n)`. */
export function isReadableNumber(n: number): boolean {
  if (!Number.isFinite(n) || Object.is(n, -0)) return false;
  const read = readEdn(String(n));
  return read?.k === "num" && read.v === n;
}

/**
 * `value` as EDN text the reader reads back as `value`: one space between
 * forms, a string escaped as EDN escapes it, a number as `String(n)` prints
 * it (so only a number {@link isReadableNumber} accepts round-trips).
 */
export function writeEdn(value: Edn): string {
  switch (value.k) {
    case "str":
      return writeString(value.v);
    case "num":
      return String(value.v);
    case "bool":
      return value.v ? "true" : "false";
    case "kw":
    case "sym":
      return value.v;
    case "vec":
      return `[${value.v.map(writeEdn).join(" ")}]`;
    case "list":
      return `(${value.v.map(writeEdn).join(" ")})`;
    case "set":
      return `#{${value.v.map(writeEdn).join(" ")}}`;
    case "map":
      return `{${value.v.map(([k, v]) => `${writeEdn(k)} ${writeEdn(v)}`).join(" ")}}`;
    default: {
      const _exhaustive: never = value;
      return _exhaustive;
    }
  }
}

/** What each character that cannot stand for itself in a string is written as. */
const ESCAPED: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(STRING_ESCAPES).map(([escape, char]) => [char, `\\${escape}`]),
);

function writeString(s: string): string {
  let out = '"';
  for (const c of s) {
    const unit = c.charCodeAt(0);
    const escaped = ESCAPED[c];
    if (escaped !== undefined) out += escaped;
    else if (unit < 0x20 || unit === 0x7f) out += `\\u${unit.toString(16).padStart(4, "0")}`;
    else out += c;
  }
  return `${out}"`;
}

function readsAs(text: string, kind: "kw" | "sym"): boolean {
  const read = readEdn(text);
  return read?.k === kind && read.v === text;
}

/** White space (any there is, a no-break space included), commas and comments. */
const SPACE = /(?:[\s,]+|;[^\n]*)+/y;
/** A name or a number: all there is up to white space, a bracket, a text or a character. */
const TOKEN = /[^\s,;"()[\]{}\\]+/y;

/** What `pattern`, a sticky one, matches where the reader is, which it then goes past; "" when it does not. */
function take(src: Src, pattern: RegExp): string {
  const at = src.i;
  pattern.lastIndex = at;
  if (!pattern.test(src.s)) return "";
  src.i = pattern.lastIndex;
  return src.s.slice(at, src.i);
}

/**
 * How many values may stand inside one another: many times what a query
 * nests, and few enough that what goes through one, the reader first, has the
 * stack for it. Any text a store holds may be read, so the reader says it.
 */
const DEEPEST = 256;

/** Goes into the value that opens at `at`; its reader comes out of it with {@link comeOut}. */
function goInto(src: Src, at: number): void {
  src.depth += 1;
  if (src.depth > DEEPEST)
    throw new EdnFault(src, at, `more than ${DEEPEST} values stand inside one another here`);
}

function comeOut(src: Src): void {
  src.depth -= 1;
}

/** Goes past what says nothing: white space, and each value a `#_` drops. */
function skip(src: Src): void {
  take(src, SPACE);
  while (src.s.startsWith("#_", src.i)) {
    goInto(src, src.i);
    src.i += 2;
    readValue(src);
    comeOut(src);
    take(src, SPACE);
  }
}

function readValue(src: Src): Edn {
  skip(src);
  return readForm(src);
}

/** The value that starts where the reader is. */
function readForm(src: Src): Edn {
  switch (src.s[src.i]) {
    case undefined:
      throw new EdnFault(src, src.i, "the text ends where a value is wanted");
    case '"':
      return { k: "str", v: readString(src) };
    case "\\":
      return { k: "str", v: readCharacter(src) };
    case "[":
      return { k: "vec", v: readItems(src, "[", "]") };
    case "(":
      return { k: "list", v: readItems(src, "(", ")") };
    case "{":
      return { k: "map", v: readPairs(src) };
    default:
      if (src.s.startsWith("#{", src.i)) return { k: "set", v: readItems(src, "#{", "}") };
      return readToken(src);
  }
}

function readItems(src: Src, open: string, close: string): Edn[] {
  const at = src.i;
  goInto(src, at);
  src.i += open.length;
  const items: Edn[] = [];
  for (;;) {
    skip(src);
    const c = src.s[src.i];
    if (c === undefined) throw new EdnFault(src, at, `this '${open}' is never closed`);
    if (c === close) {
      src.i += 1;
      comeOut(src);
      return items;
    }
    if (CLOSERS.has(c)) {
      throw new EdnFault(src, src.i, `'${c}' where the '${open}' of ${placeIn(src.s, at)} is open`);
    }
    items.push(readForm(src));
  }
}

const CLOSERS: ReadonlySet<string> = new Set(["]", ")", "}"]);

function readPairs(src: Src): [Edn, Edn][] {
  const at = src.i;
  const items = readItems(src, "{", "}");
  const pairs: [Edn, Edn][] = [];
  for (let i = 0; i < items.length; i += 2) {
    const [key, value] = items.slice(i, i + 2);
    if (key === undefined || value === undefined) {
      throw new EdnFault(src, at, "the last key of this map has no value");
    }
    pairs.push([key, value]);
  }
  return pairs;
}

const PLAIN = /[^"\\]+/y;
const UNICODE = /u[0-9A-Fa-f]{4}/y;

/** The character `written` names by its code, as `u00e9` does. */
const byCode = (written: string): string =>
  String.fromCharCode(Number.parseInt(written.slice(1), 16));

function readString(src: Src): string {
  const at = src.i;
  src.i += 1;
  let out = "";
  for (;;) {
    out += take(src, PLAIN);
    const c = src.s[src.i];
    if (c === undefined) throw new EdnFault(src, at, "this text is never closed");
    src.i += 1;
    if (c === '"') return out;
    out += readEscape(src);
  }
}

/** One escape, the reader past its backslash. */
function readEscape(src: Src): string {
  const unit = take(src, UNICODE);
  if (unit !== "") return byCode(unit);
  const e = src.s[src.i] ?? "";
  const char = own(STRING_ESCAPES, e);
  if (char === undefined) {
    throw new EdnFault(
      src,
      src.i - 1,
      `'\\${e}' is no escape: a backslash in a text is written \\\\`,
    );
  }
  src.i += 1;
  return char;
}

/** The characters EDN names; any other is written as itself, or by its code. */
const NAMED_CHARACTERS: Readonly<Record<string, string>> = {
  newline: "\n",
  space: " ",
  tab: "\t",
  return: "\r",
  backspace: "\b",
  formfeed: "\f",
};

/** `\a`, `\newline`, `\u00e9`: a character is the text of that one character. */
function readCharacter(src: Src): string {
  const at = src.i;
  src.i += 1;
  // A bracket or a quote is no token; white space is no character, and has a name.
  const written = take(src, TOKEN) || take(src, /\S/y);
  const char = /^u[0-9A-Fa-f]{4}$/.test(written)
    ? byCode(written)
    : (own(NAMED_CHARACTERS, written) ?? written);
  if (Array.from(char).length === 1) return char;
  const instead = written === "" ? "a space is \\space" : `write a text, "${written}"`;
  throw new EdnFault(src, at, `'\\${written}' is no character: ${instead}`);
}

function readToken(src: Src): Edn {
  const at = src.i;
  const token = take(src, TOKEN);
  if (token === "") {
    throw new EdnFault(src, at, `a value is wanted before this '${src.s[at]}'`);
  }
  if (token === "true" || token === "false") return { k: "bool", v: token === "true" };
  if (/^[+-]?\.?\d/.test(token)) {
    const v = numberOf(token);
    if (v === undefined) {
      throw new EdnFault(src, at, `'${token}' is no number here: write 12, -1.5, 1e6, 3/2 or 0x1F`);
    }
    return { k: "num", v };
  }
  const wrong = wrongWith(token, src.s[src.i]);
  if (wrong !== undefined) throw new EdnFault(src, at, wrong);
  return { k: token.startsWith(":") ? "kw" : "sym", v: token };
}

/**
 * A whole number or a decimal, signed or not, with an optional exponent: every
 * form `String(n)` prints for a finite number (`-2.5`, `1e-7`, `1e+21`). EDN's
 * `N` and `M` ask for a precision, and a number has one here.
 */
const DECIMAL = /^[+-]?(?:0|[1-9]\d*)(?:N|(?:\.\d*)?(?:[eE][+-]?\d+)?M?)$/;
const HEX = /^[+-]?0[xX][0-9A-Fa-f]+N?$/;
const RATIO = /^([+-]?(?:0|[1-9]\d*))\/([1-9]\d*)$/;

/** The number `token` writes, or undefined when it writes none that is finite. */
function numberOf(token: string): number | undefined {
  const [, over, under] = RATIO.exec(token) ?? [];
  let n = Number.NaN;
  if (over !== undefined) n = Number(over) / Number(under);
  else if (HEX.test(token)) n = Number.parseInt(token, 16);
  else if (DECIMAL.test(token)) n = Number(token.replace(/[NM]$/, ""));
  if (!Number.isFinite(n)) return undefined;
  // `-0` is 0: no value the graph stores tells the two apart.
  return n === 0 ? 0 : n;
}

/** What is no part of a name: EDN's punctuation is, and so is any letter there is. */
const NOT_IN_A_NAME = /[^\w.*+!?$%&=<>/:#'\u0080-\uFFFF-]/;

/** Why `token`, which `next` follows, is neither a keyword nor a symbol, or undefined when it is one. */
function wrongWith(token: string, next: string | undefined): string | undefined {
  const odd = NOT_IN_A_NAME.exec(token);
  if (odd !== null) return `'${odd[0]}' is no part of a name: ${token}`;
  if (/^[^':#]|^:[^:]/.test(token)) return undefined;
  if (token.startsWith("'")) return "a quote is not read here: leave out the '";
  if (token === "#" && next === '"') return 'a pattern is written as a text: (re-pattern "…")';
  if (token === "#") return "a '#' goes before a '{' or a '_' here";
  if (token.startsWith("##")) return `there is no number '${token}' here`;
  if (token.startsWith("#")) return `a tag is not read here: leave out the ${token}`;
  if (token === ":") return "a ':' with no name after it";
  return `'${token}' has no namespace to be in: write ${token.slice(1)}`;
}
