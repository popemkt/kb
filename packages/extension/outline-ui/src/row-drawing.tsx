import { outlineExtension } from "@kb/outline";
import type { Contribution } from "@kb/plugin";
import { ViewErrorBoundary } from "@kb/ui-sdk";
import type { RowPart } from "./row-plan";

/** Decide whether there is anything to place before reserving a column.
 * Drawing or deciding visibility can fail here, and its children can fail later in React. */
export function drawContribution(
  { id, owner, value: part }: Contribution<RowPart>,
  ...args: Parameters<RowPart["draw"]>
) {
  try {
    const content = part.draw(...args);
    if (content === null || content === undefined || typeof content === "boolean") return null;
    return {
      id,
      label: part.label,
      required: part.required === true,
      quiet: part.when === "point" && part.atRest?.(args[0]) !== true,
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
