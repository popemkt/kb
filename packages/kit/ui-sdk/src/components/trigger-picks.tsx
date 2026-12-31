import type { RefObject } from "react";
import { createPortal } from "react-dom";
import type { TextTrigger } from "../lib/text-triggers";
import { PickerList, type PickerListProps } from "./picker-list";

/** What a trigger offers: at the text, or among the keys over the keyboard where `place` is. */
export function TriggerPicks({
  place,
  anchorRef,
  onDismiss,
  createLabel,
  ...list
}: {
  readonly place: HTMLElement | null;
  readonly anchorRef: RefObject<HTMLElement | null>;
  readonly onDismiss: () => void;
  readonly createLabel: TextTrigger["createLabel"];
} & Pick<PickerListProps, "rows" | "activeIndex" | "onHover" | "onPick">) {
  const shown = { ...list, ...(createLabel === undefined ? {} : { createLabel }) };
  if (place === null)
    return (
      <PickerList {...shown} placement="popover" anchorRef={anchorRef} onDismiss={onDismiss} />
    );
  return createPortal(<PickerList {...shown} placement="keys" emptyText="Nothing found" />, place);
}
