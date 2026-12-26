import { useMemo, type RefObject } from "react";
import { anchorAt } from "@kb/ui-sdk";

/**
 * What the panel of a value's editor stands by: a date's calendar, a
 * picker's list, a text's `[[` list. It is the value whole, its actions with
 * it (`ValueItem`), not the editor `own` alone: on a card and on a phone they
 * stand on the line under what is edited, and a panel by the editor would
 * cover them. An editor no value holds, a new value's or a field's picker,
 * stands for itself.
 */
export function useValueAnchor(own: RefObject<HTMLElement | null>): RefObject<HTMLElement | null> {
  return useMemo(
    () => anchorAt(() => own.current?.closest<HTMLElement>("[data-field-value]") ?? own.current),
    [own],
  );
}
