import type { ButtonHTMLAttributes, Ref } from "react";
import { cn } from "../lib/cn";

const VARIANTS = {
  primary: "bg-primary text-primary-foreground hover:bg-primary/90",
  secondary: "border border-border bg-background text-foreground hover:bg-foreground/[0.06]",
  destructive: "border border-destructive/40 text-destructive hover:bg-destructive/10",
  ghost: "text-muted-foreground hover:bg-foreground/[0.06]",
} as const;

/** Shared text actions, including approval decisions; to a finger each is 32px tall (DESIGN-UI.md → Outline layout → A quiet action shows and presses together). */
export function Button({
  variant = "secondary",
  className,
  ...props
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type"> & {
  readonly variant?: keyof typeof VARIANTS;
  readonly ref?: Ref<HTMLButtonElement> | undefined;
}) {
  return (
    <button
      {...props}
      type="button"
      className={cn(
        "rounded-sm px-2 py-1 text-label font-medium transition duration-100 pointer-coarse:min-h-8",
        "disabled:cursor-default disabled:kb-idle",
        VARIANTS[variant],
        className,
      )}
    />
  );
}
