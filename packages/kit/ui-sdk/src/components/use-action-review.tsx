/** The reading of a call's review, whoever draws it (`action-approval.tsx`). */
import { useEffect, useMemo, useState } from "react";
import type { ActionInvocation } from "@kb/contracts";
import {
  ActionReviewPoint,
  readActionReviews,
  type ActionReview,
  type ApprovalView,
} from "../lib/action-review";
import { useContributions } from "../lib/plugins.ts";
import { wordsOf } from "../lib/toast";

/**
 * What the review of a call has come to: read, still being read, or why it
 * cannot be. A question asked again draws what was `last` read of it until
 * that is read anew, so what it is drawn in does not change under the person.
 */
export type ReviewReading =
  | { readonly view: ApprovalView }
  | { readonly problem: string }
  | { readonly pending: true; readonly last?: ApprovalView };

/** The review a reading draws; none while there is none to draw. */
export const drawnOf = (reading: ReviewReading): ApprovalView | undefined =>
  "view" in reading ? reading.view : "pending" in reading ? reading.last : undefined;

const PENDING: ReviewReading = { pending: true };

/** The review of a call no contribution describes: its input as it was given. */
const inputView = ({ input }: ActionInvocation): ApprovalView => ({
  content: (
    <pre className="max-h-32 overflow-auto rounded-sm bg-background p-2 font-mono text-label text-muted-foreground">
      {JSON.stringify(input, null, 2)}
    </pre>
  ),
  approveLabel: "Approve once",
});

interface Read {
  readonly invocation: ActionInvocation;
  readonly reviews: readonly ActionReview[];
  readonly reading: ReviewReading;
}

/**
 * The review of `invocation`. It must finish before anything is approved: a
 * reader that fails never becomes the generic review, and what was read of
 * another invocation says nothing of this one.
 */
export function useActionReview(invocation: ActionInvocation): ReviewReading {
  const contributions = useContributions(ActionReviewPoint);
  const reviews = useMemo(
    () =>
      contributions.filter(({ value }) => value.action === invocation.id).map(({ value }) => value),
    [contributions, invocation.id],
  );
  const plain = useMemo<ReviewReading>(() => ({ view: inputView(invocation) }), [invocation]);
  const [read, setRead] = useState<Read | null>(null);
  useEffect(() => {
    if (reviews.length === 0) return undefined;
    let live = true;
    const settle = (reading: ReviewReading) => {
      if (live) setRead({ invocation, reviews, reading });
    };
    void Promise.resolve()
      .then(() => readActionReviews(reviews, invocation))
      .then((view) => settle(view === null ? plain : { view }))
      .catch((error: unknown) => settle({ problem: wordsOf(error) }));
    return () => {
      live = false;
    };
  }, [invocation, reviews, plain]);
  if (reviews.length === 0) return plain;
  return read?.invocation === invocation && read.reviews === reviews ? read.reading : PENDING;
}
