import type { ReactNode } from "react";

/**
 * A command's icon before its label, in every list of the node menu's
 * commands (the menu, `/` in the text): dimmed, so it leads the label
 * rather than competing with it.
 */
export function commandGlyph(icon: ReactNode): ReactNode {
  return icon === undefined || icon === null ? null : <span className="opacity-50">{icon}</span>;
}
