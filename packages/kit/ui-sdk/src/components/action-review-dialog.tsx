/**
 * The review of a call the person makes themselves, in a modal: what it shows
 * in the body, the answer in the footer, so it stays in view. The keyboard is
 * on Cancel as it opens, so nothing is approved by a key held down. It is seen
 * once its review is read, so it opens at its size, or after a moment that
 * says it is still being read (`kb-late`).
 */
import { useEffect, useRef, useState } from "react";
import type { ActionInvocation } from "@kb/contracts";
import { type ApprovalAnswer, ApprovalDecision, ReviewEvidence } from "./action-approval";
import { Dialog } from "./dialog";
import { cn } from "../lib/cn";
import { drawnOf, type ReviewReading, useActionReview } from "./use-action-review";

/** `reading`, with what was last read of the one question a dialog asks while it is read again. */
function useReadAgain(reading: ReviewReading): ReviewReading {
  const [last, setLast] = useState(drawnOf(reading));
  const drawn = drawnOf(reading);
  if (drawn !== undefined && drawn !== last) setLast(drawn);
  return "pending" in reading && last !== undefined ? { ...reading, last } : reading;
}

export function ActionReviewDialog({
  title,
  invocation,
  answer,
  close,
  className,
}: {
  readonly title: string;
  readonly invocation: ActionInvocation;
  readonly answer: ApprovalAnswer;
  readonly close: () => void;
  /** The panel's own classes, its width above all (`Dialog`). */
  readonly className?: string;
}) {
  const reading = useReadAgain(useActionReview(invocation));
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => cancel.current?.focus(), []);
  return (
    <Dialog
      title={title}
      onClose={close}
      className={cn("pending" in reading && reading.last === undefined && "kb-late", className)}
      actions={
        <ApprovalDecision
          invocation={invocation}
          reading={reading}
          answer={answer}
          declineLabel="Cancel"
          decline={cancel}
        />
      }
    >
      <ReviewEvidence reading={reading} />
    </Dialog>
  );
}
