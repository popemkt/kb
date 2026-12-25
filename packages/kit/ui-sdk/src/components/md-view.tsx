import { createElement, memo, useMemo, type ReactNode } from "react";
import { cn } from "../lib/cn";
import { routePointerClick, type Follow } from "../lib/follow";
import { inlineNodes, type MdNode, type RefLook } from "../lib/md-edit";
import { KB_TEXT_CLASS } from "../lib/md-inline";
import { DOCUMENT_CLASSES, documentNodes } from "../lib/md-blocks";

/** DOM attribute names whose React prop is spelled differently. */
const REACT_PROP: Readonly<Record<string, string>> = {
  class: "className",
  contenteditable: "contentEditable",
};

function toReact(node: MdNode, key: number): ReactNode {
  if (typeof node === "string") return node;
  const props: Record<string, unknown> = { key };
  for (const [name, value] of Object.entries(node.attrs)) {
    props[REACT_PROP[name] ?? name] = name === "controls" ? true : value;
  }
  // Set through the style object, as the DOM build sets them one by one.
  if (node.vars !== undefined) props["style"] = node.vars;
  if ("contenteditable" in node.attrs) props["suppressContentEditableWarning"] = true;
  const children = node.children.map(toReact);
  return createElement(node.tag, props, ...children);
}

/**
 * `text`'s inline markdown as React elements — the element tree
 * `renderInlineMarkdown` builds as DOM (`inlineNodes`), with the markup
 * present and hidden. Clicks are the surface's: see `routePointerClick`.
 */
export const InlineMarkdown = memo(function InlineMarkdown({
  text,
  refs,
}: {
  text: string;
  /** How a reference reads (`RefLook`); the surface reads the graph. */
  refs: RefLook;
}) {
  const nodes = useMemo(() => inlineNodes(text, refs), [text, refs]);
  return <>{nodes.map(toReact)}</>;
});

interface MdViewProps {
  text: string;
  /** Plain words after the text, on its last line and muted: they are the surface's, not the node's. */
  aside?: string | undefined;
  className?: string;
  clamp?: boolean;
  /**
   * What following an inline `[[id]]` reference does. A primitive does not
   * decide navigation, so the surface passes it — `useFollow` is the one
   * handler every caller uses.
   */
  onFollow: Follow;
  /** How a reference reads (`RefLook`), for the same reason. */
  refs: RefLook;
}

/** Read-only inline markdown: inked refs, marked links, tinted code, media. */
export const MdView = memo(function MdView({
  text,
  aside,
  className,
  clamp,
  onFollow,
  refs,
}: MdViewProps) {
  if (!text) {
    return (
      <div
        className={cn(
          KB_TEXT_CLASS,
          clamp === true ? "kb-text-clamp" : "kb-text-row",
          className,
          "text-foreground/25",
        )}
        role="presentation"
      >
        {"​"}
      </div>
    );
  }

  return (
    <div
      className={cn(
        KB_TEXT_CLASS,
        clamp === true ? "kb-text-clamp" : "kb-text-row",
        "kb-md-view flex-1 outline-none",
        className,
      )}
      role="presentation"
      onClick={(e) => {
        routePointerClick(e, onFollow);
      }}
    >
      <InlineMarkdown text={text} refs={refs} />
      {aside === undefined ? null : (
        <span
          className="ml-2 inline-block max-w-[24ch] truncate align-bottom text-foreground/40"
          title={aside}
          data-aside="true"
        >
          {aside}
        </span>
      )}
    </div>
  );
});

/**
 * A markdown document, read (DESIGN.md → Data model → tag behaviours,
 * document): its blocks drawn by `documentNodes`, its references and links
 * followed as everywhere (`routePointerClick`). Read-only: the surface that
 * shows it decides what editing it is, and edits the text as written.
 */
export const MdDocument = memo(function MdDocument({
  text,
  className,
  onFollow,
  refs,
}: {
  text: string;
  className?: string;
  onFollow: Follow;
  refs: RefLook;
}) {
  const nodes = useMemo(() => documentNodes(text, refs), [text, refs]);
  return (
    <div
      className={cn(KB_TEXT_CLASS, DOCUMENT_CLASSES.doc, className)}
      data-md-document="true"
      onClick={(e) => {
        routePointerClick(e, onFollow);
      }}
    >
      {nodes.map(toReact)}
    </div>
  );
});
