/** The Today row (DESIGN-UI.md → Days): under Home, opening today's node. */
import { SunIcon } from "@phosphor-icons/react";
import {
  paramsOf,
  SidebarRow,
  SidebarSection,
  useGraphRead,
  usePageGraph,
  type MatchedRoute,
} from "@kb/ui-sdk";
import { NodeView } from "@kb/views";
import { heldDay, openToday, pageDay } from "./today";

export function TodaySection({ route }: { readonly route: MatchedRoute | null }) {
  const { schema } = useGraphRead();
  // Asked again as the graph moves, so a page left open past midnight turns with it.
  const today = heldDay(schema, usePageGraph(pageDay));
  return (
    <SidebarSection>
      <SidebarRow
        label="Today"
        icon={<SunIcon size={14} />}
        active={today !== null && paramsOf(route, NodeView)?.node === today}
        onClick={() => void openToday()}
      />
    </SidebarSection>
  );
}
