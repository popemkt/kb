/**
 * Fenced code: the one statement of what opens a fence and what closes it.
 * A document's blocks (`block.ts`) and a node's text (`inline.ts`) both read
 * code by it, so the same lines are code on a page and in a row.
 */

const OPEN = /^( {0,3})(`{3,}|~{3,})(.*)$/;
const CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

/** A fence's opening line, read. */
export interface FenceOpen {
  /** How far the line is indented; its code lines may be as far. */
  readonly indent: number;
  /** The run of marks it opens with, three or more of one kind. */
  readonly marks: string;
  /** The info string's first word, `""` for none. */
  readonly lang: string;
}

/** The fence `line` opens, or null: a backtick fence's info string holds no backtick (CommonMark). */
export function fenceOpen(line: string): FenceOpen | null {
  const [, indent = "", marks = "", info = ""] = OPEN.exec(line) ?? [];
  if (marks === "" || (marks.startsWith("`") && info.includes("`"))) return null;
  return { indent: indent.length, marks, lang: info.trim().split(/\s+/u)[0] ?? "" };
}

/** Whether `line` closes the fence `open`: nothing but its mark, at least as many times. */
export function closesFence(line: string, open: FenceOpen): boolean {
  const marks = CLOSE.exec(line)?.[1] ?? "";
  return marks.startsWith(open.marks);
}

/** A fence in a text, as offsets into it: its opening line, its code, its closing line. */
export interface FenceSpan {
  readonly lang: string;
  readonly from: number;
  /** Where the code starts, past the opening line's break. */
  readonly body: number;
  /** Where the closing line starts; `to` when nothing closes the fence. */
  readonly close: number;
  /** Past the closing line's break; the text's end when nothing closes the fence. */
  readonly to: number;
}

/** What a text with a fence holds; one without it is not read line by line. */
const MARKS = /`{3}|~{3}/;

/**
 * The fences of `text`, in order. As in a document, one that nothing closes
 * runs to the end, so code is code from its first character on, while the
 * closing line is still to be typed. A fence with no code in it is none: its
 * marks are all there is to read.
 */
export function fenceSpans(text: string): FenceSpan[] {
  if (!MARKS.test(text)) return [];
  const out: FenceSpan[] = [];
  /** Past the break of the line that starts at `at`. */
  const lineEnd = (at: number): number => {
    const end = text.indexOf("\n", at);
    return end < 0 ? text.length : end + 1;
  };
  const line = (from: number, to: number): string => text.slice(from, to).replace(/\r?\n$/, "");
  let from = 0;
  while (from < text.length) {
    const body = lineEnd(from);
    const open = fenceOpen(line(from, body));
    if (open === null) {
      from = body;
      continue;
    }
    let close = body;
    while (close < text.length && !closesFence(line(close, lineEnd(close)), open)) {
      close = lineEnd(close);
    }
    const to = lineEnd(close);
    if (close > body) out.push({ lang: open.lang, from, body, close, to });
    from = to;
  }
  return out;
}
