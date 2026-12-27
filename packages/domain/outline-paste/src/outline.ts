import { mentionSpans } from "@kb/model";

/**
 * Outline paste: the text form of a whole outline, modelled on Tana Paste.
 * This module is its syntax and nothing else — it reads lines into a tree and
 * resolves nothing against a graph. What each part of the tree means (a tag
 * by name, a field's declared type, a `[[ref]]`'s target) is `node.addTree`'s
 * to decide, through the same resolvers `node.add` uses. The format is stated
 * once, in DESIGN.md → Outline paste.
 */

/** The optional first line that marks Tana Paste. */
const OUTLINE_HEADER = "%%tana%%";

/**
 * How strictly a format reads the grammar (DESIGN.md → Outline formats).
 * `bullets` are the marks an item may start with ("" for none: every line
 * is an item); `bareLines` lets a line with no bullet, indented under an
 * item, be one of its property lines or a further line of its text; `marks`
 * says whether `#tag` and `name:: value` mean anything at all.
 */
export interface OutlineDialect {
  readonly bullets: readonly string[];
  readonly bareLines: boolean;
  readonly marks: boolean;
}

/** Tana Paste: `- ` items only, every line one. */
export const STRICT: OutlineDialect = { bullets: ["-"], bareLines: false, marks: true };
/** Markdown and Logseq: `-`, `*` or `+`, and the lines under an item that have none. */
export const LOOSE: OutlineDialect = { bullets: ["-", "*", "+"], bareLines: true, marks: true };
/** Plain text: every line an item, nested by indent, its words only. */
export const PLAIN: OutlineDialect = { bullets: [], bareLines: false, marks: false };

/** One value of a field line: inline after `::`, or one nested `- ` item. */
interface OutlineValue {
  /** 1-based line in the source. */
  line: number;
  /** The value as written, trimmed; read as the field's type later. */
  raw: string;
}

/** A `name:: value` line, with its nested values. */
interface OutlineField {
  line: number;
  name: string;
  values: OutlineValue[];
}

/** A `- ` item that becomes a node. */
export interface OutlineItem {
  line: number;
  /** The item's text with its `#tag`s taken out, trimmed. */
  text: string;
  /** Whether the text is a whole markdown document (`isDocumentOf`); no reader says so of an item. */
  document?: boolean;
  /** Tag names, in order: `#name` and `#[[multi word name]]`. */
  tags: string[];
  fields: OutlineField[];
  children: OutlineItem[];
}

/** A mark as its line reads: a `#tag`, or a `name:: value` line with its values. */
type OutlineMark =
  | { readonly kind: "tag"; readonly line: number; readonly name: string }
  | ({ readonly kind: "field" } & OutlineField);

/**
 * Whether a mark names something where the outline is read. A reader handed
 * one leaves a mark that does not, and a mark its line cannot hold, as the words
 * it is written in; without one every mark is read, and one its line cannot
 * hold is refused.
 */
export type NamesSomething = (mark: OutlineMark) => boolean;

/** A mark left as words: its line, and the words it stayed. */
interface OutlineWords {
  readonly kind: OutlineMark["kind"];
  readonly line: number;
  readonly text: string;
}

export type OutlineParse =
  | {
      ok: true;
      items: OutlineItem[];
      /** The marks left as words, in order: none unless the reader was handed a {@link NamesSomething}. */
      words: readonly OutlineWords[];
    }
  | { ok: false; line: number; reason: string };

/** How marks are read: the dialect, what they may name, and the ones left as words so far. */
interface MarkReading {
  readonly dialect: OutlineDialect;
  readonly names: NamesSomething | undefined;
  readonly words: OutlineWords[];
}

/** A line of an outline and the lines under it, in order, none of its marks read yet. */
interface Line {
  /** 1-based line in the source. */
  readonly line: number;
  /** What it says, its indent and its bullet taken off. */
  readonly content: string;
  /** Whether it has an item mark; one without (the loosened grammar) says more about the line it is under. */
  readonly bulleted: boolean;
  readonly under: Line[];
}

/** A bulleted line more may still go under, and the one indent every bulleted line under it has. */
interface Open {
  readonly indent: string;
  childIndent?: string;
  readonly line: Line;
}

class OutlineSyntaxError extends Error {
  readonly line: number;
  constructor(line: number, reason: string) {
    super(reason);
    this.line = line;
  }
}

const INDENT_RE = /^[ \t]*/;
/** `name::` then whitespace or the end of the line; the name may not hold `::`. */
const FIELD_RE = /^(.+?)::(?:[ \t]+(.*))?$/;
/** Letters, digits, `_` and `-`, with `.` inside a name (`#v1.2`) but never ending it (`#todo.`). */
const TAG_NAME_RE = /^[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)*/u;
const WHITESPACE_RE = /\s/;

function isBlank(ch: string | undefined): boolean {
  return ch !== undefined && WHITESPACE_RE.test(ch);
}

/**
 * Take the `#tag`s out of an item's text. A tag starts at the beginning of the
 * text or after whitespace, so `C#`, `a#b` and a URL's `/#fragment` stay text,
 * and a `#` followed by a space (a markdown heading) is not a tag. A `#`
 * inside a `[[ref]]` is part of that ref. `#[[name]]` names a tag whose name
 * has spaces in it. One that names nothing stays where it is, as `#name`.
 */
function splitTags(content: string, line: number, { names, words }: MarkReading) {
  const spans = mentionSpans(content);
  const tags: string[] = [];
  let out = "";
  let at = 0;
  for (let i = 0; i < content.length; i++) {
    if (content[i] !== "#") continue;
    if (i > 0 && !isBlank(content[i - 1])) continue;
    if (spans.some((span) => span.start <= i && i < span.end)) continue;
    const bracketed = spans.find((span) => span.start === i + 1);
    const bare = TAG_NAME_RE.exec(content.slice(i + 1))?.[0];
    const end = bracketed?.end ?? (bare === undefined ? undefined : i + 1 + bare.length);
    const name = bracketed?.id ?? bare;
    if (end === undefined || name === undefined) continue;
    if (names?.({ kind: "tag", line, name }) ?? true) {
      tags.push(name);
      out += content.slice(at, i > 0 ? i - 1 : i);
    } else {
      const text = `#${bracketed?.label ?? name}`;
      words.push({ kind: "tag", line, text });
      out += content.slice(at, i) + text;
    }
    at = end;
    i = end - 1;
  }
  out += content.slice(at);
  return { text: out.trim(), tags };
}

/** Tana's `[[date:…]]` is a date node, which kb does not have; say so by line. */
function rejectDates(text: string, line: number): void {
  for (const span of mentionSpans(text)) {
    if (span.id.startsWith("date:")) {
      throw new OutlineSyntaxError(
        line,
        `date references are not supported ([[${span.id}]]): write the date as a date field's value`,
      );
    }
  }
}

/** Where a bulleted line of `indent` sits: the open line it nests under, or null for a top-level one. */
function placeLine(stack: Open[], indent: string, rootIndent: string, line: number): Open | null {
  while (stack.length > 0) {
    const top = stack.at(-1);
    if (top !== undefined && indent.length > top.indent.length && indent.startsWith(top.indent)) {
      break;
    }
    stack.pop();
  }
  const parent = stack.at(-1) ?? null;
  const expected = parent === null ? rootIndent : parent.childIndent;
  if (expected === undefined && parent !== null) {
    parent.childIndent = indent;
    return parent;
  }
  if (indent !== expected) {
    const reason =
      parent === null && indent.length < rootIndent.length
        ? "indented less than the first item"
        : "indentation matches no line above it (mixed tabs and spaces, or an indent between two levels)";
    throw new OutlineSyntaxError(line, reason);
  }
  return parent;
}

/** The item mark `body` starts with, among the dialect's, or null when it has none. */
function bulletOf(body: string, dialect: OutlineDialect): string | null {
  return dialect.bullets.find((bullet) => body === bullet || body.startsWith(`${bullet} `)) ?? null;
}

/**
 * The outline's lines, each under the line it nests under. A line without a
 * bullet (the loosened grammar) goes under the nearest open line above it with
 * a shorter indent, and no line goes under it.
 */
function nestLines(source: string, dialect: OutlineDialect): Line[] {
  const top: Line[] = [];
  const stack: Open[] = [];
  let rootIndent: string | undefined;
  let seenContent = false;
  for (const [index, raw] of source.split(/\r?\n/).entries()) {
    const line = index + 1;
    if (raw.trim() === "") continue;
    const header = dialect.marks && raw.trim() === OUTLINE_HEADER;
    if (header && seenContent) {
      throw new OutlineSyntaxError(line, `${OUTLINE_HEADER} may only be the first line`);
    }
    seenContent = true;
    if (header) continue;
    const indent = INDENT_RE.exec(raw)?.[0] ?? "";
    const body = raw.slice(indent.length).trimEnd();
    const bullet = dialect.bullets.length === 0 ? "" : bulletOf(body, dialect);
    if (bullet === null) {
      const owner = dialect.bareLines
        ? stack.findLast(
            (open) => open.indent.length < indent.length && indent.startsWith(open.indent),
          )
        : undefined;
      if (owner === undefined) {
        throw new OutlineSyntaxError(line, 'expected an item starting with "- "');
      }
      owner.line.under.push({ line, content: body, bulleted: false, under: [] });
      continue;
    }
    rootIndent ??= indent;
    const parent = placeLine(stack, indent, rootIndent, line);
    const content = bullet === "" ? body : body.slice(bullet.length + 1);
    const read: Line = { line, content, bulleted: true, under: [] };
    (parent === null ? top : parent.line.under).push(read);
    stack.push({ indent, line: read });
  }
  return top;
}

/** The value a line under a field line is. */
function readValue(value: Line): OutlineValue {
  const raw = value.content.trim();
  if (!value.bulleted) {
    throw new OutlineSyntaxError(value.line, "a line without a bullet cannot belong to a field");
  }
  if (FIELD_RE.test(value.content)) {
    throw new OutlineSyntaxError(value.line, "a field value cannot itself be a field");
  }
  if (raw === "") throw new OutlineSyntaxError(value.line, "a field value cannot be empty");
  rejectDates(raw, value.line);
  const [under] = value.under;
  if (under !== undefined) {
    throw new OutlineSyntaxError(
      under.line,
      under.bulleted
        ? "a field value cannot have children"
        : "a line without a bullet cannot belong to a field",
    );
  }
  return { line: value.line, raw };
}

/** The field a `name:: value` line is, its value inline, in the lines under it, or both. */
function readField(match: RegExpExecArray, { line, under }: Line, owned: boolean): OutlineField {
  if (!owned) {
    throw new OutlineSyntaxError(line, "a field line needs an item above it to belong to");
  }
  const name = (match[1] ?? "").trim();
  const inline = (match[2] ?? "").trim();
  rejectDates(inline, line);
  const values = [...(inline === "" ? [] : [{ line, raw: inline }]), ...under.map(readValue)];
  if (values.length === 0) throw new OutlineSyntaxError(line, `field ${name} has no value`);
  return { line, name, values };
}

/** The field a line is, `owned` when an item is above it to belong to; null when it is none, or stays words. */
function fieldOf(line: Line, owned: boolean, { dialect, names, words }: MarkReading) {
  const match = dialect.marks ? FIELD_RE.exec(line.content) : null;
  if (match === null) return null;
  if (names === undefined) return readField(match, line, owned);
  const field = refusable(() => readField(match, line, owned));
  if (!(field instanceof OutlineSyntaxError) && names({ kind: "field", ...field })) return field;
  words.push({ kind: "field", line: line.line, text: line.content.trim() });
  return null;
}

/** The item a bulleted line is, with what the lines under it say: fields, children, and further lines of its text. */
function readItem({ line, content, under }: Line, reading: MarkReading): OutlineItem {
  const { dialect, names } = reading;
  if (dialect.marks && names === undefined) {
    if (content.startsWith("%%")) {
      throw new OutlineSyntaxError(
        line,
        `Tana directives are not supported (only a first-line ${OUTLINE_HEADER} header is)`,
      );
    }
    rejectDates(content, line);
  }
  const head = dialect.marks
    ? splitTags(content, line, reading)
    : { text: content.trim(), tags: [] };
  const item: OutlineItem = { line, ...head, fields: [], children: [] };
  for (const child of under) {
    const field = fieldOf(child, true, reading);
    if (field !== null) item.fields.push(field);
    else if (child.bulleted) item.children.push(readItem(child, reading));
    else item.text = item.text === "" ? child.content : `${item.text}\n${child.content}`;
  }
  return item;
}

/** The items the lines of an outline are. */
function readItems(lines: readonly Line[], reading: MarkReading): OutlineItem[] {
  return lines.map((line) => {
    // At the top level no field is one: strictly it is refused, else its line is an item.
    fieldOf(line, false, reading);
    return readItem(line, reading);
  });
}

/** What `read` answers, or the refusal it raised. */
function refusable<T>(read: () => T): T | OutlineSyntaxError {
  try {
    return read();
  } catch (err) {
    if (err instanceof OutlineSyntaxError) return err;
    throw err;
  }
}

/**
 * Read outline paste text into a tree of items, or say which line is wrong
 * and why. Blank lines are skipped; a line's indent (spaces, tabs, or both)
 * nests it under the nearest line above with a shorter indent that it
 * extends, and every child of one line shares one indent. `dialect` says how
 * strictly (Tana Paste's, by default). Handed `names`, it refuses no mark, only
 * lines that do not nest.
 */
export function parseOutline(
  source: string,
  dialect: OutlineDialect = STRICT,
  names?: NamesSomething,
): OutlineParse {
  const words: OutlineWords[] = [];
  const items = refusable(() => readItems(nestLines(source, dialect), { dialect, names, words }));
  return items instanceof OutlineSyntaxError
    ? { ok: false, line: items.line, reason: items.message }
    : { ok: true, items, words };
}

/** The field names an outline writes, in order of first appearance. */
export function outlineFieldNames(items: readonly OutlineItem[]): string[] {
  const names = new Set<string>();
  const walk = (list: readonly OutlineItem[]): void => {
    for (const item of list) {
      for (const field of item.fields) names.add(field.name);
      walk(item.children);
    }
  };
  walk(items);
  return [...names];
}
