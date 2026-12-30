import { ViewErrorBoundary } from "@kb/ui-sdk";
import type { RowPart } from "./row-plan";

/** Decide whether there is anything to place before reserving a column.
 * A pure draw can fail here, and its children can fail later in React. */
export function drawContribution(part: RowPart, ...args: Parameters<RowPart["draw"]>) {
  try {
    const content = part.draw(...args);
    if (content === null || content === undefined || typeof content === "boolean") return null;
    return (
      <ViewErrorBoundary fallback={null} resetKey={args[0].shown.id}>
        {content}
      </ViewErrorBoundary>
    );
  } catch {
    return null;
  }
}
