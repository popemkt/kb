import type { ButtonHTMLAttributes, Ref } from "react";
import { cn } from "../lib/cn";

const VARIANTS = {
  primary: "bg-primary text-primary-foreground hover:bg-primary/90",
  secondary: "border border-border bg-background text-foreground hover:bg-foreground/[0.06]",
  destructive: "border border-destructive/40 text-destructive hover:bg-destructive/10",
  ghost: "text-muted-foreground hover:bg-foreground/[0.06]",
} as const;

/** Shared text actions, including approval decisions. */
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
        "rounded-sm px-2 py-1 text-label font-medium transition duration-100",
        "disabled:cursor-default disabled:kb-idle",
        VARIANTS[variant],
        className,
      )}
    />
  );
}
