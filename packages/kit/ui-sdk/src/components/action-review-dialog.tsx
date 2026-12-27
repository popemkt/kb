/**
 * The review of a call the person makes themselves, in a modal: what it shows
 * in the body, the answer in the footer, so it stays in view. The keyboard is
 * on Cancel as it opens, so nothing is approved by a key held down.
 */
import { useEffect, useRef } from "react";
import type { ActionInvocation } from "@kb/contracts";
import { type ApprovalAnswer, ApprovalDecision, ReviewEvidence } from "./action-approval";
import { Dialog } from "./dialog";
import { useActionReview } from "./use-action-review";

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
  const reading = useActionReview(invocation);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => cancel.current?.focus(), []);
  return (
    <Dialog
      title={title}
      onClose={close}
      {...(className === undefined ? {} : { className })}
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
