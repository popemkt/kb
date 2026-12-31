import type { Icon } from "@phosphor-icons/react";
import type { ButtonHTMLAttributes, Ref } from "react";
import { cn } from "../lib/cn";
import { useRowTab } from "./row-tab";

/**
 * How big an icon button is: its box and the glyph inside it, together.
 *
 * `sm` is a row's trailing action (remove, add, pin) and `md` is a slot the
 * size of a text line (a field's type glyph). The glyph size belongs to the
 * box, so two buttons of one size cannot draw two sizes of glyph.
 */
type IconButtonSize = "sm" | "md";

const SIZES: Record<IconButtonSize, { box: string; glyph: number }> = {
  sm: { box: "h-5 w-5", glyph: 11 },
  md: { box: "h-6 w-6", glyph: 13 },
};

type ButtonGlyph = Icon | `+${number}`;

interface IconButtonProps extends Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "type" | "children" | "aria-label"
> {
  /** What the button does, for a screen reader; also its tooltip unless `title` says more. */
  label: string;
  /** Its glyph, or a count that stands as one (`+3`), in a box as wide as it needs. */
  icon: ButtonGlyph;
  /** The button itself: what a popover it opens names as its trigger (`useDismiss`). */
  ref?: Ref<HTMLButtonElement>;
  size?: IconButtonSize;
  /** Bold for an action glyph (the default); a type glyph reads regular. */
  weight?: "regular" | "bold";
}

/** A count is words, not a mark, so it takes the ink words are read in. */
function Drawn({
  icon: Glyph,
  size,
  weight,
}: {
  icon: ButtonGlyph;
  size: number;
  weight: "regular" | "bold";
}) {
  if (typeof Glyph !== "string") return <Glyph size={size} weight={weight} aria-hidden />;
  return (
    <span aria-hidden className="text-label font-medium text-muted-foreground tabular-nums">
      {Glyph}
    </span>
  );
}

/**
 * The one icon-only button: a glyph in a square box, faint at rest, with a
 * tint and stronger ink on hover and a ring on keyboard focus.
 *
 * Every icon-only control draws this box, so a remove "×" and an add "+"
 * side by side are the same size, the same box and the same hover — they
 * used to be two hand-rolled buttons with a box and a glyph each, and sat a
 * pixel apart at two sizes. A caller's `className` places the button; it never restyles
 * the box. A button its box shows on hover stands in a `Reveal`, which gives
 * it a finger's width to press.
 */
export function IconButton({
  label,
  title,
  icon,
  size = "sm",
  weight = "bold",
  className,
  ...rest
}: IconButtonProps) {
  const { box, glyph } = SIZES[size];
  const tab = useRowTab();
  return (
    <button
      type="button"
      aria-label={label}
      title={title ?? label}
      className={cn(
        "flex shrink-0 cursor-pointer items-center justify-center rounded-sm",
        "text-mark-foreground transition duration-100",
        "enabled:hover:bg-foreground/[0.06] enabled:hover:text-muted-foreground disabled:kb-idle",
        "aria-pressed:bg-foreground/[0.08] aria-pressed:text-foreground",
        box,
        typeof icon === "string" && "w-auto min-w-6 px-1",
        className,
      )}
      tabIndex={tab}
      data-icon-button={size}
      {...rest}
    >
      <Drawn icon={icon} size={glyph} weight={weight} />
    </button>
  );
}
