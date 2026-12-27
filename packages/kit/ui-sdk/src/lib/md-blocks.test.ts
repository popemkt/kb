/**
 * A markdown document drawn (`md-blocks.ts`, `MdDocument`): every block
 * kind as its element, the inline tree inside each, and nothing drawn that
 * the grammar did not read — no raw HTML, no unsafe link.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
import { Window } from "happy-dom";
import { MdDocument } from "../components/md-view";
import { documentNodes, MD_FROM_ATTR } from "./md-blocks";
import type { RefLook } from "./md-edit";

const PLAIN_INK: RefLook = {
  read: ({ id, label }) => ({ name: label ?? id, state: "live" }),
  ink: () => null,
};

const LESSON = [
  "# TypeScript Casting & Type Assertions Deep Dive",
  "",
  "An exhaustive guide exploring why double casting (`as unknown as T`) is dangerous.",
  "",
  "---",
  "",
  "## 1. Casting vs. Type Assertion",
  "",
  "In languages such as C#, **type casting** performs a runtime conversion:",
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

let document: Document;

beforeAll(() => {
  document = new Window().document as unknown as Document;
});

/** `text` drawn, parsed back into a DOM to be read. */
function drawn(text: string): HTMLElement {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(
    createElement(MdDocument, { text, onFollow: () => undefined, refs: PLAIN_INK }),
  );
  const root = host.firstElementChild;
  if (root === null) throw new Error("nothing drawn");
  return root as HTMLElement;
}

describe("MdDocument", () => {
  it("draws the lesson sample as its blocks", () => {
    const doc = drawn(LESSON);
    const tags = [...doc.children].map((child) => child.tagName.toLowerCase());
    expect(tags).toEqual(["h1", "p", "hr", "h2", "p", "ul", "pre", "div", "pre", "blockquote"]);
    expect(doc.querySelector("h1")?.textContent).toBe(
      "TypeScript Casting & Type Assertions Deep Dive",
    );
    // Inline markup inside a block is the inline tree: code, bold.
    expect(doc.querySelector("p code")?.textContent).toBe("as unknown as T");
    expect(doc.querySelector("p strong")?.textContent).toBe("type casting");
    // A tight list's items hold their lines, not paragraphs.
    expect(doc.querySelectorAll("ul > li")).toHaveLength(2);
    expect(doc.querySelector("ul > li > p")).toBeNull();
    expect(doc.querySelector("ul > li code")?.textContent).toBe("(int)3.14");
  });

  it("keeps fenced code verbatim, named by its language", () => {
    const [ts, diagram] = drawn(LESSON).querySelectorAll("pre");
    expect(ts?.getAttribute("data-lang")).toBe("ts");
    expect(ts?.textContent).toBe(
      "// 🔒 COMPILE-TIME: 'as' tells the compiler to treat 'val' as 'User'\nconst user = val as User;",
    );
    expect(diagram?.hasAttribute("data-lang")).toBe(false);
    expect(diagram?.textContent).toBe(
      "┌──────────────────────────────┐\n│  rawData ──[ as User ]──►    │\n└──────────────────────────────┘",
    );
    // A `[[` inside code is code, never a reference pill.
    expect(diagram?.querySelector("[data-kb-ref-id]")).toBeNull();
  });

  it("draws a table with its header and alignment", () => {
    const table = drawn(LESSON).querySelector("table");
    expect([...(table?.querySelectorAll("th") ?? [])].map((th) => th.textContent)).toEqual([
      "TypeScript Source Code",
      "Emitted JavaScript Code",
    ]);
    expect(table?.querySelector("th")?.getAttribute("data-align")).toBe("left");
    expect(table?.querySelector("td code")?.textContent).toBe("const user = rawData as User;");
  });

  it("links what the inline grammar links, and nothing else", () => {
    const quote = drawn(LESSON).querySelector("blockquote");
    expect([...(quote?.querySelectorAll("a") ?? [])].map((a) => a.getAttribute("href"))).toEqual([
      "../narrowing/README.md",
      "https://www.typescriptlang.org/docs/handbook/2/narrowing.html",
    ]);
    const unsafe = drawn("[run](javascript:alert(1)) and [data](data:text/html,x)");
    expect(unsafe.querySelector("a")).toBeNull();
    expect(unsafe.textContent).toContain("javascript:alert(1)");
  });

  it("draws an image only from the store's own assets", () => {
    const own = drawn("# T\n\n![diagram](assets/ab/diagram.png)");
    expect(own.querySelectorAll("img")).toHaveLength(1);
    expect(own.querySelector("img")?.getAttribute("alt")).toBe("diagram");
    const remote = drawn("![x](https://example.com/x.png)\n\n![y](javascript:alert(1))");
    expect(remote.querySelector("img")).toBeNull();
    const hrefs = [...remote.querySelectorAll("a")].map((a) => a.getAttribute("href") ?? "");
    expect(hrefs.filter((href) => href.startsWith("javascript"))).toEqual([]);
  });

  it("never draws raw HTML", () => {
    const doc = drawn('<script>alert(1)</script>\n\n<img src=x onerror="alert(1)">');
    expect(doc.querySelector("script")).toBeNull();
    expect(doc.querySelector("img")).toBeNull();
    expect(doc.textContent).toContain("<script>alert(1)</script>");
  });

  it("folds frontmatter as metadata and draws headings, quotes, nested lists", () => {
    const doc = drawn("---\ntitle: x\n---\n### Three\n\n> # Inner\n\n1. a\n   - b\n2. c");
    const front = doc.querySelector("details");
    expect(front?.hasAttribute("open")).toBe(false);
    expect(front?.querySelector("pre")?.textContent).toBe("title: x");
    expect(doc.querySelector("h3")?.textContent).toBe("Three");
    expect(doc.querySelector("blockquote h1")?.textContent).toBe("Inner");
    expect(doc.querySelector("ol > li > ul > li")?.textContent).toBe("b");
  });

  it("numbers an ordered list from its first item", () => {
    expect(drawn("3. c\n4. d").querySelector("ol")?.getAttribute("start")).toBe("3");
    expect(drawn("1. a").querySelector("ol")?.hasAttribute("start")).toBe(false);
  });
});

describe("documentNodes", () => {
  it("marks each top-level block with the source offset it was read from", () => {
    const text = "# A\n\npara\n\n- x";
    const offsets = documentNodes(text, PLAIN_INK).map((node) =>
      typeof node === "string" ? null : Number(node.attrs[MD_FROM_ATTR]),
    );
    expect(offsets).toEqual([0, text.indexOf("para"), text.indexOf("- x")]);
  });
});
