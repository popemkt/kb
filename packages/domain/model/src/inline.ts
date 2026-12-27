/**
 * The inline grammar of a node's text (DESIGN-UI → Outline editor; W2/W6a):
 * bold / italic / code / links / bare-url autolinks / [[id|label]] refs /
 * ![alt](assets/…) media, and fenced code (`fence.ts`), the one piece that
 * takes whole lines.
 *
 * One parser, two readings of its result: {@link parseInlineSource} keeps the
 * markup each segment was written with, so the source can be rebuilt byte for
 * byte (the editor), and {@link parseInlineMd} is that result with the markup
 * dropped, for readers that only want the meaning (`display-text.ts`).
 */
import { isAssetPath, mediaKindFromHref, type AssetMediaKind } from "./asset.ts";
import { fenceSpans } from "./fence.ts";
import { normalizeUrl } from "./field-value.ts";
import { isLinkAddress } from "./link-address.ts";

export type InlineSeg =
  | { t: "text"; v: string }
  | { t: "bold"; v: string }
  | { t: "italic"; v: string }
  | { t: "codeSpan"; v: string }
  /** Fenced code: its lines, each with its break; `lang` the info string's first word. */
  | { t: "fence"; lang: string; v: string }
  | { t: "link"; href: string; label: string }
  /** `label` is the text after `|`, trimmed; undefined for a bare or blank one. */
  | { t: "ref"; id: string; label: string | undefined }
  | {
      t: "media";
      href: string;
      alt: string;
      kind: AssetMediaKind;
    };

/**
 * One segment with the markup it was written with. `open` and `close` are
 * the source around the segment's content (`**` and `**`, `[` and
 * `](href)`); an atomic segment — a ref or a media embed, whose content is
 * not text — carries its whole token in `open`. So for every text,
 * `parseInlineSource(text).map(inlineSpanSource).join("") === text`.
 */
export interface InlineSpan {
  seg: InlineSeg;
  open: string;
  close: string;
}

/** The text a segment shows as its content; empty for an atomic segment. */
function inlineSegContent(seg: InlineSeg): string {
  switch (seg.t) {
    case "text":
    case "bold":
    case "italic":
    case "codeSpan":
    case "fence":
      return seg.v;
    case "link":
      return seg.label;
    case "ref":
    case "media":
      return "";
    default: {
      // Unreachable: `never` makes the compiler prove the switch is exhaustive.
      const unhandled: never = seg;
      throw new Error(`unhandled inline segment: ${JSON.stringify(unhandled)}`);
    }
  }
}

/** The exact source a span was parsed from. */
export function inlineSpanSource(span: InlineSpan): string {
  return span.open + inlineSegContent(span.seg) + span.close;
}

const CACHE_MAX = 256;
const parseCache = new Map<string, InlineSpan[]>();

/** A target inside kb's own origin: a fragment, a path, or an asset (W6a media). */
const RELATIVE_HREF = /^(#|\/|\.\.?\/|assets\/)/i;

/**
 * Whether a link target renders as <a href>: an address a link in kb may open
 * (`isLinkAddress`, the one statement of it) or a target inside kb's own
 * origin. Anything else is left as plain text.
 */
export function isSafeHref(href: string): boolean {
  const h = href.trim();
  return isLinkAddress(h) || RELATIVE_HREF.test(h);
}

/** Memoized source-keeping parse, keyed by full text. */
export function parseInlineSource(text: string): InlineSpan[] {
  const hit = parseCache.get(text);
  if (hit) return hit;
  const spans = parseOnce(text);
  if (parseCache.size >= CACHE_MAX) parseCache.clear();
  parseCache.set(text, spans);
  return spans;
}

const segCache = new WeakMap<InlineSpan[], InlineSeg[]>();

/** The segments' meaning without their markup (same array per cached text). */
export function parseInlineMd(text: string): InlineSeg[] {
  const spans = parseInlineSource(text);
  const hit = segCache.get(spans);
  if (hit) return hit;
  const segs = spans.map((span) => span.seg);
  segCache.set(spans, segs);
  return segs;
}

/** Test / cache-control helper. */
export function clearInlineMdCache(): void {
  parseCache.clear();
}

/**
 * The reference token, `[[node-id|label]]` or bare `[[node-id]]`, and its
 * one statement: the page draws the refs this grammar parses, and
 * `:node/mentions` and the text writes read the same refs from it
 * (`mention.ts`), so a token in code is code to both.
 *
 * The id excludes `[` as well as `]` and `|`: a real id is ULID/`sys.*`
 * shaped and never contains one, and excluding it lets the parse re-sync to
 * a genuine `[[id]]` after a stray extra `[` in prose (`[[[id]]`) instead of
 * swallowing that `[` into the id. The label runs to the first `]`, and an
 * id that is blank once trimmed is no token.
 */
const REF_TOKEN = /\[\[([^[\]|]+)(?:\|([^\]]*))?\]\]/y;

/** One reference token as written: where it ends, its trimmed id, its label untrimmed. */
export interface RefToken {
  /** Index just past the closing `]]`. */
  end: number;
  id: string;
  /** The text after `|` as written; `undefined` for a bare `[[id]]`. */
  label: string | undefined;
}

/** The reference token starting exactly at `at`, or null. */
export function refTokenAt(text: string, at: number): RefToken | null {
  if (text[at] !== "[" || text[at + 1] !== "[") return null;
  REF_TOKEN.lastIndex = at;
  const m = REF_TOKEN.exec(text);
  const id = m?.[1]?.trim();
  if (m === null || id === undefined || id === "") return null;
  return { end: at + m[0].length, id, label: m[2] };
}

function parseUrlAfterParen(text: string, openParenIdx: number): number {
  // openParenIdx points at "("; walk to matching ")" with nesting.
  let depth = 1;
  for (let j = openParenIdx + 1; j < text.length; j++) {
    const ch = text[j];
    if (ch === "(") depth++;
    else if (ch === ")" && --depth === 0) return j;
  }
  return -1;
}

function runLength(text: string, at: number): number {
  let end = at;
  while (text[end] === text[at]) end++;
  return end - at;
}

const WORD_CHAR = /[\p{L}\p{N}]/u;
const SPACE = /\s/u;

function isSpaceAt(text: string, at: number): boolean {
  const ch = text[at];
  return ch === undefined || SPACE.test(ch);
}

function isWordAt(text: string, at: number): boolean {
  const ch = text[at];
  return ch !== undefined && WORD_CHAR.test(ch);
}

/**
 * The CommonMark flanking rule, judged on a whole delimiter run (`length` is
 * the run's full length): a run opens only when a non-space follows its last
 * mark and closes only when a non-space precedes its first, and `_`
 * additionally never opens after, or closes before, a letter or digit — so
 * `snake_case_name` stays text while `*` may still emphasise inside a word
 * (`un*frigging*believable`). Only once a run passes is a one- or two-mark
 * delimiter taken from its inner edge (`emphasisAt`).
 */
function canOpen(text: string, at: number, length: number): boolean {
  if (isSpaceAt(text, at + length)) return false;
  return text[at] !== "_" || !isWordAt(text, at - 1);
}

function canClose(text: string, at: number, length: number): boolean {
  if (isSpaceAt(text, at - 1)) return false;
  return text[at] !== "_" || !isWordAt(text, at + length);
}

/**
 * The first run after `from` that can close a `length`-mark delimiter: a run
 * of exactly that length, or, for a strong (two-mark) delimiter, any longer
 * run too, which closes on its first two marks. A reference token binds
 * tighter than emphasis, as a link does in CommonMark, and kb's segments are
 * flat, so emphasis never spans one: a ref before any closer leaves the
 * delimiter literal and the ref a ref.
 */
function closerOf(text: string, from: number, mark: string, length: number): number {
  let j = from;
  while (j < text.length) {
    if (refTokenAt(text, j)) return -1;
    if (text[j] !== mark) {
      j++;
      continue;
    }
    const run = runLength(text, j);
    const fits = run === length || (length === 2 && run > 2);
    // Flanking reads the whole run's outer boundary, not the marks it closes on.
    if (fits && canClose(text, j, run)) return j;
    j += run;
  }
  return -1;
}

/**
 * Emphasis opened by the `run`-long delimiter run at `at`, or null when it is
 * literal. A run longer than two opens on its inner two marks, so
 * `***text***` and `****text****` are strong. kb's segments are flat, so the
 * outer marks CommonMark would nest (`***` is em around strong) are dropped
 * where both sides have them, and stay text where only one side does.
 */
function emphasisAt(
  text: string,
  at: number,
  run: number,
): { before: string; span: InlineSpan; after: string; next: number } | null {
  // Flanking reads the whole run's outer boundary (the character before its
  // first mark and after its last); only then is the inner delimiter chosen.
  if (!canOpen(text, at, run)) return null;
  const inner = Math.min(run, 2);
  const open = at + run - inner;
  const mark = text.charAt(at);
  const end = closerOf(text, open + inner, mark, inner);
  if (end < 0) return null;
  const closing = runLength(text, end);
  const outer = run - inner;
  const trailing = closing - inner;
  const nested = Math.min(outer, trailing);
  const v = text.slice(open + inner, end);
  // The nested outer marks are dropped from the meaning, not from the source:
  // they belong to the delimiters, so the source still rebuilds exactly.
  return {
    before: mark.repeat(outer - nested),
    span: {
      seg: inner === 2 ? { t: "bold", v } : { t: "italic", v },
      open: mark.repeat(nested + inner),
      close: mark.repeat(inner + nested),
    },
    after: mark.repeat(trailing - nested),
    next: end + closing,
  };
}

/** Where a GFM autolink may start: the text's start, a space, or `*_~(`. */
const AUTOLINK_AFTER = /[\s*_~(]/u;
/** A bare url's start: any `scheme://` (which `isLinkAddress` then judges), or `www.`. */
const AUTOLINK_START = /^(?:[a-z][a-z\d+.-]+:\/\/|www\.)[^\s<]/i;
/** Punctuation a sentence ends with, never the url's own last character. */
const AUTOLINK_TRAILING = /[?!.,:;*_~'"]/u;

function unbalancedClose(url: string): boolean {
  if (!url.endsWith(")")) return false;
  const opens = url.split("(").length - 1;
  const closes = url.split(")").length - 1;
  return closes > opens;
}

/**
 * A bare url at `at` (GFM's extended autolink, widened to every scheme a
 * link may open): `scheme://` or `www.`, up to whitespace or `<`, minus the
 * sentence punctuation after it and a closing paren it did not open — so
 * `(see https://x.test).` links `https://x.test`. Returns the url's end, or
 * -1. Whether its scheme may be opened is `autolinkSpan`'s question.
 */
function autolinkEnd(text: string, at: number): number {
  if (!/[a-z]/i.test(text.charAt(at))) return -1;
  const before = text[at - 1];
  if (before !== undefined && !AUTOLINK_AFTER.test(before)) return -1;
  let end = at;
  while (end < text.length && !/[\s<]/u.test(text.charAt(end))) end++;
  let url = text.slice(at, end);
  if (!AUTOLINK_START.test(url)) return -1;
  for (;;) {
    if (AUTOLINK_TRAILING.test(url.slice(-1))) url = url.slice(0, -1);
    else if (unbalancedClose(url)) url = url.slice(0, -1);
    else break;
  }
  return AUTOLINK_START.test(url) ? at + url.length : -1;
}

/**
 * The link segment of a bare url: written as nothing but itself, so it
 * shows its own spelling and rebuilds byte for byte; `www.` gains a scheme
 * in its href only (`normalizeUrl`).
 */
function autolinkSpan(url: string): InlineSpan | null {
  const href = normalizeUrl(url);
  if (href === null || href === "" || !isSafeHref(href)) return null;
  return { seg: { t: "link", href, label: url }, open: "", close: "" };
}

/**
 * What every segment but plain text begins with, or holds: a code tick, a
 * fence's tildes, a bracket, an emphasis mark, or a bare url's `://` or
 * `www.`. A text with none of them is one text segment, which is most of the
 * graph, so it is never walked.
 */
const MARKUP = /[`[*_]|~~~|:\/\/|www\./i;

/** Fenced code first, for its lines are code whatever is in them; then the prose around it. */
function parseOnce(text: string): InlineSpan[] {
  if (!MARKUP.test(text)) return [{ seg: { t: "text", v: text }, open: "", close: "" }];
  const out: InlineSpan[] = [];
  let at = 0;
  for (const { lang, from, body, close, to } of fenceSpans(text)) {
    if (from > at) out.push(...parseProse(text.slice(at, from)));
    out.push({
      seg: { t: "fence", lang, v: text.slice(body, close) },
      open: text.slice(from, body),
      close: text.slice(close, to),
    });
    at = to;
  }
  if (at < text.length) out.push(...parseProse(text.slice(at)));
  return out;
}

/** Where the code opened by a run of `length` ticks ends: the next run of exactly that length, or -1. */
function codeCloser(text: string, from: number, length: number): number {
  let at = text.indexOf("`", from);
  while (at >= 0) {
    const run = runLength(text, at);
    if (run === length) return at;
    at = text.indexOf("`", at + run);
  }
  return -1;
}

// oxlint-disable-next-line complexity -- GAP [[01M1MGCM9RWXE3CYANZK5K4KC0]]
function parseProse(text: string): InlineSpan[] {
  const out: InlineSpan[] = [];
  let i = 0;
  let buf = "";

  const flush = () => {
    if (buf) {
      out.push({ seg: { t: "text", v: buf }, open: "", close: "" });
      buf = "";
    }
  };

  while (i < text.length) {
    // `code`: a run of ticks closes at a run as long, so a pair with nothing in it is text
    if (text[i] === "`") {
      const run = runLength(text, i);
      const marks = text.slice(i, i + run);
      const end = codeCloser(text, i + run, run);
      const v = text.slice(i + run, end);
      if (end >= 0 && v.trim() !== "") {
        flush();
        out.push({ seg: { t: "codeSpan", v }, open: marks, close: marks });
        i = end + run;
      } else {
        buf += marks;
        i += run;
      }
      continue;
    }

    // [[id|label]] or [[id]]
    const ref = refTokenAt(text, i);
    if (ref) {
      flush();
      const trimmed = ref.label?.trim();
      const label = trimmed === "" ? undefined : trimmed;
      out.push({ seg: { t: "ref", id: ref.id, label }, open: text.slice(i, ref.end), close: "" });
      i = ref.end;
      continue;
    }

    // ![alt](assets/…) media (W6a) — before plain links
    if (text[i] === "!" && text[i + 1] === "[") {
      const close = text.indexOf("]", i + 2);
      if (close > i + 1 && text[close + 1] === "(" && !text.slice(i + 2, close).includes("[")) {
        const urlEnd = parseUrlAfterParen(text, close + 1);
        const href = urlEnd > close ? text.slice(close + 2, urlEnd) : "";
        const kind =
          urlEnd > close && isAssetPath(href) && isSafeHref(href) ? mediaKindFromHref(href) : null;
        if (kind) {
          flush();
          out.push({
            seg: { t: "media", alt: text.slice(i + 2, close), href: href.trim(), kind },
            open: text.slice(i, urlEnd + 1),
            close: "",
          });
          i = urlEnd + 1;
          continue;
        }
      }
    }

    // [label](url)
    if (text[i] === "[") {
      const close = text.indexOf("]", i + 1);
      if (close > i && text[close + 1] === "(" && !text.slice(i + 1, close).includes("[")) {
        const urlEnd = parseUrlAfterParen(text, close + 1);
        const href = urlEnd > close ? text.slice(close + 2, urlEnd) : "";
        if (urlEnd > close && isSafeHref(href)) {
          flush();
          out.push({
            seg: { t: "link", label: text.slice(i + 1, close), href },
            open: "[",
            close: text.slice(close, urlEnd + 1),
          });
          i = urlEnd + 1;
          continue;
        }
      }
    }

    // A bare url — before emphasis, so a url's own `_` or `*` is not markup.
    const autolink = autolinkEnd(text, i);
    const autolinked = autolink > i ? autolinkSpan(text.slice(i, autolink)) : null;
    if (autolinked) {
      flush();
      out.push(autolinked);
      i = autolink;
      continue;
    }

    // **bold**, __bold__, *italic*, _italic_ — one delimiter run at a time
    const mark = text.charAt(i);
    if (mark === "*" || mark === "_") {
      const run = runLength(text, i);
      const emphasis = emphasisAt(text, i, run);
      if (emphasis) {
        buf += emphasis.before;
        flush();
        out.push(emphasis.span);
        buf = emphasis.after;
        i = emphasis.next;
      } else {
        buf += text.slice(i, i + run);
        i += run;
      }
      continue;
    }

    buf += text[i];
    i += 1;
  }

  flush();
  return out;
}
