/**
 * A line of the outline that says how its rows stand: they are on their way,
 * there are none, or the query that names them failed. It stands on the rows'
 * text column. A failure offers the one way on from there: a query's editor,
 * or asking again.
 */
import type { HTMLAttributes, ReactNode } from "react";
import { cn, OutlineLine, type QueryFailure } from "@kb/ui-sdk";

export function StatusLine({
  depth,
  children,
  className,
  ...rest
}: { depth: number; children: ReactNode; className?: string } & HTMLAttributes<HTMLDivElement>) {
  return (
    <OutlineLine
      {...rest}
      depth={depth}
      textClassName={cn("py-0.5 text-meta", className)}
      text={children}
    />
  );
}

/** Why there are no rows, and `action`, the button that moves on from it. */
export function FailedLine({
  depth,
  message,
  action,
}: {
  readonly depth: number;
  readonly message: string;
  readonly action?: ReactNode;
}) {
  return (
    <StatusLine depth={depth} role="status" className="text-destructive first-letter:uppercase">
      {/* The gap is the message's, so a button that wraps starts on the text column. */}
      <span className="mr-2">{message}</span>
      {action}
    </StatusLine>
  );
}

/** The look of the button a {@link FailedLine} offers. */
export const FAILED_ACTION =
  "rounded-xs text-muted-foreground underline underline-offset-2 hover:text-foreground";

/**
 * A section's query that did not finish, where the section's rows would be:
 * the rest of the page stays (`useAnsweredPart`). `asking` while it is asked
 * again, which a write to the graph does too.
 */
export function FailedQuery({
  failure,
  asking,
}: {
  readonly failure: QueryFailure;
  readonly asking: boolean;
}) {
  return (
    <FailedLine
      depth={0}
      message={failure.message}
      action={
        <button
          type="button"
          className={FAILED_ACTION}
          data-ask-again="true"
          aria-busy={asking}
          onClick={() => failure.retry()}
        >
          {asking ? "Asking again…" : "Ask again"}
        </button>
      }
    />
  );
}
