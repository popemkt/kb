import { cn } from "@kb/ui-sdk";

/** How wide a number's disc is, which the badge layer also spaces by. */
export const POINT_NUMBER_PX = 18;

const DISC =
  "flex shrink-0 items-center justify-center rounded-full text-caption font-semibold tabular-nums";

/** A point's number, the same mark on the page and in the list. */
export function PointNumber({
  number,
  active,
}: {
  readonly number: number;
  readonly active: boolean;
}) {
  // Each state is an element of its own, so its text is measured on its own ground alone.
  const size = { width: POINT_NUMBER_PX, height: POINT_NUMBER_PX };
  return active ? (
    <span style={size} className={cn(DISC, "bg-primary text-primary-foreground")}>
      {number}
    </span>
  ) : (
    <span style={size} className={cn(DISC, "bg-foreground text-background")}>
      {number}
    </span>
  );
}
