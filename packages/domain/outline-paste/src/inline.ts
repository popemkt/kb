import { isLinkAddress, markupWords, parseInlineSource, type InlineSpan } from "@kb/model";
import type { WriteOptions } from "./outline.ts";

const ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
};

/** `text` safe in an element or a quoted attribute; a line break is a `<br>`. */
export function escaped(text: string): string {
  return text.replace(/[&<>"]/g, (ch) => ESCAPES[ch] ?? ch).replace(/\n/g, "<br>");
}

/**
 * The open and close tags of each formatted span, as md-edit's element tree
 * draws it; a ui-sdk test holds the two to one answer.
 */
// GAP [[01M7HSNPHW2Z613ZR7CC8CM5TW]]
const FORMATTED: Readonly<
  Record<"bold" | "italic" | "codeSpan" | "fence", readonly [string, string]>
> = {
  bold: ["<strong>", "</strong>"],
  italic: ["<em>", "</em>"],
  codeSpan: ["<code>", "</code>"],
  fence: ["<pre>", "</pre>"],
};

function spanHtml(span: InlineSpan, options: WriteOptions): string {
  const { seg } = span;
  switch (seg.t) {
    case "text":
      return escaped(seg.v);
    case "bold":
    case "italic":
    case "codeSpan":
    case "fence": {
      const [open, close] = FORMATTED[seg.t];
      // Fenced code's last break ends its last line; it opens no line of its own.
      return `${open}${escaped(seg.t === "fence" ? seg.v.replace(/\n$/, "") : seg.v)}${close}`;
    }
    case "link":
      // A link another program can follow: an absolute address, never a path inside kb.
      return isLinkAddress(seg.href)
        ? `<a href="${escaped(seg.href)}">${escaped(seg.label)}</a>`
        : escaped(seg.label);
    case "media":
      return escaped(seg.alt);
    case "ref":
      return escaped(markupWords(span.open, options.nodeOf, options.refs));
    default: {
      const unhandled: never = seg;
      throw new Error(`unhandled inline segment: ${JSON.stringify(unhandled)}`);
    }
  }
}

/** A text of node or value as rich text: its spans, each drawn. */
export function inlineHtml(text: string, options: WriteOptions): string {
  return parseInlineSource(text)
    .map((span) => spanHtml(span, options))
    .join("");
}
