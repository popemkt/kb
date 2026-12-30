import { outlineExtension } from "@kb/outline";
import type { Placement } from "./row-layout";
import { ViewErrorBoundary } from "@kb/ui-sdk";
import type { RowPart } from "./row-plan";

/** Decide whether there is anything to place before reserving a column.
 * Drawing or deciding visibility can fail here, and its children can fail later in React. */
export function drawContribution(
  { id, owner, value: part, when }: Placement,
  ...args: Parameters<RowPart["draw"]>
) {
  try {
    const content = part.draw(...args);
    if (content === null || content === undefined || typeof content === "boolean") return null;
    return {
      id,
      mark: args[3],
      label: part.label,
      required: part.required === true,
      quiet: when === "point" && part.atRest?.(args[0]) !== true && args[0].title?.quiet !== false,
      content:
        owner === outlineExtension.name ? (
          content
        ) : (
          <ViewErrorBoundary fallback={null} resetKey={args[0].shown.id}>
            {content}
          </ViewErrorBoundary>
        ),
    };
  } catch {
    return null;
  }
}
