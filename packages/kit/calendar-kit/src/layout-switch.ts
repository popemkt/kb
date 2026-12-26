/**
 * What every calendar switches its layouts with (DESIGN-UI.md → Calendar):
 * the class lists of the segmented control in its header, as Tailwind reads
 * them whole. Each calendar gives its own height and padding.
 */

/** The control's edge, around the layouts side by side. */
export const layoutSwitchClass = "flex items-center rounded-md border border-border p-0.5";

/** One layout. The one beside it covers a ring outside its box, so it draws its ring inside. The one shown is a ground of its own. */
export const layoutOptionClass =
  "h-full rounded-sm text-label text-foreground -outline-offset-2 aria-pressed:bg-accent aria-pressed:kb-no-halo aria-pressed:shadow-edge not-aria-pressed:hover:bg-accent/60";
