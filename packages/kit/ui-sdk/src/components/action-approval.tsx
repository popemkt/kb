/**
 * One action review and its answer, independent of the asking surface: the
 * evidence a review of the call shows (`ReviewEvidence`) and the buttons that
 * answer it (`ApprovalDecision`), which a card draws one under the other and
 * a dialog in its body and its footer.
 */
import { type Ref, useState } from "react";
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

/** A person's answer to a review: whether they approve, and the call it is of, as it was shown. */
export type ApprovalAnswer = (
  approved: boolean,
  invocation: ActionInvocation,
) => void | Promise<void>;

/** The buttons that answer a review, and why the last answer failed. */
export function ApprovalDecision({
  invocation,
  reading,
  answer,
  declineLabel,
  decline,
}: {
  readonly invocation: ActionInvocation;
  readonly reading: ReviewReading;
  readonly answer: ApprovalAnswer;
  readonly declineLabel: string;
  /** The declining button, for who opens a review to put the keyboard on. */
  readonly decline?: Ref<HTMLButtonElement>;
}) {
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const view = "view" in reading ? reading.view : null;
  function decide(approved: boolean) {
    setPending(true);
    setProblem(null);
    return Promise.resolve()
      .then(() => answer(approved, view?.invocation ?? invocation))
      .catch((error: unknown) => setProblem(wordsOf(error)))
      .finally(() => setPending(false));
  }
  return (
    <>
      {problem !== null && (
        <p role="alert" className="w-full text-label text-destructive">
          {problem}
        </p>
      )}
      <Button ref={decline} disabled={pending} variant="ghost" onClick={() => void decide(false)}>
        {declineLabel}
      </Button>
      {view?.approveLabel !== null && (
        <Button
          disabled={view === null || pending}
          variant={view?.destroys === true ? "destructive" : "primary"}
          onClick={() => void decide(true)}
        >
          {view?.approveLabel ?? "Approve once"}
        </Button>
      )}
    </>
  );
}

/** The review of a call someone else makes, and the person's answer to it, inside the card that asks. */
export function ActionApproval({
  invocation,
  answer,
}: {
  readonly invocation: ActionInvocation;
  readonly answer: ApprovalAnswer;
}) {
  const reading = useActionReview(invocation);
  return (
    <div className="mt-2 flex flex-col gap-2">
      <ReviewEvidence reading={reading} />
      <div className="flex flex-wrap justify-end gap-1">
        <ApprovalDecision
          invocation={invocation}
          reading={reading}
          answer={answer}
          declineLabel="Decline"
        />
      </div>
    </div>
  );
}
