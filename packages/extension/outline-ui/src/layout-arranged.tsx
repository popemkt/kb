import type { ReactNode } from "react";
import type { Place } from "./row-layout";

/** A part of a real row while arranging. Its box is what glides, and one
 * that waits for the pointer shows dimmed. */
export function Arranged({
  part: { id, quiet, content },
  place,
}: {
  readonly part: { readonly id: string; readonly quiet: boolean; readonly content: ReactNode };
  readonly place: Place;
}) {
  return (
    <span
      data-row-part={id}
      data-row-place={place}
      data-quiet={quiet || undefined}
      className="inline-flex min-w-0 max-w-full items-center data-quiet:opacity-45"
    >
      {content}
    </span>
  );
}
