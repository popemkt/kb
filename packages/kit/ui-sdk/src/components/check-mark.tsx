import { CheckIcon } from "@phosphor-icons/react";
import { cn } from "../lib/cn";

/**
 * The square a checkbox draws: a checkbox field's value and a tag's box
 * alike, so a box reads the same wherever it stands. Its button is the
 * control (`group/check`, which its hover follows); this is only its face,
 * and a press on it is the button's own: the mark goes as the box is
 * unticked, and WebKit takes a press whose target is gone from the button
 * for one beside it in its label, which ticks the box again.
 */
export function CheckMark({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "pointer-events-none flex size-3.5 shrink-0 items-center justify-center rounded-xs border",
        "transition-colors duration-100 motion-reduce:transition-none",
        checked
          ? "border-primary/70 bg-primary/10 text-primary"
          : "border-faint-foreground group-hover/check:border-foreground",
      )}
    >
      {checked && <CheckIcon size={10} weight="bold" />}
    </span>
  );
}
