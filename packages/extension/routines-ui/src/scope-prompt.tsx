import type { PendingMove } from "./actions";
import { moveScopes } from "./drag";
import { BUTTON_CLASS, PRIMARY_BUTTON_CLASS } from "./buttons";
import { Dialog } from "@kb/ui-sdk";

/** A repeating instance dragged somewhere: move just this one, or every one of its series? */
export function ScopePrompt({
  pending: { entry, to },
  onChoose,
  onCancel,
}: {
  readonly pending: PendingMove;
  readonly onChoose: (scope: "one" | "series") => void;
  readonly onCancel: () => void;
}) {
  const { one, series } = moveScopes(entry, to);
  return (
    <Dialog
      title={`Move “${entry.title === "" ? "Untitled" : entry.title}”`}
      onClose={onCancel}
      testId="scope-prompt"
      actions={
        <>
          <button type="button" className={BUTTON_CLASS} onClick={onCancel}>
            Cancel
          </button>
          <button
            type="button"
            className={BUTTON_CLASS}
            disabled={!series}
            onClick={() => onChoose("series")}
          >
            The whole series
          </button>
          <button
            type="button"
            disabled={!one}
            autoFocus
            className={PRIMARY_BUTTON_CLASS}
            onClick={() => onChoose("one")}
          >
            Just this one
          </button>
        </>
      }
    >
      <p className="text-ui text-muted-foreground">
        It repeats. Move just this one, or the whole series?
      </p>
    </Dialog>
  );
}
