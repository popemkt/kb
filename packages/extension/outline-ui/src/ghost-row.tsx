/**
 * The outline's ghost row (DESIGN-UI.md → Outline layout, "A ghost row is
 * an add row"): the place a row is about to be, drawn as one. Its ghost
 * glyph is in the glyph column and its placeholder on the text column,
 * always together, and it is one row tall. It is the only add affordance an
 * outline list draws: under a page's rows, under an open row that has no
 * rows yet, and under a query's results.
 */
import type { HTMLAttributes } from "react";
import { PlusIcon } from "@phosphor-icons/react";
import { cn, OutlineLine, useRowTab } from "@kb/ui-sdk";
import { useRowPart } from "./row-rest";

/** What every ghost row says: the row it adds is a node like any other. */
const PLACEHOLDER = "New node";

interface GhostRowProps extends Omit<HTMLAttributes<HTMLDivElement>, "children" | "onClick"> {
  readonly depth: number;
  /** Add the row. */
  readonly onAdd: () => void;
  /**
   * Drawn at rest, faint: a page's own, and the first row's place in an empty
   * query. Every other ghost row shows while it is hovered or focused, and
   * holds its line either way, so showing it moves nothing.
   */
  readonly atRest?: boolean;
  /** What the row adds, for a screen reader and the tooltip. */
  readonly label: string;
}

const AT_REST = "text-faint-foreground group-hover/ghost:text-foreground/70";
const ON_HOVER =
  // oxlint-disable-next-line design-tokens/no-raw-reveal -- the press is the row's, which takes it with its words hidden or shown
  "text-foreground/30 opacity-0 group-hover/ghost:opacity-100 group-focus-visible/ghost:opacity-100";

export function GhostRow({
  depth,
  onAdd,
  atRest = false,
  label,
  className,
  ...rest
}: GhostRowProps) {
  const tab = useRowTab();
  const ink = atRest ? AT_REST : ON_HOVER;
  return (
    <OutlineLine
      {...rest}
      depth={depth}
      role="button"
      {...useRowPart(depth)}
      tabIndex={tab}
      aria-label={label}
      title={label}
      className={cn(
        "group/ghost cursor-pointer rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
        className,
      )}
      style={{ minHeight: "var(--kb-row-h)" }}
      data-ghost-row="true"
      data-ghost-at-rest={atRest || undefined}
      onClick={onAdd}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        onAdd();
      }}
      glyph={<PlusIcon size={12} weight="bold" className={cn("transition", ink)} aria-hidden />}
      text={
        <span className={cn("kb-text block min-h-6 transition duration-150", ink)}>
          {PLACEHOLDER}
        </span>
      }
    />
  );
}
