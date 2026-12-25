import { useEffect, useRef } from "react";
import { cn } from "../lib/cn";
import { asInstance } from "../lib/dom";
import { menuAnchor } from "../lib/menu-anchor";
import { focusIsFree } from "../lib/page-keyboard";
import { OutlineLine } from "./outline-line";

export interface NodeRowProps {
  depth: number;
  isSelected?: boolean;
  /**
   * A row of a range of several selected rows, the head among them
   * (DESIGN-UI.md → Outline editor, "A selection is a range of rows"):
   * drawn selected, square where it meets its neighbours so the range reads
   * as one band. The focus stays on the head (`isSelected`).
   */
  inRange?: boolean;
  isActive?: boolean;
  /** The row Tab stops at while none is selected: the one the keyboard was last on. */
  isResting?: boolean;
  /** Open or closed, for a row that can open; absent for one that cannot. */
  isOpen?: boolean | undefined;
  /**
   * Row activation — click or Enter/Space. `SyntheticEvent`, not
   * `MouseEvent`: the keyboard path is the same activation, and the only
   * caller that reads the event asks `target === currentTarget`.
   */
  onRowClick?: (e: React.SyntheticEvent) => void;
  /** What the row is to a screen reader: an item of its outline's tree, or a link to the node it names (`NodeLinkRow`). */
  role?: "treeitem" | "link";
  bullet: React.ReactNode;
  /**
   * The row's one lead mark, a tag's box (`OutlineLine`'s `lead`): drawn
   * after the bullet, and the text starts one step further in.
   */
  lead?: React.ReactNode;
  /** Full node-content area (text + optional trailing chips). */
  content: React.ReactNode;
  /**
   * What the row says under its text, on the same text column: the node's
   * description (DESIGN-UI.md → Outline editor, "A node's description").
   */
  subtitle?: React.ReactNode;
  className?: string;
  nodeId?: string;
  /** Render-instance key when the same nodeId appears more than once. */
  instanceKey?: string;
}

/** What the selection can be on: a row, or a page's title. */
const SELECTABLE = '[data-node-row="true"], [data-zoom-title="true"]';

/**
 * What a row says of itself: selected (the head, or a row of the range),
 * edited, and, when it can be activated, its place in the tree and whether
 * Tab reaches it (the head, the row being edited, and the resting one only).
 * A link stands in no tree, so it has no level and is never selected.
 */
function rowState({
  interactive,
  ...row
}: { interactive: boolean } & Pick<
  NodeRowProps,
  "depth" | "isSelected" | "inRange" | "isActive" | "isResting" | "isOpen" | "role"
>) {
  const held = row.isSelected === true || row.isActive === true;
  const marks = {
    "data-selected": row.isSelected === true || row.inRange === true ? "true" : undefined,
    "data-active": row.isActive === true ? "true" : undefined,
  };
  if (!interactive) return marks;
  const reached = {
    "aria-expanded": row.isOpen,
    tabIndex: held || row.isResting === true ? 0 : -1,
  };
  if (row.role === "link") return { ...marks, ...reached, role: "link" };
  return {
    ...marks,
    ...reached,
    role: "treeitem",
    "aria-level": row.depth + 1,
    "aria-selected": held || row.inRange === true,
  };
}

/**
 * Enter and Space activate a row the selection is not on, unless a nested
 * editor or button is where they were pressed. A selected row's keys are the
 * selection's: activating it again would say nothing, and take them from it.
 */
function activatedByKeys(
  onRowClick: (e: React.SyntheticEvent) => void,
): (e: React.KeyboardEvent) => void {
  return (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    // Don't steal keys from nested editors / buttons.
    const t = asInstance(e.target, HTMLElement);
    if (
      t !== undefined &&
      (t.isContentEditable ||
        t.tagName === "INPUT" ||
        t.tagName === "TEXTAREA" ||
        t.tagName === "BUTTON" ||
        t.closest("button,[contenteditable='true'],input,textarea") !== null)
    ) {
      return;
    }
    e.preventDefault();
    onRowClick(e);
  };
}

/** DESIGN-RESKIN §1.3 — the one node row everywhere. */
export function NodeRow({
  depth,
  isSelected = false,
  inRange = false,
  isActive = false,
  isResting = false,
  isOpen,
  onRowClick,
  role = "treeitem",
  bullet,
  lead,
  content,
  subtitle,
  className,
  nodeId,
  instanceKey,
}: NodeRowProps) {
  const interactive = Boolean(onRowClick);
  const ref = useRef<HTMLDivElement>(null);
  const holdsSelection = interactive && isSelected && !isActive;
  const drawnSelected = (isSelected || inRange) && !isActive;
  // Focus follows the selection. A row that becomes selected — Escape out of
  // its editor, arrow navigation — takes focus when it would otherwise fall to
  // <body> or is the page's own (`page-keyboard`), is still inside the
  // row, or sits on the row or title the selection just left (which would keep
  // answering Enter and Space), so Tab and screen readers stay on the
  // selected row. It never takes focus from anything else
  // (a palette, an input elsewhere, another row's editor).
  useEffect(() => {
    const el = ref.current;
    if (!holdsSelection || el === null) return;
    const focused = el.ownerDocument.activeElement;
    const onRow = focused?.matches(SELECTABLE) === true;
    if (focusIsFree(focused) || el.contains(focused) || onRow) {
      el.focus({ preventScroll: true });
    }
  }, [holdsSelection]);
  return (
    <OutlineLine
      ref={ref}
      depth={depth}
      glyph={bullet}
      lead={lead}
      text={
        <>
          <div className="node-content flex min-h-6 items-start gap-1.5 rounded-sm pr-1">
            {content}
          </div>
          {subtitle}
        </>
      }
      className={cn(
        "node-row group/node",
        "rounded-sm transition-colors duration-75",
        // One surface: the row's box holds the tint, bullet and text alike,
        // and the focus ring is drawn on the same box.
        drawnSelected && "bg-primary/8",
        inRange && "rounded-none",
        interactive &&
          "outline-none focus-visible:ring-2 focus-visible:ring-primary/50 focus-visible:ring-offset-1 focus-visible:ring-offset-background",
        className,
      )}
      style={{ minHeight: "var(--kb-row-h)" }}
      data-node-id={nodeId}
      data-instance-key={instanceKey}
      {...(instanceKey === undefined ? {} : menuAnchor(instanceKey))}
      data-node-row="true"
      {...rowState({ interactive, depth, isSelected, inRange, isActive, isResting, isOpen, role })}
      onClick={onRowClick}
      onKeyDown={onRowClick === undefined || isSelected ? undefined : activatedByKeys(onRowClick)}
    />
  );
}
