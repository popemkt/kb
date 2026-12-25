import type { ReactNode } from "react";
import { cn, hasText } from "@kb/ui-sdk";

/**
 * One button of the graph's toolbar. Its key stands in the tooltip and in
 * `aria-keyshortcuts`, never in its name: on a touch screen there is no key
 * to press. A button that cannot act says why.
 */
export function ToolbarButton({
  icon,
  label,
  shortcut,
  onClick,
  disabled = false,
  disabledReason,
}: {
  icon: ReactNode;
  label: string;
  shortcut?: string;
  onClick: () => void;
  disabled?: boolean;
  disabledReason?: string;
}) {
  const name = disabled && hasText(disabledReason) ? disabledReason : label;
  const key = disabled ? undefined : shortcut;
  return (
    <button
      type="button"
      disabled={disabled}
      className={cn(
        "flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition-colors",
        disabled
          ? "cursor-not-allowed text-faint-foreground"
          : "text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground",
      )}
      title={key === undefined ? name : `${name} (${key})`}
      aria-label={name}
      aria-keyshortcuts={key}
      onClick={onClick}
    >
      {icon}
    </button>
  );
}
