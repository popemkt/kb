/**
 * A markdown document's element tree (DESIGN.md → Data model → tag
 * behaviours, document): `@kb/model`'s block grammar drawn as {@link MdNode}s,
 * each block's words drawn by the inline tree node text uses
 * (`inlineNodes`), so a reference, a link, code and media read in a
 * document as they do in a row.
 *
 * It only draws. Nothing here writes the text, and nothing is drawn from
 * anything but the elements below: no raw HTML, no `innerHTML`. A link is
 * an anchor only when `isSafeHref` passes it, which the inline grammar
 * already holds it to.
 */
import { parseBlocks, type Block, type BlockAlign } from "@kb/model";
import { inlineNodes, type MdNode, type RefLook } from "./md-edit";

/**
 * The classes a document is drawn with (`tokens.css`, the role layer).
 * Exported so a test names what it reads, not a string it guesses.
 */
export const DOCUMENT_CLASSES = {
  doc: "kb-md-doc",
  fence: "kb-md-pre",
  table: "kb-md-table",
  front: "kb-md-front",
} as const;

/** The attribute a top-level block carries: the source offset it was read from. */
export const MD_FROM_ATTR = "data-md-from";

function el(tag: string, attrs: Readonly<Record<string, string>>, children: MdNode[]): MdNode {
  return { tag, attrs, children };
}

const HEADINGS = ["h1", "h2", "h3", "h4", "h5", "h6"] as const;

/** A table cell's alignment, read by the stylesheet (`[data-align]`). */
const alignAttrs = (align: BlockAlign | undefined): Record<string, string> =>
  align === null || align === undefined ? {} : { "data-align": align };

function tableNode(block: Extract<Block, { t: "table" }>, refs: RefLook): MdNode {
  const cells = (row: readonly string[], tag: "th" | "td") =>
    row.map((cell, at) => el(tag, alignAttrs(block.align[at]), inlineNodes(cell, refs)));
  return el("div", { class: DOCUMENT_CLASSES.table }, [
    el("table", {}, [
      el("thead", {}, [el("tr", {}, cells(block.head, "th"))]),
      el(
        "tbody",
        {},
        block.rows.map((row) => el("tr", {}, cells(row, "td"))),
      ),
    ]),
  ]);
}

function listNode(block: Extract<Block, { t: "list" }>, refs: RefLook): MdNode {
  const attrs: Record<string, string> =
    block.ordered && block.start !== 1 ? { start: String(block.start) } : {};
  // A tight list's paragraphs are its items' lines, not paragraphs apart.
  const item = (blocks: readonly Block[]) =>
    el(
      "li",
      {},
      blocks.flatMap((child) =>
        block.tight && child.t === "paragraph"
          ? inlineNodes(child.text, refs)
          : [blockNode(child, refs)],
      ),
    );
  return el(block.ordered ? "ol" : "ul", attrs, block.items.map(item));
}

/** One block's elements. */
function blockNode(block: Block, refs: RefLook): MdNode {
  switch (block.t) {
    case "heading":
      return el(HEADINGS[block.level - 1] ?? "h6", {}, inlineNodes(block.text, refs));
    case "paragraph":
      return el("p", {}, inlineNodes(block.text, refs));
    case "fence":
      // Verbatim and monospace; kb has no highlighter, so the language is named, not coloured.
      return el(
        "pre",
        {
          class: DOCUMENT_CLASSES.fence,
          ...(block.lang === "" ? {} : { "data-lang": block.lang }),
        },
        [block.text],
      );
    case "quote":
      return el(
        "blockquote",
        {},
        block.blocks.map((child) => blockNode(child, refs)),
      );
    case "list":
      return listNode(block, refs);
    case "rule":
      return el("hr", {}, []);
    case "table":
      return tableNode(block, refs);
    case "frontmatter":
      // Metadata, folded and muted: there to read, never what the page leads with.
      return el("details", { class: DOCUMENT_CLASSES.front }, [
        el("summary", {}, ["Frontmatter"]),
        el("pre", {}, [block.source]),
      ]);
    default: {
      const unhandled: never = block;
      throw new Error(`unhandled block: ${JSON.stringify(unhandled)}`);
    }
  }
}

/**
 * `text` drawn as a document: one element per top-level block, each
 * carrying the source offset it was read from ({@link MD_FROM_ATTR}), so a
 * click can open the source where the reader was.
 */
export function documentNodes(text: string, refs: RefLook): MdNode[] {
  return parseBlocks(text).map(({ block, from }) => {
    const node = blockNode(block, refs);
    return typeof node === "string"
      ? node
      : { ...node, attrs: { ...node.attrs, [MD_FROM_ATTR]: String(from) } };
  });
}
