/**
 * The block grammar of a markdown document (`block.ts`): what each block
 * reads as, that what it does not read falls through as text, and that
 * every top-level block names the source it was read from.
 */
import { describe, expect, it } from "bun:test";
import fc from "fast-check";
import {
  DOCUMENT_TITLE_MAX,
  documentTitle,
  parseBlocks,
  tableCells,
  type Block,
} from "../src/block.ts";

/** Characters as a reader counts them. */
const graphemesOf = (text: string): string[] =>
  Array.from(
    new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text),
    (p) => p.segment,
  );

const blocks = (text: string): Block[] => parseBlocks(text).map((sourced) => sourced.block);
const para = (text: string): Block => ({ t: "paragraph", text });

/** The sample a lesson README is written as: every block kind a document uses. */
const LESSON = [
  "# TypeScript Casting & Type Assertions Deep Dive",
  "",
  "An exhaustive guide exploring how type assertions work, why double casting (`as unknown as T`) is dangerous.",
  "",
  "---",
  "",
  "## 1. Casting vs. Type Assertion",
  "",
  "In languages such as C#, Java, C++, or Rust, **type casting** performs a runtime conversion:",
  "- `(int)3.14` in C# truncates the float.",
  "- `dynamic_cast<T*>` in C++ inspects RTTI tables.",
  "",
  "```ts",
  "// 🔒 COMPILE-TIME: 'as' tells the compiler to treat 'val' as 'User'",
  "const user = val as User;",
  "```",
  "",
  "| TypeScript Source Code | Emitted JavaScript Code |",
  "| :--- | :--- |",
  "| `const user = rawData as User;` | `const user = rawData;` |",
  "",
  "```",
  "┌──────────────────────────────┐",
  "│  rawData ──[ as User ]──►    │",
  "└──────────────────────────────┘",
  "```",
  "",
  "> Note: see [narrowing](../narrowing/README.md) and [the handbook](https://www.typescriptlang.org/docs/handbook/2/narrowing.html).",
  "",
].join("\n");

describe("parseBlocks", () => {
  it("reads the lesson sample as its blocks", () => {
    expect(blocks(LESSON)).toEqual([
      { t: "heading", level: 1, text: "TypeScript Casting & Type Assertions Deep Dive" },
      para(
        "An exhaustive guide exploring how type assertions work, why double casting (`as unknown as T`) is dangerous.",
      ),
      { t: "rule" },
      { t: "heading", level: 2, text: "1. Casting vs. Type Assertion" },
      para(
        "In languages such as C#, Java, C++, or Rust, **type casting** performs a runtime conversion:",
      ),
      {
        t: "list",
        ordered: false,
        start: 1,
        tight: true,
        items: [
          [para("`(int)3.14` in C# truncates the float.")],
          [para("`dynamic_cast<T*>` in C++ inspects RTTI tables.")],
        ],
      },
      {
        t: "fence",
        lang: "ts",
        text: "// 🔒 COMPILE-TIME: 'as' tells the compiler to treat 'val' as 'User'\nconst user = val as User;",
      },
      {
        t: "table",
        align: ["left", "left"],
        head: ["TypeScript Source Code", "Emitted JavaScript Code"],
        rows: [["`const user = rawData as User;`", "`const user = rawData;`"]],
      },
      {
        t: "fence",
        lang: "",
        text: [
          "┌──────────────────────────────┐",
          "│  rawData ──[ as User ]──►    │",
          "└──────────────────────────────┘",
        ].join("\n"),
      },
      {
        t: "quote",
        blocks: [
          para(
            "Note: see [narrowing](../narrowing/README.md) and [the handbook](https://www.typescriptlang.org/docs/handbook/2/narrowing.html).",
          ),
        ],
      },
    ]);
  });

  it("names the source each top-level block was read from", () => {
    for (const { block, from, to } of parseBlocks(LESSON)) {
      const source = LESSON.slice(from, to);
      if (block.t === "heading") expect(source).toStartWith("#");
      if (block.t === "fence") expect(source).toStartWith("```");
      if (block.t === "table") expect(source).toStartWith("|");
      if (block.t === "quote") expect(source).toStartWith(">");
    }
    const first = parseBlocks(LESSON)[0];
    expect(LESSON.slice(first?.from, first?.to)).toBe(
      "# TypeScript Casting & Type Assertions Deep Dive",
    );
  });

  it("reads headings by their # run, a closing run dropped", () => {
    expect(blocks("### Three ###")).toEqual([{ t: "heading", level: 3, text: "Three" }]);
    expect(blocks("#")).toEqual([{ t: "heading", level: 1, text: "" }]);
    // No space after the run, or seven marks: text.
    expect(blocks("#hashtag")).toEqual([para("#hashtag")]);
    expect(blocks("####### seven")).toEqual([para("####### seven")]);
    expect(blocks("# C# is fine")).toEqual([{ t: "heading", level: 1, text: "C# is fine" }]);
  });

  it("joins a paragraph's lines and ends it at a block that interrupts it", () => {
    expect(blocks("one\ntwo\n# three")).toEqual([
      para("one\ntwo"),
      { t: "heading", level: 1, text: "three" },
    ]);
    // An ordered item interrupts only from 1, so a wrapped year stays text.
    expect(blocks("since\n2024. it")).toEqual([para("since\n2024. it")]);
  });

  it("keeps a fence's code verbatim and runs an unclosed one to the end", () => {
    expect(blocks("~~~bash extra\n# not a heading\n  [[ -f x ]]\n~~~")).toEqual([
      { t: "fence", lang: "bash", text: "# not a heading\n  [[ -f x ]]" },
    ]);
    expect(blocks("```\nopen\n\nstill code")).toEqual([
      { t: "fence", lang: "", text: "open\n\nstill code" },
    ]);
    // A fence closes only on its own mark, at least as long.
    expect(blocks("````\n```\n````")).toEqual([{ t: "fence", lang: "", text: "```" }]);
  });

  it("nests lists by indent and tells tight from loose", () => {
    expect(blocks("1. one\n   - a\n   - b\n2. two")).toEqual([
      {
        t: "list",
        ordered: true,
        start: 1,
        tight: true,
        items: [
          [
            para("one"),
            {
              t: "list",
              ordered: false,
              start: 1,
              tight: true,
              items: [[para("a")], [para("b")]],
            },
          ],
          [para("two")],
        ],
      },
    ]);
    expect(blocks("- a\n\n- b")).toEqual([
      { t: "list", ordered: false, start: 1, tight: false, items: [[para("a")], [para("b")]] },
    ]);
    expect(blocks("3) c")).toEqual([
      { t: "list", ordered: true, start: 3, tight: true, items: [[para("c")]] },
    ]);
  });

  it("starts a new list when the marker changes", () => {
    expect(blocks("- a\n* b")).toEqual([
      { t: "list", ordered: false, start: 1, tight: true, items: [[para("a")]] },
      { t: "list", ordered: false, start: 1, tight: true, items: [[para("b")]] },
    ]);
  });

  it("reads a rule before a list, so `- - -` and `***` are rules", () => {
    expect(blocks("- - -\n***\n___")).toEqual([{ t: "rule" }, { t: "rule" }, { t: "rule" }]);
  });

  it("reads quotes recursively, with lazy lines", () => {
    expect(blocks("> # Title\n> body\nlazy\n\nafter")).toEqual([
      {
        t: "quote",
        blocks: [{ t: "heading", level: 1, text: "Title" }, para("body\nlazy")],
      },
      para("after"),
    ]);
  });

  it("reads a table only under a matching delimiter row", () => {
    expect(blocks("a | b\n--: | :-:\n1 | 2 | 3\n4")).toEqual([
      {
        t: "table",
        align: ["right", "center"],
        head: ["a", "b"],
        rows: [
          ["1", "2"],
          ["4", ""],
        ],
      },
    ]);
    expect(blocks("| a | b |\n| --- |")).toEqual([para("| a | b |\n| --- |")]);
  });

  it("splits cells on unescaped pipes only", () => {
    expect(tableCells("| `a\\|b` | c |")).toEqual(["`a|b`", "c"]);
    expect(tableCells("x|y")).toEqual(["x", "y"]);
  });

  it("leaves raw HTML and what it does not read as paragraph text", () => {
    expect(blocks("<script>alert(1)</script>")).toEqual([para("<script>alert(1)</script>")]);
    expect(blocks("Title\n===")).toEqual([para("Title\n===")]);
    expect(blocks("    indented")).toEqual([para("indented")]);
  });

  it("reads a CRLF document as its LF twin, ranges in the source as written", () => {
    const crlf = "# A\r\n\r\ntext\r\n";
    expect(blocks(crlf)).toEqual(blocks("# A\n\ntext\n"));
    const [head] = parseBlocks(crlf);
    expect(crlf.slice(head?.from, head?.to)).toBe("# A\r");
  });

  it("reads an empty document as no blocks", () => {
    expect(blocks("")).toEqual([]);
    expect(blocks("\n \n\t\n")).toEqual([]);
  });
});

describe("parseBlocks over any text", () => {
  /** Lines built from the marks the grammar reads, so the cases reach every recogniser. */
  const markdownish = fc
    .array(
      fc.constantFrom(
        "# h",
        "- a",
        "1. b",
        "  - c",
        "> q",
        "```",
        "~~~",
        "| x | y |",
        "| --- | :-: |",
        "---",
        "",
        "   ",
        "text",
        "\tcode",
        "\r",
      ),
      { maxLength: 30 },
    )
    .map((lines) => lines.join("\n"));

  it("reads every text, its top-level ranges in order inside the source", () => {
    fc.assert(
      fc.property(fc.oneof(fc.string(), markdownish), (text) => {
        let last = 0;
        for (const { from, to } of parseBlocks(text)) {
          expect(from).toBeGreaterThanOrEqual(last);
          expect(to).toBeGreaterThanOrEqual(from);
          expect(to).toBeLessThanOrEqual(text.length);
          last = to;
        }
      }),
      { numRuns: 500 },
    );
  });
});

describe("frontmatter", () => {
  it("reads a leading --- block as metadata, verbatim, and only at the start", () => {
    const doc = "---\ntitle: x # c\ntags: [a]\n---\n# Body";
    expect(blocks(doc)).toEqual([
      { t: "frontmatter", source: "title: x # c\ntags: [a]" },
      { t: "heading", level: 1, text: "Body" },
    ]);
    expect(doc.slice(parseBlocks(doc)[0]?.from, parseBlocks(doc)[0]?.to)).toBe(
      "---\ntitle: x # c\ntags: [a]\n---",
    );
    expect(blocks("text\n\n---\na: b\n---")[1]).toEqual({ t: "rule" });
    // Unclosed, a leading --- is a rule.
    expect(blocks("---\nno close")[0]).toEqual({ t: "rule" });
  });
});

describe("documentTitle", () => {
  it("is the first heading's text, its marks dropped", () => {
    expect(documentTitle(LESSON)).toBe("TypeScript Casting & Type Assertions Deep Dive");
    expect(documentTitle("\n\n## Two ##\nbody")).toBe("Two");
  });

  it("skips frontmatter and rules, so a frontmatter document is not titled ---", () => {
    expect(documentTitle("---\ntitle: meta\n---\n\n---\n\n# Real")).toBe("Real");
  });

  it("takes a paragraph's first line, which is the line above a setext underline", () => {
    expect(documentTitle("Title\n===\nbody")).toBe("Title");
    expect(documentTitle("Title\n---\nbody")).toBe("Title");
    expect(documentTitle("first line\nsecond line")).toBe("first line");
  });

  it("reads into quotes, lists and code, keeping inline markup", () => {
    expect(documentTitle("> **Note** here")).toBe("**Note** here");
    expect(documentTitle("- [[n.x|X]] item")).toBe("[[n.x|X]] item");
    expect(documentTitle("```sh\n\n#!/bin/sh\n```")).toBe("#!/bin/sh");
  });

  it("cuts a long title at a word, with an ellipsis", () => {
    const long = `# ${"word ".repeat(60)}`;
    const title = documentTitle(long);
    expect(graphemesOf(title).length).toBeLessThanOrEqual(DOCUMENT_TITLE_MAX);
    expect(title).toEndWith("word…");
    const unbroken = "x".repeat(300);
    // An emoji is one character, never cut in half.
    expect(documentTitle("🔒".repeat(200))).toBe(`${"🔒".repeat(DOCUMENT_TITLE_MAX - 1)}…`);
    expect(graphemesOf(documentTitle(unbroken)).length).toBe(DOCUMENT_TITLE_MAX);
  });

  it("is empty for a document with no words", () => {
    expect(documentTitle("")).toBe("");
    expect(documentTitle("---\na: b\n---\n\n***\n")).toBe("");
  });
});
