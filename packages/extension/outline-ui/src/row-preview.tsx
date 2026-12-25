/**
 * A row's preview (DESIGN-UI.md → Opening a node → a row's display options): the
 * view the node's tag opens it in, drawn small under the row, when the
 * node's preview display option is on (`RowOpening.shown`). Its box is the
 * view key's kind of preview (`ViewKey.preview`): a still picture is one
 * button that opens the node in the view; a live one is a region of the
 * view's own controls, which act in place, so the tag's "Open in …" opens
 * the node instead, and focus entering it takes the keyboard from the
 * outline (`releaseOutlineKeyboard`).
 *
 * It is cheap: a still one stands in a box of its family's `preview height`,
 * so a long outline never shifts, and a live one stands as tall and as wide
 * as its controls draw, with no edge or ground of its own, so it never
 * scrolls inside itself and a one-line view is one line; either mounts only
 * once on screen, so it pays for no preview it never shows.
 */
import { useEffect, useState } from "react";
import { Result } from "effect";
import type { NodeId } from "@kb/model";
import { ignoreReport, paramsFromProps } from "@kb/views";
import { indentStyle, OutlineLine, usePane, ViewSlot, useRowTab } from "@kb/ui-sdk";
import { releaseOutlineKeyboard } from "./outline.store";
import { openIn, type RowOpening } from "./row-opening";

/**
 * Whether the element given to the returned ref has come near the viewport;
 * once it has, it stays true. The element is state, so one that mounts after
 * its component (a preview opened later) is observed when it does.
 */
function useSeen(): readonly [(el: HTMLElement | null) => void, boolean] {
  const [el, setEl] = useState<HTMLElement | null>(null);
  // Where nothing can tell (no IntersectionObserver), everything counts as seen.
  const [seen, setSeen] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (seen || el === null) return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setSeen(true);
      },
      { rootMargin: "200px 0px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [el, seen]);
  return [setEl, seen];
}

/**
 * The preview under the row, when it is on: the opening's view at placement
 * `preview`, mounted once on screen. A still preview is a box of its
 * family's height, with its edge, pressed, or Enter or Space on it, to open
 * the node in that view; a live one is the view's to press, in a box as
 * tall and as wide as its controls (at most the column's width) that draws
 * nothing itself, so every control is in view without scrolling.
 */
export function RowPreview({
  nodeId,
  opening,
  depth,
}: {
  readonly nodeId: NodeId;
  readonly opening: RowOpening;
  readonly depth: number;
}) {
  const pane = usePane();
  const tab = useRowTab();
  const [box, seen] = useSeen();
  if (!opening.shown.preview) return null;
  const params = paramsFromProps(opening.key, {}, nodeId, ignoreReport);
  if (Result.isFailure(params)) return null;
  const open = () => openIn(pane, nodeId, opening.key);
  const slot = seen ? (
    <ViewSlot
      view={opening.key}
      params={params.success}
      placement="preview"
      subject={nodeId}
      fallback={<span className="sr-only">No preview</span>}
    />
  ) : null;
  const attributes = {
    "data-row-preview": nodeId,
    "data-preview-kind": opening.key.preview ?? undefined,
  };
  // A live preview is a line of the outline under the row: its words start
  // on the child's text column (DESIGN-UI.md → Outline layout). A still one
  // is a box, which starts where a child row's box does.
  if (opening.key.preview === "live") {
    return (
      <OutlineLine
        {...attributes}
        depth={depth + 1}
        className="pr-2 pb-1"
        text={
          <div
            ref={box}
            role="group"
            aria-label={`${opening.label} preview`}
            className="relative w-fit max-w-full"
            onFocus={() => releaseOutlineKeyboard(nodeId)}
          >
            {slot}
          </div>
        }
      />
    );
  }
  return (
    <div {...attributes} className="pr-2 pb-1" style={indentStyle(depth + 1)}>
      <div
        ref={box}
        role="button"
        tabIndex={tab}
        aria-label={`Open in ${opening.label}`}
        title={`Open in ${opening.label}`}
        className="relative w-full cursor-pointer overflow-hidden rounded-md border border-border bg-foreground/[0.02] outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
        style={{ height: opening.settings.height }}
        onClick={open}
        onKeyDown={(e) => {
          if (e.key !== "Enter" && e.key !== " ") return;
          e.preventDefault();
          open();
        }}
      >
        {slot}
      </div>
    </div>
  );
}
