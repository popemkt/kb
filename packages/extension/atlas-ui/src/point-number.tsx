import { cn } from "@kb/ui-sdk";

/** How wide a number's disc is, which the badge layer also spaces by. */
export const POINT_NUMBER_PX = 20;

const DISC =
  "flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-caption font-semibold tabular-nums";

/** A point's number, the same mark on the page and in the list; a point not on screen has none. */
export function PointNumber({
  number,
  active,
}: {
  readonly number: number | undefined;
  readonly active: boolean;
}) {
  if (number === undefined)
    return <span className={cn(DISC, "border border-dashed border-foreground/25")} />;
  if (active)
    return <span className={cn(DISC, "bg-primary text-primary-foreground")}>{number}</span>;
  return <span className={cn(DISC, "bg-foreground text-background")}>{number}</span>;
}
