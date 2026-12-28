/** A device in Settings → Devices (DESIGN-UI.md → Settings): its name, since when, and its removal. */
import { useState } from "react";
import { Dialog, cn, toast, wordsOf } from "@kb/ui-sdk";
import { revokeDevice } from "@/actions/devices";
import { BUTTON } from "./extension-actions";

export function Device({
  id,
  name,
  since,
}: {
  readonly id: string;
  readonly name: string;
  readonly since: string;
}) {
  const [confirming, setConfirming] = useState(false);
  const cancel = () => setConfirming(false);
  const remove = () => {
    cancel();
    revokeDevice(id)
      .then(() => toast(`${name} is removed`, "info"))
      .catch((error: unknown) => toast(wordsOf(error)));
  };
  return (
    <div className="flex items-center gap-3 py-1" data-device={id}>
      <span className="min-w-0 flex-1 text-ui wrap-anywhere text-foreground">{name}</span>
      <time className="text-meta text-muted-foreground" dateTime={since}>
        {new Date(since).toLocaleDateString([], { dateStyle: "medium" })}
      </time>
      <button
        type="button"
        className={BUTTON}
        aria-label={`Remove ${name}`}
        onClick={() => setConfirming(true)}
      >
        Remove
      </button>
      {confirming ? (
        <Dialog
          title={`Remove ${name}?`}
          onClose={cancel}
          actions={
            <>
              <button type="button" className={BUTTON} onClick={cancel} autoFocus>
                Cancel
              </button>
              <button
                type="button"
                className={cn(
                  BUTTON,
                  "border-destructive/40 text-destructive hover:bg-destructive/10",
                )}
                onClick={remove}
              >
                Remove
              </button>
            </>
          }
        >
          <p className="text-ui text-muted-foreground">
            It can send nothing more here until you pair it again. What it sent stays.
          </p>
        </Dialog>
      ) : null}
    </div>
  );
}
