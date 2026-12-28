/**
 * One action review and its answer, independent of the asking surface: the
 * evidence a review of the call shows (`ReviewEvidence`) and the buttons that
 * answer it (`ApprovalDecision`), which a card draws one under the other and
 * a dialog in its body and its footer.
 */
import { type RefObject, useEffect, useRef, useState } from "react";
import type { ActionInvocation } from "@kb/contracts";
import { Button } from "./button";
import { drawnOf, type ReviewReading, useActionReview } from "./use-action-review";
import { wordsOf } from "../lib/toast";

/** What a review shows, or that it is being read, or why it could not be. */
export function ReviewEvidence({ reading }: { readonly reading: ReviewReading }) {
  const drawn = drawnOf(reading);
  if (drawn !== undefined) return drawn.content;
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

/** Whether the keyboard is on nothing, or on something of `within`. */
function holdsFocus(within: HTMLElement): boolean {
  const held = document.activeElement;
  return held === null || held === document.body || within.contains(held);
}

/**
 * The buttons that answer a review, and why the last answer failed. Nothing
 * is approved before it is read, so the button that does is drawn once it
 * is: at the other end from the one that declines, so neither ever stands
 * where the other was. An answer that leaves the question open puts the
 * keyboard on the declining one, which the answer had taken it from.
 */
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
  readonly decline?: RefObject<HTMLButtonElement | null>;
}) {
  /** Whether an answer is on its way, and whether one came back. */
  const [asked, setAsked] = useState<"open" | "pending" | "answered">("open");
  const [problem, setProblem] = useState<string | null>(null);
  const own = useRef<HTMLButtonElement>(null);
  const declining = decline ?? own;
  const view = drawnOf(reading);
  const pending = asked === "pending";
  useEffect(() => {
    const button = declining.current;
    const answers = button?.parentElement ?? null;
    if (asked === "answered" && answers !== null && holdsFocus(answers)) button?.focus();
  }, [asked, declining]);
  function decide(approved: boolean) {
    setAsked("pending");
    setProblem(null);
    return Promise.resolve()
      .then(() => answer(approved, view?.invocation ?? invocation))
      .catch((error: unknown) => setProblem(wordsOf(error)))
      .finally(() => setAsked("answered"));
  }
  return (
    <>
      {problem !== null && (
        <p role="alert" className="w-full text-label text-destructive">
          {problem}
        </p>
      )}
      <Button
        ref={declining}
        className="mr-auto"
        disabled={pending}
        variant="ghost"
        onClick={() => void decide(false)}
      >
        {declineLabel}
      </Button>
      {view !== undefined && view.approveLabel !== null && (
        <Button
          disabled={!("view" in reading) || pending}
          variant={view.destroys === true ? "destructive" : "primary"}
          onClick={() => void decide(true)}
        >
          {view.approveLabel}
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
      <div className="flex flex-wrap items-center gap-1">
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
