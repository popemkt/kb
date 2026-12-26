import type { ReactNode, Ref } from "react";
import { cn } from "../lib/cn";

/** A setting's value, chosen or typed: bare words until it is pointed at (DESIGN-RESKIN §0). */
export const POPOVER_VALUE_CLASS =
  "kb-text min-w-0 flex-1 cursor-pointer rounded-sm border-none bg-transparent px-1 text-muted-foreground hover:text-foreground";

export interface PopoverShellProps {
  title: string;
  children: ReactNode;
  panelRef?: Ref<HTMLDivElement>;
  className?: string;
  style?: React.CSSProperties;
  "aria-label"?: string;
  "data-testid"?: string;
  onClick?: (e: React.MouseEvent) => void;
}

export function PopoverShell({
  title,
  children,
  panelRef,
  className,
  style,
  onClick,
  "aria-label": ariaLabel,
  "data-testid": testId,
}: PopoverShellProps) {
  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-label={ariaLabel ?? title}
      data-testid={testId}
      className={cn(
        "z-40 w-[320px] rounded-lg border border-border bg-popover p-2 shadow-overlay",
        className,
      )}
      style={style}
      onClick={onClick}
    >
      <h2 className="px-1.5 pb-1 pt-0.5 text-meta kb-label text-faint-foreground">{title}</h2>
      {children}
    </div>
  );
}
