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
  card: "group-hover/card:kb-shown group-focus-within/card:kb-shown group-focus-within/card:duration-0",
  chip: "group-hover/chip:kb-shown group-focus-within/chip:kb-shown group-focus-within/chip:duration-0",
  column:
    "group-hover/column:kb-shown group-focus-within/column:kb-shown group-focus-within/column:duration-0",
  day: "group-hover/day:kb-shown group-focus-within/day:kb-shown group-focus-within/day:duration-0",
  field:
    "group-hover/field:kb-shown group-focus-within/field:kb-shown group-focus-within/field:duration-0",
  ghost:
    "group-hover/ghost:kb-shown group-focus-within/ghost:kb-shown group-focus-within/ghost:duration-0",
  header:
    "group-hover/header:kb-shown group-focus-within/header:kb-shown group-focus-within/header:duration-0",
  member:
    "group-hover/member:kb-shown group-focus-within/member:kb-shown group-focus-within/member:duration-0",
  node: "group-hover/node:kb-shown group-focus-within/node:kb-shown group-focus-within/node:duration-0",
  tab: "group-hover/tab:kb-shown group-focus-within/tab:kb-shown group-focus-within/tab:duration-0",
  // A tag chip's Remove sits over the Go button's hash, so focusing Go (e.g. a
  // touch tap or Tab onto Go) must not reveal Remove over Go; Remove reveals on
  // hover or when Remove itself receives focus.
  tag: "group-hover/tag:kb-shown focus-within:kb-shown focus-within:duration-0",
  value:
    "group-hover/value:kb-shown group-focus-within/value:kb-shown group-focus-within/value:duration-0",
} as const;

/**
 * How an action shows where nothing hovers: `rest`, always; `focus`, while
 * its box holds focus, for the ones a page would otherwise draw one of per
 * value, tag or row.
 */
type RevealTouch = "rest" | "focus";

const ON_TOUCH: Record<RevealTouch, string> = {
  rest: "[@media(hover:none)]:kb-shown [@media(hover:none)]:duration-0",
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
        "inline-flex items-center kb-finger-targets",
        by === null
          ? "transition-opacity duration-100"
          : ["kb-hidden has-[[aria-expanded=true]]:kb-shown", SHOWN_BY[by], ON_TOUCH[touch]],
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
 * the row's words. They stand on the page's ground, faded in from the left
 * (`kb-laid-ground`), so the words under them stay legible up to them. Only the
 * actions take the pointer: a press on the fade, or beside them, still
 * reaches the row.
 */
export function RowActions({ children }: { readonly children: ReactNode }) {
  return (
    <div
      className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-center justify-end"
      style={{ height: "var(--kb-row-h)" }}
      data-row-actions="true"
    >
      <Reveal
        by="node"
        touch="rest"
        className="relative isolate max-w-full pr-1 before:kb-laid-ground before:[--laid-fade:1.5rem]"
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </Reveal>
    </div>
  );
}
