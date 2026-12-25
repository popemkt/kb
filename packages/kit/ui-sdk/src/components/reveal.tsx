/**
 * A page's quiet actions (DESIGN-UI.md → Outline layout → A quiet action
 * shows and presses together): the controls a box offers without drawing
 * them at rest, such as a value's remove, a tab's close and a row's Link.
 * `Reveal` is the one way to hide one, so a hidden action never takes a
 * press; `RowActions` is the one way to lay a row's over its words.
 */
import type { HTMLAttributes, MouseEvent, ReactNode } from "react";
import { cn } from "../lib/cn";
import { nothingHovers } from "../lib/viewport";

/**
 * What shows an action: the box whose hover or focus does, by the group it
 * is marked with (`group/<name>`). Whole class names, since Tailwind reads
 * them from the source.
 */
const SHOWN_BY = {
  card: "group-hover/card:kb-shown group-focus-within/card:kb-shown",
  chip: "group-hover/chip:kb-shown group-focus-within/chip:kb-shown",
  column: "group-hover/column:kb-shown group-focus-within/column:kb-shown",
  day: "group-hover/day:kb-shown group-focus-within/day:kb-shown",
  field: "group-hover/field:kb-shown group-focus-within/field:kb-shown",
  ghost: "group-hover/ghost:kb-shown group-focus-within/ghost:kb-shown",
  header: "group-hover/header:kb-shown group-focus-within/header:kb-shown",
  member: "group-hover/member:kb-shown group-focus-within/member:kb-shown",
  node: "group-hover/node:kb-shown group-focus-within/node:kb-shown",
  tab: "group-hover/tab:kb-shown group-focus-within/tab:kb-shown",
  tag: "group-hover/tag:kb-shown group-focus-within/tag:kb-shown",
  value: "group-hover/value:kb-shown group-focus-within/value:kb-shown",
} as const;

/**
 * How an action shows where nothing hovers: `rest`, always; `focus`, while
 * its box holds focus, for the ones a page would otherwise draw one of per
 * value, tag or row.
 */
type RevealTouch = "rest" | "focus";

const ON_TOUCH: Record<RevealTouch, string> = {
  rest: "[@media(hover:none)]:kb-shown",
  // The box's focus shows it (`SHOWN_BY`), there as everywhere.
  focus: "",
};

interface RevealProps extends HTMLAttributes<HTMLSpanElement> {
  /**
   * The box whose hover or focus shows it: an ancestor marked `group/<by>`.
   * Null while nothing has to: it is drawn at rest, in the same element, so
   * a control that turns from one to the other keeps its focus.
   */
  readonly by: keyof typeof SHOWN_BY | null;
  readonly touch: RevealTouch;
  readonly children: ReactNode;
}

/**
 * Actions their box shows while it is hovered or holds focus, and while
 * something they opened is open (one of them is `aria-expanded`). Hidden, it
 * takes no press; it is still a Tab stop, and Tab onto it shows it. Showing
 * it moves nothing: it keeps its place, unless `className` lays it over. An
 * icon button in it is a finger wide to a finger (`kb-finger-targets`).
 */
export function Reveal({ by, touch, className, children, ...rest }: RevealProps) {
  // Where the box's focus is all that shows it, pressing it must not take that focus away first.
  const keepFocus = (e: MouseEvent) => {
    if (touch === "focus" && nothingHovers()) e.preventDefault();
  };
  return (
    <span
      onMouseDown={keepFocus}
      {...rest}
      className={cn(
        "inline-flex items-center kb-finger-targets transition-opacity duration-100",
        by !== null && [
          "kb-hidden has-[[aria-expanded=true]]:kb-shown",
          SHOWN_BY[by],
          ON_TOUCH[touch],
        ],
        className,
      )}
      data-reveal={by ?? undefined}
    >
      {children}
    </span>
  );
}

/**
 * A row's actions, laid over the right end of its first line, or of the part
 * of it they are drawn in: they take no width, so showing them never moves
 * the row's words. They stand on a ground of the page's own colour, faded in
 * from the left, so the words under them stay legible up to them. Only the
 * actions take the pointer: a press on the fade, or beside them, still
 * reaches the row.
 */
export function RowActions({
  touch,
  children,
}: {
  readonly touch: RevealTouch;
  readonly children: ReactNode;
}) {
  return (
    <div
      className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-center justify-end @container/viewbar"
      style={{ height: "var(--kb-row-h)" }}
      data-row-actions="true"
    >
      <Reveal
        by="node"
        touch={touch}
        className={cn(
          "relative isolate max-w-full pr-1",
          "before:pointer-events-none before:absolute before:inset-y-0 before:-left-6 before:right-0 before:-z-10",
          "before:bg-linear-to-r before:from-transparent before:to-background before:to-[1.5rem] before:content-['']",
        )}
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </Reveal>
    </div>
  );
}
