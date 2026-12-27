/**
 * A list a page adds below a node's outline (the references to it, a tag's
 * instances), shown a step at a time: its first rows, then a line that shows
 * the next few, so a page costs what it shows, however long the list is
 * (DESIGN-UI.md → Lists in steps). The list's heading says how many it
 * holds in all.
 */
import { type MouseEvent, type ReactNode, useState } from "react";
import { flushSync } from "react-dom";
import { OutlineLine } from "@kb/ui-sdk";
import { lineBeside, SECTION_BUTTON, stepOnto } from "./section-lines";

/** How far each `kept` list was last shown since the page loaded, by its name. */
const lastShown = new Map<string, number>();

export function RowsInSteps<Row>({
  rows,
  first,
  more,
  noun,
  depth = 0,
  kept,
  renderRows,
}: {
  readonly rows: readonly Row[];
  /** How many rows are shown at first. */
  readonly first: number;
  /** How many more each "Show more" shows. */
  readonly more: number;
  /** What the rows are, where "Show 10 more" alone would not say. */
  readonly noun?: string;
  readonly depth?: number;
  /** The list's name, where coming Back to it finds it as long as it was left. */
  readonly kept?: string;
  /** Draw the rows shown so far, from the first. */
  readonly renderRows: (shown: readonly Row[]) => ReactNode;
}) {
  const [shown, setShown] = useState(
    () => (kept === undefined ? undefined : lastShown.get(kept)) ?? first,
  );
  // The line goes or moves down, so the keyboard goes to the first row it shows.
  const showMore = ({ currentTarget }: MouseEvent) => {
    const above = lineBeside(currentTarget, -1);
    if (kept !== undefined) lastShown.set(kept, shown + more);
    flushSync(() => setShown(shown + more));
    const added = above === undefined ? undefined : lineBeside(above, 1);
    if (added !== undefined) stepOnto(added);
  };
  const hidden = rows.length - shown;
  const next = Math.min(hidden, more);
  return (
    <>
      {renderRows(rows.slice(0, shown))}
      {hidden > 0 && (
        <OutlineLine
          depth={depth}
          text={
            <button
              type="button"
              className="-ml-1 rounded-xs px-1 py-0.5 text-caption text-faint-foreground hover:bg-foreground/5 hover:text-foreground transition-colors duration-100 cursor-pointer"
              data-show-more="true"
              {...SECTION_BUTTON}
              onClick={showMore}
            >
              {[`Show ${next} more`, noun].filter(Boolean).join(" ")}
              {hidden > next && <span className="text-faint-foreground"> · {hidden} hidden</span>}
            </button>
          }
        />
      )}
    </>
  );
}
