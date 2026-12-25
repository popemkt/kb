/**
 * The line that adds one more, wherever a list, a view or a page ends in one
 * (DESIGN-UI.md → Outline layout, "A ghost row is an add row"): the place
 * a row is about to be, drawn as one. Its "+" is in the glyph column and its
 * words on the text column, always together, and it is one row tall, so it
 * stands on the columns of the rows above it.
 */
import type { HTMLAttributes, ReactNode } from "react";
import { PlusIcon } from "@phosphor-icons/react";
import { cn } from "../lib/cn";
import { OutlineLine } from "./outline-line";
import { Reveal } from "./reveal";
import { useRowTab } from "./row-tab";

/** What an add row says: the row it adds is a node like any other. */
const PLACEHOLDER = "New node";

const INK =
  "text-faint-foreground transition-colors duration-150 group-hover/ghost:text-muted-foreground";

interface AddLineProps extends Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  readonly depth?: number;
  /** What stands on the text column: the words, or an input that names what is added. */
  readonly text: ReactNode;
  /** What shows the plus: the line's hover or focus, or null while it is drawn at rest. */
  readonly by?: "ghost" | null;
}

/** The line, with what its text column is given: an input makes it a line to type in. */
export function AddLine({ depth = 0, text, by = null, style, ...rest }: AddLineProps) {
  return (
    <OutlineLine
      {...rest}
      depth={depth}
      data-ghost-row="true"
      style={{ minHeight: "var(--kb-row-h)", ...style }}
      glyph={
        <Reveal by={by} touch="focus" className={INK}>
          <PlusIcon size={12} weight="bold" aria-hidden />
        </Reveal>
      }
      text={<div className={cn("kb-text min-h-6", INK)}>{text}</div>}
    />
  );
}

interface AddRowProps extends Omit<HTMLAttributes<HTMLDivElement>, "children" | "onClick"> {
  readonly depth?: number;
  /** Add the row. */
  readonly onAdd: () => void;
  /**
   * Drawn at rest, faint. An add row that is not shows while it is hovered
   * or focused, and holds its line either way, so showing it moves nothing.
   */
  readonly atRest?: boolean;
  /** What the row adds, for a screen reader and the tooltip. */
  readonly label: string;
}

/** The line as a button: one press adds a node, whose text is typed in its place. */
export function AddRow({ onAdd, atRest = true, label, className, ...rest }: AddRowProps) {
  const tab = useRowTab();
  // The line is the button and holds its place; what it says is drawn at rest, or shown by it.
  const by = atRest ? null : "ghost";
  return (
    <AddLine
      role="button"
      {...rest}
      tabIndex={tab}
      aria-label={label}
      title={label}
      className={cn(
        "group/ghost cursor-pointer rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
        className,
      )}
      data-ghost-at-rest={atRest || undefined}
      onClick={onAdd}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        onAdd();
      }}
      by={by}
      text={
        <Reveal by={by} touch="focus" className="max-w-full">
          <span className="truncate">{PLACEHOLDER}</span>
        </Reveal>
      }
    />
  );
}
