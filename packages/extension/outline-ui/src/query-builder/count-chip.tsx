import { useState } from "react";
import { cn } from "@kb/ui-sdk";

/** How many things a query answers: the distinct nodes its rows name, or its rows when they name none. */
interface Counted {
  readonly t: "nodes" | "rows";
  readonly n: number;
}

/**
 * How much a query node answers, from the one answer its results read
 * (DESIGN-UI.md → Replica queries: one execution per query): its nodes or
 * rows, or that the run took longer than its budget — a slow query is not a
 * large one, so no number is shown for it — or nothing known yet.
 */
export type QueryCount =
  | Counted
  | { readonly t: "over-budget" }
  | { readonly t: "pending" }
  | { readonly t: "failed" };

/** "1 node", "12 rows". */
const words = ({ t, n }: Counted): string => `${n} ${n === 1 ? t.slice(0, -1) : t}`;

/**
 * The live count beside a query node's tabs ("12 nodes"). While the query
 * is being answered again, or its text does not parse (`stale`), it shows
 * the last count it had, dimmed.
 */
export function CountChip({ count, stale }: { count: QueryCount; stale: boolean }) {
  const [last, setLast] = useState<string | null>(null);
  const now = count.t === "nodes" || count.t === "rows" ? words(count) : null;
  if (now !== null && now !== last) setLast(now);
  const shown = now ?? last;
  const chip = cn(
    "rounded-full bg-primary/10 px-1.5 text-label text-primary transition-opacity",
    "tabular-nums",
  );
  if (count.t === "over-budget") {
    return (
      <span className={chip} role="status" data-qb-count="over-budget">
        took too long to count
      </span>
    );
  }
  if (shown === null) return null;
  const dim = stale || now === null;
  return (
    <span
      className={cn(chip, dim && "opacity-45")}
      role="status"
      aria-label={dim ? `${shown} when last counted` : shown}
      data-qb-count={dim ? "stale" : "current"}
    >
      {shown}
    </span>
  );
}
