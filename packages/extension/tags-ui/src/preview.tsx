import { Button, Dialog } from "@kb/ui-sdk";
import { question } from "./question";
import type { TemplateChanges } from "@kb/tags";

export interface Preview {
  expected: ReturnType<typeof TemplateChanges.parse>;
  apply: null | (() => Promise<void>);
}

export default function PreviewDialog({ expected, apply, close }: Preview & { close: () => void }) {
  return (
    <Dialog
      title="Update from template"
      onClose={close}
      actions={
        <>
          <Button onClick={close}>{apply ? "Cancel" : "Close"}</Button>
          {apply && (
            <Button
              variant="primary"
              onClick={() => {
                close();
                void apply();
              }}
            >
              Update
            </Button>
          )}
        </>
      }
    >
      {question(expected)}
    </Dialog>
  );
}
