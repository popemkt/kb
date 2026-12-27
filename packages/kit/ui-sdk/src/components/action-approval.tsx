/**
 * One action review and its answer, independent of the asking surface: the
 * evidence a review of the call shows (`ReviewEvidence`) and the buttons that
 * answer it (`ApprovalDecision`), which a card draws one under the other and
 * a dialog in its body and its footer.
 */
import { useState } from "react";
import type { ActionInvocation } from "@kb/contracts";
import { Button } from "./button";
import { type ReviewReading, useActionReview } from "./use-action-review";
import { wordsOf } from "../lib/toast";

/** What a review shows, or that it is being read, or why it could not be. */
export function ReviewEvidence({ reading }: { readonly reading: ReviewReading }) {
  if ("view" in reading) return reading.view.content;
  return "problem" in reading ? (
    <p role="alert" className="text-label text-destructive">
      {reading.problem}
    </p>
  ) : (
    <p role="status" className="text-label text-faint-foreground">
      Reading the review…
    </p>
  );
}

/** The buttons that answer a review, and why the last answer failed. */
export function ApprovalDecision({
  reading,
  answer,
  declineLabel,
}: {
  readonly reading: ReviewReading;
  readonly answer: (approved: boolean) => void | Promise<void>;
  readonly declineLabel: string;
}) {
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  function decide(approved: boolean) {
    setPending(true);
    setProblem(null);
    return Promise.resolve()
      .then(() => answer(approved))
      .catch((error: unknown) => setProblem(wordsOf(error)))
      .finally(() => setPending(false));
  }
  const view = "view" in reading ? reading.view : null;
  return (
    <>
      {problem !== null && (
        <p role="alert" className="w-full text-label text-destructive">
          {problem}
        </p>
      )}
      <Button disabled={pending} variant="ghost" onClick={() => void decide(false)}>
        {declineLabel}
      </Button>
      <Button
        disabled={view === null || pending}
        variant="primary"
        onClick={() => void decide(true)}
      >
        {view?.approveLabel ?? "Approve once"}
      </Button>
    </>
  );
}

/** The review of a call someone else makes, and the person's answer to it, inside the card that asks. */
export function ActionApproval({
  invocation,
  answer,
}: {
  readonly invocation: ActionInvocation;
  readonly answer: (approved: boolean) => void | Promise<void>;
}) {
  const reading = useActionReview(invocation);
  return (
    <div className="mt-2 flex flex-col gap-2">
      <ReviewEvidence reading={reading} />
      <div className="flex flex-wrap justify-end gap-1">
        <ApprovalDecision reading={reading} answer={answer} declineLabel="Decline" />
      </div>
    </div>
  );
}
