/**
 * Rich text (DESIGN.md → Outline formats): the tree as a nested `<ul>` for a
 * document, a chat or mail to paste as a list. Write only: no HTML reader
 * runs in the isomorphic domain. Emphasis and code are the elements the
 * editor draws them as (`FORMATTED`); a safe absolute link is a link;
 * media and any other link are their words, since an asset path or a page
 * route means nothing outside kb; a reference is written in its form.
 */
import { inlineHtml, escaped } from "@kb/outline-paste";
import type { OutlineItem, WriteOptions } from "@kb/outline-paste";

function itemHtml(item: OutlineItem, options: WriteOptions): string {
  const tags = item.tags.map((tag) => ` #${escaped(tag)}`).join("");
  const fields = item.fields.map(
    (field) =>
      `<li><em>${escaped(field.name)}</em>: ${field.values
        .map((value) => inlineHtml(value.raw, options))
        .join(", ")}</li>`,
  );
  const children = item.children.map((child) => itemHtml(child, options));
  const under = [...fields, ...children];
  return `<li>${inlineHtml(item.text, options)}${tags}${under.length === 0 ? "" : `<ul>${under.join("")}</ul>`}</li>`;
}

/** The tree as one nested list. */
export function writeHtml(items: readonly OutlineItem[], options: WriteOptions): string {
  return `<ul>${items.map((item) => itemHtml(item, options)).join("")}</ul>`;
}
