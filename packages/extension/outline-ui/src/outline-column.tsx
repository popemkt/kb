import { OutlineEditor } from "./outline-editor";
import { cn, pointMark, usePrefs } from "@kb/ui-sdk";
import { IngestPoint } from "./ingest";
import { usePageKeyboard } from "./use-page-keyboard";

/**
 * The one content column: centered 768px or fluid, per the width pref. It is
 * as tall as its page, so a click anywhere under the rows is on it, and it
 * holds the page's keyboard while no row does.
 */
export function OutlineColumn({ root }: { readonly root?: string | undefined }) {
  const width = usePrefs((prefs) => prefs.width);
  const keyboard = usePageKeyboard(root);
  return (
    <div
      {...keyboard}
      className={cn(
        "kb-shell min-h-full w-full outline-none",
        width === "centered" ? "mx-auto max-w-3xl px-4" : "px-8",
      )}
      {...pointMark(IngestPoint)}
    >
      <OutlineEditor root={root} />
    </div>
  );
}
