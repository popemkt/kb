import type { KeyboardEvent, ReactNode } from "react";
import { MagnifyingGlassIcon } from "@phosphor-icons/react";
import { cn } from "../lib/cn";

/**
 * The search box over a list. The glass says what it is, so it says nothing
 * else: `label` is its name for a screen reader, never words in the box.
 */
export function SearchField({
  label,
  value,
  onChange,
  onKeyDown,
  autoFocus,
  className,
  children,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
  readonly autoFocus?: boolean;
  /** Where it stands; its look is its own. */
  readonly className?: string;
  /** What stands at its end, such as how its list is shown. */
  readonly children?: ReactNode;
}) {
  return (
    <label
      className={cn(
        "flex shrink-0 cursor-text items-center gap-2 border-b border-border px-3 py-1.5",
        className,
      )}
    >
      <MagnifyingGlassIcon size={13} className="shrink-0 text-faint-foreground" aria-hidden />
      <input
        type="search"
        autoFocus={autoFocus}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onKeyDown}
        aria-label={label}
        className="h-6 min-w-0 flex-1 bg-transparent text-ui text-foreground outline-none"
      />
      {children}
    </label>
  );
}
