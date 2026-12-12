/**
 * The block grammar of a markdown document (DESIGN.md → Data model → tag
 * behaviours, document): the GitHub-flavoured blocks a document's text is read as —
 * ATX headings, paragraphs, bullet and ordered lists (nested), block
 * quotes, thematic breaks, fenced code and tables, and a leading YAML
 * frontmatter block; and the title a document is named by
 * ({@link documentTitle}).
 *
 * It reads; it never writes. Each block carries its words as the source
 * slice they were written in, and that slice's inline markup is
 * `inline.ts`'s, the one inline grammar, so a document's emphasis, links,
 * references and media mean what they mean in node text. Raw HTML is not a
 * block here: it is paragraph text, and a reader draws it as text.
 *
 * Not read (each falls through as paragraph text, so nothing is lost):
 * setext headings (`Title` over `===`; a `---` under a line is a rule),
 * indented code blocks, HTML blocks, link reference definitions, footnotes
 * and hard line breaks.
 */

/** A table column's alignment, from its delimiter cell (`:--`, `:-:`, `--:`). */
export type BlockAlign = "left" | "center" | "right" | null;

/** A heading's level, the length of its `#` run. */
type HeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;

export type Block =
  /** `text` is inline source. */
  | { readonly t: "heading"; readonly level: HeadingLevel; readonly text: string }
  /** `text` is inline source; its line breaks are soft. */
  | { readonly t: "paragraph"; readonly text: string }
  /** Fenced code: `text` verbatim, its fence's indent taken off; `lang` the info string's first word. */
  | { readonly t: "fence"; readonly lang: string; readonly text: string }
  | { readonly t: "quote"; readonly blocks: readonly Block[] }
  | {
      readonly t: "list";
      readonly ordered: boolean;
      /** The first item's number; 1 for a bullet list. */
      readonly start: number;
      /** No blank line between or inside its items: its paragraphs read as lines. */
      readonly tight: boolean;
      readonly items: readonly (readonly Block[])[];
    }
  | { readonly t: "rule" }
  /** A document's leading YAML, verbatim between its fences; read as no title, drawn as metadata. */
  | { readonly t: "frontmatter"; readonly source: string }
  | {
      readonly t: "table";
      readonly align: readonly BlockAlign[];
      /** Each cell is inline source, an escaped `\|` read as `|`. */
      readonly head: readonly string[];
      readonly rows: readonly (readonly string[])[];
    };

/** A top-level block and the source it was read from: `text.slice(from, to)`. */
export interface SourcedBlock {
  readonly block: Block;
  readonly from: number;
  readonly to: number;
}

/** What a recogniser read: its block and the line after it. */
interface Read {
  readonly block: Block;
  readonly next: number;
}

/** A recogniser: the block starting at line `at`, or null when none does. */
type Recognise = (lines: readonly string[], at: number) => Read | null;

const BLANK = /^[ \t]*$/;
const isBlank = (line: string | undefined): boolean => line === undefined || BLANK.test(line);

/** The columns of a line's leading whitespace, a tab to the next multiple of four. */
function indentOf(line: string): number {
  let width = 0;
  for (const ch of line) {
    if (ch === " ") width += 1;
    else if (ch === "\t") width += 4 - (width % 4);
    else break;
  }
  return width;
}

/** `line` with up to `columns` of its leading whitespace taken off. */
function dedent(line: string, columns: number): string {
  let width = 0;
  let at = 0;
  while (at < line.length && width < columns) {
    const ch = line[at];
    if (ch === " ") width += 1;
    else if (ch === "\t") width += 4 - (width % 4);
    else break;
    at += 1;
  }
  return line.slice(at);
}

// ── Fenced code ──────────────────────────────────────────────────────────

const FENCE_OPEN = /^( {0,3})(`{3,}|~{3,})(.*)$/;

/** A fence's opening line: three or more marks, a backtick fence's info string holding no backtick (CommonMark). */
function fenceOpen(line: string): RegExpExecArray | null {
  const open = FENCE_OPEN.exec(line);
  return open !== null && open[2]?.[0] === "`" && open[3]?.includes("`") === true ? null : open;
}

const isFenceOpen = (line: string): boolean => fenceOpen(line) !== null;

const fence: Recognise = (lines, at) => {
  const open = fenceOpen(lines[at] ?? "");
  if (open === null) return null;
  const [, indent = "", marks = "", info = ""] = open;
  const closer = new RegExp(`^ {0,3}${marks[0] === "`" ? "`" : "~"}{${marks.length},}[ \\t]*$`);
  const body: string[] = [];
  let line = at + 1;
  while (line < lines.length && !closer.test(lines[line] ?? "")) {
    body.push(dedent(lines[line] ?? "", indent.length));
    line += 1;
  }
  // An unclosed fence runs to the end of the document.
  const next = line < lines.length ? line + 1 : line;
  const lang = info.trim().split(/\s+/u)[0] ?? "";
  return { block: { t: "fence", lang, text: body.join("\n") }, next };
};

// ── Headings and rules ───────────────────────────────────────────────────

const HEADING_LEVELS: readonly HeadingLevel[] = [1, 2, 3, 4, 5, 6];
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/;

const heading: Recognise = (lines, at) => {
  const m = HEADING.exec(lines[at] ?? "");
  if (m === null) return null;
  const level = HEADING_LEVELS[(m[1] ?? "#").length - 1] ?? 1;
  // A closing run of `#` is markup, when a space sets it off (or it is all there is).
  const text = (m[2] ?? "").replace(/(?:^|[ \t]+)#+[ \t]*$/u, "").trim();
  return { block: { t: "heading", level, text }, next: at + 1 };
};

const RULE = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;

const rule: Recognise = (lines, at) =>
  RULE.test(lines[at] ?? "") ? { block: { t: "rule" }, next: at + 1 } : null;

// ── Block quotes ─────────────────────────────────────────────────────────

const QUOTE = /^ {0,3}> ?/;

const quote: Recognise = (lines, at) => {
  if (!QUOTE.test(lines[at] ?? "")) return null;
  const inner: string[] = [];
  let line = at;
  while (line < lines.length) {
    const text = lines[line] ?? "";
    if (QUOTE.test(text)) inner.push(text.replace(QUOTE, ""));
    // A lazy line: paragraph text continuing the quote without its marker.
    else if (!isBlank(inner.at(-1)) && !isBlank(text) && !interrupts(lines, line)) inner.push(text);
    else break;
    line += 1;
  }
  return { block: { t: "quote", blocks: parseLines(inner) }, next: line };
};

// ── Lists ────────────────────────────────────────────────────────────────

const ITEM = /^( {0,3})([-+*]|(\d{1,9})([.)]))([ \t]+|$)(.*)$/;

interface ItemStart {
  /** What a sibling must match: the bullet, or the ordered delimiter. */
  readonly kind: string;
  readonly ordered: boolean;
  readonly number: number;
  /** The column the item's content starts at; its continuation lines are indented to it. */
  readonly content: number;
  readonly first: string;
}

function itemStart(line: string): ItemStart | null {
  const m = ITEM.exec(line);
  if (m === null) return null;
  const [, indent = "", marker = "", digits, delimiter, gap = "", first = ""] = m;
  const ordered = digits !== undefined;
  // A gap of five or more is one space and indented content; a bare marker is one.
  const spaces = gap.length === 0 || gap.length > 4 ? 1 : gap.length;
  return {
    kind: ordered ? (delimiter ?? ".") : marker,
    ordered,
    number: ordered ? Number(digits) : 1,
    content: indent.length + marker.length + spaces,
    first: gap.length > 4 ? gap.slice(1) + first : first,
  };
}

/** One item's lines, its content's indent taken off, and the line after it. */
function itemLines(
  lines: readonly string[],
  at: number,
  start: ItemStart,
): { body: string[]; next: number } {
  const body = [start.first];
  let line = at + 1;
  while (line < lines.length) {
    const text = lines[line] ?? "";
    if (isBlank(text)) body.push("");
    else if (indentOf(text) >= start.content) body.push(dedent(text, start.content));
    // A lazy line continues the item's last paragraph; a marker at a shallower
    // indent is a sibling or an outer item, never lazy text.
    else if (!isBlank(body.at(-1)) && itemStart(text) === null && !interrupts(lines, line))
      body.push(text);
    else break;
    line += 1;
  }
  // Trailing blank lines belong between items, not to this one.
  let end = body.length;
  while (end > 1 && isBlank(body[end - 1])) end -= 1;
  return { body: body.slice(0, end), next: line - (body.length - end) };
}

/** Whether `body` has a blank line between two of its blocks. */
const hasInnerBlank = (body: readonly string[]): boolean =>
  body.some((line, at) => at > 0 && at < body.length - 1 && isBlank(line));

const list: Recognise = (lines, at) => {
  const first = itemStart(lines[at] ?? "");
  if (first === null) return null;
  const items: Block[][] = [];
  let tight = true;
  let line = at;
  let start = first;
  for (;;) {
    const { body, next } = itemLines(lines, line, start);
    items.push(parseLines(body));
    if (hasInnerBlank(body)) tight = false;
    let after = next;
    while (after < lines.length && isBlank(lines[after])) after += 1;
    const sibling = after < lines.length ? itemStart(lines[after] ?? "") : null;
    if (sibling === null || sibling.kind !== first.kind) {
      line = next;
      break;
    }
    if (after > next) tight = false;
    start = sibling;
    line = after;
  }
  const block: Block = { t: "list", ordered: first.ordered, start: first.number, tight, items };
  return { block, next: line };
};

// ── Tables ───────────────────────────────────────────────────────────────

/** A row's cells: split on `|` that no backslash escapes, the outer pipes dropped. */
export function tableCells(line: string): string[] {
  let row = line.trim();
  if (row.startsWith("|")) row = row.slice(1);
  if (row.endsWith("|") && !row.endsWith("\\|")) row = row.slice(0, -1);
  const cells: string[] = [];
  let cell = "";
  for (let at = 0; at < row.length; at += 1) {
    const ch = row[at];
    if (ch === "\\" && row[at + 1] === "|") {
      cell += "|";
      at += 1;
    } else if (ch === "|") {
      cells.push(cell.trim());
      cell = "";
    } else cell += ch;
  }
  cells.push(cell.trim());
  return cells;
}

const DELIMITER_CELL = /^:?-+:?$/;

/** The alignments a delimiter row states, or null when `line` is no delimiter row. */
function delimiterRow(line: string | undefined): BlockAlign[] | null {
  if (line === undefined || !line.includes("-")) return null;
  const cells = tableCells(line);
  if (!cells.every((cell) => DELIMITER_CELL.test(cell))) return null;
  return cells.map((cell) => {
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    return left && right ? "center" : right ? "right" : left ? "left" : null;
  });
}

/** The header and alignments of a table whose header is line `at`, or null. */
function tableHead(
  lines: readonly string[],
  at: number,
): { head: string[]; align: BlockAlign[] } | null {
  const header = lines[at] ?? "";
  if (!header.includes("|")) return null;
  const align = delimiterRow(lines[at + 1]);
  const head = tableCells(header);
  return align !== null && align.length === head.length ? { head, align } : null;
}

const table: Recognise = (lines, at) => {
  const top = tableHead(lines, at);
  if (top === null) return null;
  const width = top.head.length;
  const rows: string[][] = [];
  let line = at + 2;
  while (line < lines.length && !isBlank(lines[line]) && !interrupts(lines, line)) {
    const cells = tableCells(lines[line] ?? "").slice(0, width);
    while (cells.length < width) cells.push("");
    rows.push(cells);
    line += 1;
  }
  return { block: { t: "table", align: top.align, head: top.head, rows }, next: line };
};

// ── Frontmatter ──────────────────────────────────────────────────────────

const FRONT_OPEN = /^---[ \t]*$/;
const FRONT_CLOSE = /^(?:---|\.\.\.)[ \t]*$/;

/**
 * A YAML frontmatter block: a `---` on the document's very first line, up
 * to the next `---` or `...`. Only a document's start can hold one, so it
 * is read there and nowhere else; without a closing line the `---` is a
 * rule, as it would be anywhere.
 */
function frontmatter(lines: readonly string[]): Read | null {
  if (!FRONT_OPEN.test(lines[0] ?? "")) return null;
  const close = lines.findIndex((line, at) => at > 0 && FRONT_CLOSE.test(line));
  if (close < 0) return null;
  return { block: { t: "frontmatter", source: lines.slice(1, close).join("\n") }, next: close + 1 };
}

// ── Paragraphs ───────────────────────────────────────────────────────────

/** The recognisers, tried in order; a paragraph is what none of them reads. */
const RECOGNISERS: readonly Recognise[] = [fence, heading, rule, quote, table, list];

/**
 * Whether line `at` ends the paragraph (or lazy text) before it: a blank
 * line, or the start of a block that may interrupt one. A list interrupts
 * only with content, and an ordered one only from 1 (CommonMark), so a
 * sentence that wraps onto `2024. was` stays a sentence.
 */
function interrupts(lines: readonly string[], at: number): boolean {
  const text = lines[at] ?? "";
  if (isBlank(text)) return true;
  // Each is read off the line alone: whether a block starts, not what it holds.
  if (isFenceOpen(text) || HEADING.test(text) || RULE.test(text) || QUOTE.test(text)) return true;
  if (tableHead(lines, at) !== null) return true;
  const item = itemStart(text);
  return item !== null && item.first.trim() !== "" && (!item.ordered || item.number === 1);
}

const paragraph = (lines: readonly string[], at: number): Read => {
  const body = [(lines[at] ?? "").trim()];
  let line = at + 1;
  while (line < lines.length && !interrupts(lines, line)) {
    body.push((lines[line] ?? "").trim());
    line += 1;
  }
  return { block: { t: "paragraph", text: body.join("\n") }, next: line };
};

/** Each block of `lines` from line `from` with the lines it spans, blank lines between them skipped. */
function readLines(
  lines: readonly string[],
  from = 0,
): { block: Block; first: number; next: number }[] {
  const out: { block: Block; first: number; next: number }[] = [];
  let at = from;
  while (at < lines.length) {
    if (isBlank(lines[at])) {
      at += 1;
      continue;
    }
    let read: Read | null = null;
    for (const recognise of RECOGNISERS) {
      read = recognise(lines, at);
      if (read !== null) break;
    }
    read ??= paragraph(lines, at);
    out.push({ block: read.block, first: at, next: read.next });
    at = Math.max(read.next, at + 1);
  }
  return out;
}

function parseLines(lines: readonly string[]): Block[] {
  return readLines(lines).map((read) => read.block);
}

const CACHE_MAX = 64;
const cache = new Map<string, readonly SourcedBlock[]>();

/**
 * `text` read as a markdown document's blocks, each with the source range
 * it was read from. Memoized by text: a document is drawn on every render
 * of its page.
 */
export function parseBlocks(text: string): readonly SourcedBlock[] {
  const hit = cache.get(text);
  if (hit !== undefined) return hit;
  // A line's `\r` (a CRLF document) is no part of what it says.
  const raw = text.split("\n");
  const lines = raw.map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
  const starts: number[] = [];
  let offset = 0;
  for (const line of raw) {
    starts.push(offset);
    offset += line.length + 1;
  }
  const front = frontmatter(lines);
  const read = readLines(lines, front?.next ?? 0);
  const blocks = (front === null ? read : [{ ...front, first: 0 }, ...read]).map(
    ({ block, first, next }) => ({
      block,
      from: starts[first] ?? 0,
      to: Math.min(text.length, (starts[next] ?? text.length + 1) - 1),
    }),
  );
  if (cache.size >= CACHE_MAX) cache.clear();
  cache.set(text, blocks);
  return blocks;
}

// ── A document's title ──────────────────────────────────────────────────

/** How long a document's title runs before it is cut, in characters. */
export const DOCUMENT_TITLE_MAX = 120;

/** The line a block offers as a title, or null for a block that names nothing. */
function titleLine(block: Block): string | null {
  switch (block.t) {
    case "heading":
      return block.text;
    case "paragraph":
      return block.text.split("\n")[0] ?? "";
    case "fence":
      return block.text.split("\n").find((line) => line.trim() !== "") ?? null;
    case "table":
      return block.head.join(" | ");
    case "quote":
      return firstTitle(block.blocks);
    case "list":
      return firstTitle(block.items[0] ?? []);
    case "rule":
    case "frontmatter":
      return null;
    default: {
      const unhandled: never = block;
      throw new Error(`unhandled block: ${JSON.stringify(unhandled)}`);
    }
  }
}

function firstTitle(blocks: readonly Block[]): string | null {
  for (const block of blocks) {
    const line = titleLine(block)?.trim() ?? "";
    if (line !== "") return line;
  }
  return null;
}

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** `text`'s characters as a reader counts them: an emoji or an accented letter is one. */
function graphemesOf(text: string): string[] {
  return Array.from(GRAPHEMES.segment(text), (part) => part.segment);
}

/** `title` cut to {@link DOCUMENT_TITLE_MAX} characters, at a word where one is near. */
function clip(title: string): string {
  const chars = graphemesOf(title);
  if (chars.length <= DOCUMENT_TITLE_MAX) return title;
  const cut = chars.slice(0, DOCUMENT_TITLE_MAX - 1).join("");
  const space = cut.lastIndexOf(" ");
  return `${(space > DOCUMENT_TITLE_MAX * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/**
 * The title a markdown document is named by, read from its text (DESIGN.md
 * → Data model → tag behaviours, document): its first block that has words,
 * past any frontmatter and rules — a heading's text with its `#` marks
 * dropped, a paragraph's first line — cut to {@link DOCUMENT_TITLE_MAX}
 * characters. It still holds its inline markup, as every title source does
 * (`display-text.ts`). "" for a document with no words, which a surface
 * names as it names any node without them. Read, never written.
 */
export function documentTitle(text: string): string {
  const title = firstTitle(parseBlocks(text).map((sourced) => sourced.block));
  return title === null ? "" : clip(title);
}
