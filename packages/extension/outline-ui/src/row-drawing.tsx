import { ViewErrorBoundary } from "@kb/ui-sdk";
import type { RowPart } from "./row-plan";

interface DrawingProps {
  part: RowPart;
  args: Parameters<RowPart["draw"]>;
}

function Drawing({ part, args }: DrawingProps) {
  return part.draw(...args);
}

/** The contribution's call and the component it returns can fail separately.
 * Keep both inside the boundary of the one part on the one row. */
export function RowDrawing(props: DrawingProps) {
  return (
    <ViewErrorBoundary fallback={null} resetKey={props.args[0].shown.id}>
      <Drawing {...props} />
    </ViewErrorBoundary>
  );
}
