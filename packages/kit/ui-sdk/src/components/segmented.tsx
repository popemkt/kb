import { cn } from "../lib/cn";

interface Segment<T extends string> {
  readonly id: T;
  readonly label: string;
  /** What a screen reader says where the words alone could mean another control. It holds the words. */
  readonly name?: string;
  readonly title?: string;
}

/**
 * One choice among a few, side by side in one edge, each a pressed button.
 * Pressing the one that is chosen changes nothing.
 * `className` gives its height and its place. More choices than fit a line
 * are an `EnumSelect`. A disabled `fieldset` around it turns it off.
 */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  className,
}: {
  /** What is chosen, for a screen reader. */
  readonly label: string;
  readonly options: readonly Segment<T>[];
  readonly value: T;
  readonly onChange: (value: T) => void;
  readonly className?: string;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className={cn(
        "flex h-7 shrink-0 items-center rounded-md border border-border p-0.5",
        className,
      )}
    >
      {options.map((option) => (
        // One beside it covers a ring outside its box, so it draws its ring inside. The one shown is a ground of its own.
        <button
          key={option.id}
          type="button"
          title={option.title}
          aria-label={option.name}
          aria-pressed={option.id === value}
          onClick={() => option.id !== value && onChange(option.id)}
          className="h-full whitespace-nowrap rounded-sm px-2 text-label text-foreground -outline-offset-2 aria-pressed:bg-accent aria-pressed:kb-no-halo aria-pressed:shadow-edge not-aria-pressed:enabled:hover:bg-accent/60"
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
