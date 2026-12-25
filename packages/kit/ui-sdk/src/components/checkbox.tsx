import { CheckMark } from "./check-mark";

/**
 * A checkbox: a setting that is on or off, drawn as the square a checkbox
 * field and a tag's box draw ({@link CheckMark}), never the browser's. In a
 * `<label>` its words name it and press it, as they would an input's.
 */
export function Checkbox({
  checked,
  onChange,
  id,
  disabled = false,
}: {
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
  /** Where its label is elsewhere: what `htmlFor` names. */
  readonly id?: string;
  readonly disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      id={id}
      aria-checked={checked}
      disabled={disabled}
      className="group/check shrink-0 rounded-xs outline-none focus-visible:ring-2 focus-visible:ring-primary/60 disabled:opacity-50"
      onClick={() => onChange(!checked)}
    >
      <CheckMark checked={checked} />
    </button>
  );
}
