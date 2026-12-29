/**
 * Words a person wrote that nothing on the page has now: a write of them the
 * server refused, or the row they were being written in taken away elsewhere. The
 * toast that says so keeps them and offers them to be copied (DESIGN-UI.md →
 * Replica sync → Push lane).
 */
import { useLayoutEffect, useRef } from "react";
import { copyText } from "./copy";
import { type HeldText, toast, type ToastAction } from "./toast";

/**
 * Say `message` with `held`, words no node has now, to be copied from the
 * toast; where the browser allows no copy, the toast shows them whole.
 */
export function toastHolding(message: string, held: HeldText): void {
  const copy: ToastAction = {
    label: `Copy ${held.what.toLowerCase()}`,
    holds: held,
    run: () =>
      void copyText(held.text, held.what).then((copied) => {
        if (!copied) toast(`Not saved: ${held.text}`, "error", copy);
      }),
    stands: () => true,
    subscribe: () => () => undefined,
  };
  toast(message, "error", copy);
}

/**
 * Say that somebody else took away the node `held.of` a person was writing in,
 * and where it `went`, keeping what they wrote.
 */
export function toastRowTaken(held: HeldText, went: "deleted" | "moved to Trash"): void {
  const written =
    held.what === "Document" ? "document you were editing" : "row you were writing in";
  const message = `The ${written} was ${went}.`;
  if (held.text.trim() === "") toast(message);
  else toastHolding(message, held);
}

/**
 * Hold what is typed in an editor that is taken off the page while it is
 * open, because somebody else deleted or changed what it writes: that ends no
 * edit, so nothing else has the words. `draft` says what is typed and not
 * written yet, null when that is nothing, `of` what it is written in (null: a
 * place that is no node's), and `what` of it.
 */
export function useHeldDraft(
  of: string | null,
  what: HeldText["what"],
  draft: () => string | null,
): void {
  const latest = useRef({ of, what, draft });
  useLayoutEffect(() => {
    latest.current = { of, what, draft };
  });
  useLayoutEffect(
    () => () => {
      const { of: from, what: kind, draft: typed } = latest.current;
      const text = typed();
      if (from === null || text === null || text.trim() === "") return;
      toastHolding("Not saved: what you were writing is not on the page any more.", {
        of: from,
        what: kind,
        text,
      });
    },
    [],
  );
}
