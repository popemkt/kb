/**
 * The inline grammar of node text (`inline.ts`): what each piece of markup
 * means, and that the source rebuilds byte for byte from its spans.
 */
import { describe, expect, it } from "bun:test";
import fc from "fast-check";
import { parseBlocks } from "../src/block.ts";
import {
  clearInlineMdCache,
  inlineSpanSource,
  parseInlineMd,
  parseInlineSource,
} from "../src/inline.ts";

/** A bare url's link: labelled with its own spelling. */
const bareLink = (url: string) => ({ t: "link" as const, href: url, label: url });

/**
 * A fence as a row and a document both read it: its language and its words.
 * One with no words is none, since it is its marks in a row and an empty
 * block in a document.
 */
function fenceRead(lang: string, code: string): { lang: string; words: string[] }[] {
  const words = code.split(/\s+/).filter((word) => word !== "");
  return words.length === 0 ? [] : [{ lang, words }];
}

function literal(text: string): void {
  expect(parseInlineMd(text)).toEqual([{ t: "text", v: text }]);
}

describe("parseInlineMd", () => {
  it("answers a text with no markup without a walk, as the walk reads it", () => {
    const piece = fc.constantFrom("www", "http", ":", "/", ".", "]", "(", ")", "\n", " ", "a", "é");
    fc.assert(
      fc.property(fc.array(piece, { minLength: 1, maxLength: 12 }), (pieces) => {
        const text = pieces.join("");
        // A trailing code tick closes nothing, so it reads as itself, but makes the parser walk.
        const walked = parseInlineMd(`${text} \``);
        const rebuilt = walked.map((seg) =>
          seg.t === "text" ? { ...seg, v: seg.v.replace(/ `$/, "") } : seg,
        );
        expect(parseInlineMd(text)).toEqual(
          rebuilt.filter((seg) => seg.t !== "text" || seg.v !== ""),
        );
      }),
    );
  });

  it("maps bold, italic, code, and markdown links", () => {
    expect(parseInlineMd("**b** and *i* plus `c`")).toEqual([
      { t: "bold", v: "b" },
      { t: "text", v: " and " },
      { t: "italic", v: "i" },
      { t: "text", v: " plus " },
      { t: "codeSpan", v: "c" },
    ]);
    expect(parseInlineMd("[docs](https://ex.test)")).toEqual([
      { t: "link", href: "https://ex.test", label: "docs" },
    ]);
  });

  it("autolinks a bare url, GFM style, and rebuilds its source exactly", () => {
    const text = "graph pipeline https://github.com/statelyai/graph";
    expect(parseInlineMd(text)).toEqual([
      { t: "text", v: "graph pipeline " },
      {
        t: "link",
        href: "https://github.com/statelyai/graph",
        label: "https://github.com/statelyai/graph",
      },
    ]);
    expect(parseInlineSource(text).map(inlineSpanSource).join("")).toBe(text);
  });

  it("an autolink leaves sentence punctuation and an unopened paren outside", () => {
    expect(parseInlineMd("(see https://ex.test/a_(b)).")).toEqual([
      { t: "text", v: "(see " },
      { t: "link", href: "https://ex.test/a_(b)", label: "https://ex.test/a_(b)" },
      { t: "text", v: ")." },
    ]);
    expect(parseInlineMd("go to www.ex.test, now")).toEqual([
      { t: "text", v: "go to " },
      { t: "link", href: "https://www.ex.test", label: "www.ex.test" },
      { t: "text", v: ", now" },
    ]);
  });

  it("autolinks an app's deeplink or a file, as written, and never script or data", () => {
    expect(parseInlineMd("open obsidian://open?vault=kb&file=Idea.")).toEqual([
      { t: "text", v: "open " },
      bareLink("obsidian://open?vault=kb&file=Idea"),
      { t: "text", v: "." },
    ]);
    expect(parseInlineMd("file:///home/me/a.pdf")).toEqual([bareLink("file:///home/me/a.pdf")]);
    expect(parseInlineMd("(vscode://file/a.ts:3)")).toEqual([
      { t: "text", v: "(" },
      bareLink("vscode://file/a.ts:3"),
      { t: "text", v: ")" },
    ]);
    literal("javascript://x.test/%0aalert(1)");
    literal("data://x");
    // A scheme with no `//` is not autolinked: `status:done` is a word.
    literal("status:done");
    expect(parseInlineMd("[call](tel:+15550100)")).toEqual([
      { t: "link", href: "tel:+15550100", label: "call" },
    ]);
  });

  it("autolinks only at a word's start, and never inside other markup", () => {
    // `xhttps` would be a scheme of its own; a digit cannot start one.
    literal("1https://ex.test");
    literal("https://");
    literal("javascript:alert(1)");
    expect(parseInlineMd("[docs](https://ex.test)")).toEqual([
      { t: "link", href: "https://ex.test", label: "docs" },
    ]);
    expect(parseInlineMd("`https://ex.test`")).toEqual([{ t: "codeSpan", v: "https://ex.test" }]);
    // A url's own underscores are not emphasis.
    expect(parseInlineMd("https://ex.test/a_b_c")).toEqual([
      { t: "link", href: "https://ex.test/a_b_c", label: "https://ex.test/a_b_c" },
    ]);
  });

  it("parses [[id|label]] and bare [[id]] refs", () => {
    expect(parseInlineMd("see [[n.root-a|Ship]] ok")).toEqual([
      { t: "text", v: "see " },
      { t: "ref", id: "n.root-a", label: "Ship" },
      { t: "text", v: " ok" },
    ]);
    expect(parseInlineMd("[[sys.tag]]")).toEqual([{ t: "ref", id: "sys.tag", label: undefined }]);
    expect(parseInlineMd("[[sys.tag| ]]")).toEqual([{ t: "ref", id: "sys.tag", label: undefined }]);
  });

  it("reads the reference token by one grammar: a label may hold [, a blank id is text", () => {
    expect(parseInlineMd("[[n.a|draft [2]]")).toEqual([{ t: "ref", id: "n.a", label: "draft [2" }]);
    literal("[[ ]]");
    expect(parseInlineMd("[[[n.a]]")).toEqual([
      { t: "text", v: "[" },
      { t: "ref", id: "n.a", label: undefined },
    ]);
  });

  it("binds a ref tighter than emphasis, and inline code tighter than a ref", () => {
    expect(parseInlineMd("**see [[n.a|A]]** ok")).toEqual([
      { t: "text", v: "**see " },
      { t: "ref", id: "n.a", label: "A" },
      { t: "text", v: "** ok" },
    ]);
    expect(parseInlineMd("*a [[n.a|x*y]]")).toEqual([
      { t: "text", v: "*a " },
      { t: "ref", id: "n.a", label: "x*y" },
    ]);
    expect(parseInlineMd("`[[n.a]]`")).toEqual([{ t: "codeSpan", v: "[[n.a]]" }]);
  });

  it("parses ![alt](assets/…) into media segments by kind", () => {
    clearInlineMdCache();
    expect(parseInlineMd("pic ![cat](assets/01.png) end")).toEqual([
      { t: "text", v: "pic " },
      {
        t: "media",
        alt: "cat",
        href: "assets/01.png",
        kind: "image",
      },
      { t: "text", v: " end" },
    ]);
    expect(parseInlineMd("![v](assets/x.mp4)")).toEqual([
      { t: "media", alt: "v", href: "assets/x.mp4", kind: "video" },
    ]);
    expect(parseInlineMd("![a](assets/x.mp3)")).toEqual([
      { t: "media", alt: "a", href: "assets/x.mp3", kind: "audio" },
    ]);
  });

  it("does not treat non-asset image markdown as media", () => {
    clearInlineMdCache();
    // Non-assets ![](…) is not media; the bang stays text and [label](url)
    // may still parse as a normal safe link.
    expect(parseInlineMd("![x](https://ex.test/a.png)")).toEqual([
      { t: "text", v: "!" },
      { t: "link", href: "https://ex.test/a.png", label: "x" },
    ]);
  });

  it("refuses unsafe link protocols (XSS)", () => {
    clearInlineMdCache();
    // javascript:/data: links must fall through as plain text segments.
    expect(parseInlineMd("[x](javascript:alert(1))")).toEqual([
      { t: "text", v: "[x](javascript:alert(1))" },
    ]);
    expect(parseInlineMd("[x](data:text/html,hi)")).toEqual([
      { t: "text", v: "[x](data:text/html,hi)" },
    ]);
    expect(parseInlineMd("[a](assets/pic.png)")).toEqual([
      { t: "link", href: "assets/pic.png", label: "a" },
    ]);
  });

  it("keeps balanced parens inside URLs", () => {
    expect(parseInlineMd("[d](https://ex.test/f(1))")).toEqual([
      { t: "link", href: "https://ex.test/f(1)", label: "d" },
    ]);
  });

  it("memoizes by text hash (same array identity)", () => {
    clearInlineMdCache();
    const a = parseInlineMd("**x**");
    const b = parseInlineMd("**x**");
    expect(a).toBe(b);
    expect(parseInlineMd("**y**")).not.toBe(a);
  });

  it("leaves unmatched markers as plain text", () => {
    expect(parseInlineMd("a * lone star")).toEqual([{ t: "text", v: "a * lone star" }]);
  });

  it("closes a run of ticks at a run as long, and leaves a pair with nothing in it as text", () => {
    expect(parseInlineMd("a `` b`c `` d")).toEqual([
      { t: "text", v: "a " },
      { t: "codeSpan", v: " b`c " },
      { t: "text", v: " d" },
    ]);
    expect(parseInlineMd("one line ```npm i```")).toEqual([
      { t: "text", v: "one line " },
      { t: "codeSpan", v: "npm i" },
    ]);
    for (const text of ["``", "a `` b", "` `", "```", "``` ts", "```\n```"]) literal(text);
    expect(parseInlineMd("`a``")).toEqual([{ t: "text", v: "`a``" }]);
  });

  describe("fenced code", () => {
    it("is one piece of code, with the words around it their own", () => {
      expect(parseInlineSource("run\n``` ts x\nconst a = `b`;\n\n**c**\n```\nthen")).toEqual([
        { seg: { t: "text", v: "run\n" }, open: "", close: "" },
        {
          seg: { t: "fence", lang: "ts", v: "const a = `b`;\n\n**c**\n" },
          open: "``` ts x\n",
          close: "```\n",
        },
        { seg: { t: "text", v: "then" }, open: "", close: "" },
      ]);
      // Tildes too; its own mark closes it, at least as long; and nothing before it opens markup into it.
      expect(parseInlineMd("a **b\n~~~~\n~~~\n**\n~~~~")).toEqual([
        { t: "text", v: "a **b\n" },
        { t: "fence", lang: "", v: "~~~\n**\n" },
      ]);
    });

    it("stays code while it is typed: from its first character on, and never an empty piece", () => {
      const text = "see\n```ts\nif [[ -f a ]]; then `b_c_d`\n**e**\n```\nafter";
      const opening = text.indexOf("if ");
      for (let end = 1; end <= text.length; end += 1) {
        const spans = parseInlineSource(text.slice(0, end));
        expect(spans.map(inlineSpanSource).join("")).toBe(text.slice(0, end));
        // Text before the code and after it, one fence between: nothing else, at any length.
        const kinds: string[] = spans.map((span) => span.seg.t);
        const after = end > text.indexOf("after") ? ["text"] : [];
        expect(kinds).toEqual(end <= opening ? ["text"] : ["text", "fence", ...after]);
      }
    });

    it("reads the same lines as code that a document does", () => {
      const line = fc.constantFrom("```", "```ts", "````", "~~~", "  ```", "code", "a `b`", "");
      fc.assert(
        fc.property(fc.array(line, { maxLength: 8 }), (lines) => {
          const text = lines.join("\n");
          const inRow = parseInlineMd(text).flatMap((seg) =>
            seg.t === "fence" ? fenceRead(seg.lang, seg.v) : [],
          );
          const inDocument = parseBlocks(text).flatMap(({ block }) =>
            block.t === "fence" ? fenceRead(block.lang, block.text) : [],
          );
          expect(inRow).toEqual(inDocument);
        }),
        { numRuns: 500 },
      );
    });
  });

  describe("CommonMark flanking", () => {
    it("never opens or closes `_` inside a word", () => {
      literal("a_b_c");
      literal("snake_case_name");
      literal("Review reconcile_claude_direct_routing.py");
      literal("x__y__z");
    });

    it("still emphasises a `_` run at word boundaries", () => {
      expect(parseInlineMd("_em_")).toEqual([{ t: "italic", v: "em" }]);
      expect(parseInlineMd("a _b_ c")).toEqual([
        { t: "text", v: "a " },
        { t: "italic", v: "b" },
        { t: "text", v: " c" },
      ]);
      // The intraword `_` inside is text; the outer pair still closes.
      expect(parseInlineMd("_foo_bar_")).toEqual([{ t: "italic", v: "foo_bar" }]);
      // CommonMark: `__init__.py` is strong "init" — the closing run is followed
      // by punctuation, which does not stop it from closing.
      expect(parseInlineMd("__init__.py")).toEqual([
        { t: "bold", v: "init" },
        { t: "text", v: ".py" },
      ]);
    });

    it("opens a run longer than two on its inner strong delimiter", () => {
      expect(parseInlineMd("***text***")).toEqual([{ t: "bold", v: "text" }]);
      expect(parseInlineMd("****bold****")).toEqual([{ t: "bold", v: "bold" }]);
      expect(parseInlineMd("a ***b*** c")).toEqual([
        { t: "text", v: "a " },
        { t: "bold", v: "b" },
        { t: "text", v: " c" },
      ]);
      // Only one side has the extra mark: it stays text.
      expect(parseInlineMd("***x**")).toEqual([
        { t: "text", v: "*" },
        { t: "bold", v: "x" },
      ]);
      literal("***");
      literal("a *** b");
    });

    it("flanks a long `_` run on its outer boundary, not its inner marks", () => {
      literal("a___b___c");
      literal("x___y");
      literal("__foo___bar");
      expect(parseInlineMd("___foo___")).toEqual([{ t: "bold", v: "foo" }]);
      // A run that cannot close is skipped, and the search goes on to a later
      // valid closer rather than giving up at the first failed one.
      expect(parseInlineMd("__foo___bar__")).toEqual([{ t: "bold", v: "foo___bar" }]);
      expect(parseInlineMd("___foo___bar___")).toEqual([{ t: "bold", v: "foo___bar" }]);
      expect(parseInlineMd("__foo___")).toEqual([
        { t: "bold", v: "foo" },
        { t: "text", v: "_" },
      ]);
    });

    it("lets `*` emphasise inside a word", () => {
      expect(parseInlineMd("un*frig*ly")).toEqual([
        { t: "text", v: "un" },
        { t: "italic", v: "frig" },
        { t: "text", v: "ly" },
      ]);
    });

    it("does not open before, or close after, whitespace", () => {
      literal("2 * 3 * 4");
      literal("a ** b ** c");
    });
  });
});

describe("parseInlineSource", () => {
  const corpus = [
    "",
    "plain",
    "**b** and *i* plus `c`",
    "__b__ _i_ snake_case_name",
    "***both*** and ****four****",
    "***left** only",
    "**right*** only",
    "see [[n.root-a|Ship]] ok [[sys.tag]] [[ spaced | label ]]",
    "[docs](https://ex.test/a_(b)) and [bad](javascript:x)",
    "![shot](assets/a.png) ![x](https://ex.test/a.png) ![v](assets/v.mp4)",
    "unmatched ** and * and ` and [[ and [x](",
    "`**not bold**` then **bold `code`**",
    "line one\nline **two**",
    "`` a`b `` and ``` and ``",
    "see\n```ts\nconst a = `b`;\n```\nthen `c`",
    "~~~\nstill typed\n",
    "```\n```\n",
  ];

  it("rebuilds every text byte for byte from its spans", () => {
    for (const text of corpus) {
      expect(parseInlineSource(text).map(inlineSpanSource).join("")).toBe(text);
    }
  });

  it("keeps the delimiters a segment was written with", () => {
    expect(parseInlineSource("__b__ ***i***")).toEqual([
      { seg: { t: "bold", v: "b" }, open: "__", close: "__" },
      { seg: { t: "text", v: " " }, open: "", close: "" },
      { seg: { t: "bold", v: "i" }, open: "***", close: "***" },
    ]);
    expect(parseInlineSource("[docs](https://ex.test)")).toEqual([
      {
        seg: { t: "link", href: "https://ex.test", label: "docs" },
        open: "[",
        close: "](https://ex.test)",
      },
    ]);
  });

  it("carries an atomic segment's whole token in open", () => {
    expect(parseInlineSource("[[ n.a | L ]]")).toEqual([
      { seg: { t: "ref", id: "n.a", label: "L" }, open: "[[ n.a | L ]]", close: "" },
    ]);
  });

  it("is the one parse parseInlineMd reads", () => {
    const text = "**b** [[n.a|L]]";
    expect(parseInlineMd(text)).toEqual(parseInlineSource(text).map((span) => span.seg));
  });
});
