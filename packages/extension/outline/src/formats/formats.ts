/**
 * The outline formats (DESIGN.md → Outline formats): each one codec over the
 * one interchange tree, stated as data. `node.addTree` reads through a
 * format's `read`, `node.export` writes through its `write`, and the page's
 * paste, copy and Copy as… use the same rows. A format with no reader has
 * no `read`.
 */
import { writeHtml } from "./html.ts";
import { readJson, writeJson } from "./json.ts";
import { LOOSE, PLAIN, STRICT, parseOutline } from "./grammar.ts";
import type { NamesSomething, OutlineParse, TextFormat } from "@kb/outline-paste";
import { writeGrammar, writePlain } from "./write.ts";

const readLoose = (source: string, names?: NamesSomething): OutlineParse =>
  parseOutline(source, LOOSE, names);

/**
 * Two or more list items, and nothing but list items and blank lines, after
 * an optional `%%tana%%` line: what the outline claims of a paste.
 */
const PASTED_LIST =
  String.raw`^(?=(?:[\s\S]*?(?:^|\n)[ \t]*[-*+](?:[ \t]|\r?\n|$)){2})` +
  String.raw`(?:%%tana%%[ \t]*(?:\r?\n|$))?` +
  String.raw`(?:[ \t]*(?:[-*+](?:[ \t][^\r\n]*)?)?[ \t]*(?:\r?\n|$))+$`;

export const OUTLINE_FORMATS: readonly TextFormat[] = [
  {
    id: "md",
    readOrder: -1,
    pastePattern: PASTED_LIST,
    readHint:
      "Markdown, read as Tana Paste loosened: * and + bullets, and unbulleted lines under an item as its property lines or further text",
    writeHint: "Markdown",
    label: "Markdown",
    mediaType: "text/markdown",
    read: readLoose,
    write: (items, options) =>
      writeGrammar(items, { documents: "verbatim", fields: "items", breaks: "lines" }, options),
  },
  {
    id: "plain",
    readHint: "each line an item, nested by indent, nothing in it a tag or a field",
    writeHint: "indented text",
    label: "Plain text",
    mediaType: "text/plain",
    read: (source) => parseOutline(source, PLAIN),
    write: writePlain,
  },
  {
    id: "html",
    writeHint: "rich text, a nested list",
    label: "Rich text",
    mediaType: "text/html",
    write: writeHtml,
  },
  {
    id: "tana",
    readOrder: -2,
    grammar:
      "nested `- ` items (indent nests), `#tag` / `#[[multi word tag]]`, `field:: value` " +
      "(or `field::` with nested `- value` items for several values), and `[[ref]]` / " +
      "`[[id|label]]` naming a node id or another item of the same outline by its text.",
    readHint: "Tana Paste",
    writeHint: "Tana Paste",
    label: "Tana Paste",
    mediaType: "text/plain",
    read: (source, names) => parseOutline(source, STRICT, names),
    write: (items, options) =>
      writeGrammar(
        items,
        { header: "%%tana%%", documents: "items", fields: "items", breaks: "space" },
        options,
      ),
  },
  {
    id: "logseq",
    readOrder: -1,
    readHint: "as md",
    label: "Logseq",
    mediaType: "text/markdown",
    read: readLoose,
    write: (items, options) =>
      writeGrammar(items, { documents: "items", fields: "properties", breaks: "lines" }, options),
  },
  {
    id: "json",
    readHint: "the tree node.export writes",
    label: "JSON",
    mediaType: "application/json",
    read: readJson,
    write: writeJson,
  },
];
