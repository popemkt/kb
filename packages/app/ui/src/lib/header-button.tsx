/**
 * The shell header's icon button (DESIGN-UI.md → Shell → The header fits
 * every width): one box for every one of them. It never narrows, and under a
 * finger it is 44px each way, with the glyph as it is.
 */
import type { ComponentProps, ReactNode } from "react";
import { cn } from "@kb/ui-sdk";

interface HeaderButtonProps extends Omit<ComponentProps<"button">, "type" | "aria-label"> {
  /** What it does, as its name and, without a `title`, its tooltip. */
  readonly label: string;
  readonly children: ReactNode;
}

/** One of the header's buttons. */
export function HeaderButton({ label, title = label, className, ...rest }: HeaderButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      title={title}
      className={cn(
        "flex size-6 shrink-0 items-center justify-center rounded-md text-mark-foreground transition-colors duration-100 enabled:hover:bg-foreground/5 enabled:hover:text-muted-foreground disabled:opacity-40 pointer-coarse:size-11",
        className,
      )}
      {...rest}
    />
  );
}
