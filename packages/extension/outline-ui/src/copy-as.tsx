/**
 * The Copy as… dialog's host, drawn once for the page (DESIGN-UI.md →
 * Outline editor, "Copy, cut and Copy as…"). The dialog's code loads when
 * it first opens.
 */
import { deferred } from "@kb/ui-sdk";
import { closeCopyAs, useCopyAs } from "./copy-as-state";

const CopyAsDialog = deferred(() => import("./copy-as-dialog").then((m) => m.default));

/** The dialog, while it is open. */
export function CopyAsHost() {
  const rows = useCopyAs((s) => s.rows);
  return rows === null ? null : <CopyAsDialog rows={rows} onClose={closeCopyAs} />;
}
