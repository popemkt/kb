/**
 * The review of a call the person makes themselves, in a modal: what it shows
 * in the body, the answer in the footer, so it stays in view.
 */
import type { ActionInvocation } from "@kb/contracts";
import { ApprovalDecision, ReviewEvidence } from "./action-approval";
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
  readonly answer: (approved: boolean) => void | Promise<void>;
  readonly close: () => void;
  /** The panel's own classes, its width above all (`Dialog`). */
  readonly className?: string;
}) {
  const reading = useActionReview(invocation);
  return (
    <Dialog
      title={title}
      onClose={close}
      {...(className === undefined ? {} : { className })}
      actions={<ApprovalDecision reading={reading} answer={answer} declineLabel="Cancel" />}
    >
      <ReviewEvidence reading={reading} />
    </Dialog>
  );
}
