/**
 * The add row where a collection view's rows are (DESIGN-UI.md → Adding to a
 * frame): the view says what the row holds there, its filter and a group's
 * value, and its host makes it (`FrameSubject.addRow`).
 */
import { AddRow, type FrameSubject, type RowCondition } from "@kb/ui-sdk";
import type { ViewFilter } from "@kb/views";

/** No conditions beyond the view's filter. */
const NOTHING: readonly RowCondition[] = [];

/** The add row (`AddRow`), named for where it adds ("Add to Doing"); none in a frame that takes no rows. */
export function FrameAddRow({
  frame,
  filters,
  where = NOTHING,
  label,
}: {
  readonly frame: FrameSubject;
  /** The view's filter, which every row it adds holds. */
  readonly filters: readonly ViewFilter[];
  readonly where?: readonly RowCondition[];
  readonly label: string;
}) {
  const { addRow } = frame;
  return addRow === null ? null : (
    <AddRow
      label={label}
      data-add-row={frame.frameId}
      onAdd={() => addRow([...filters, ...where])}
    />
  );
}
