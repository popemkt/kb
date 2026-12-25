/** The Today row (DESIGN-UI.md → Days): under Home, opening today's node. */
import { SunIcon } from "@phosphor-icons/react";
import { DAYS_IDS, periodNodeOf } from "@kb/days";
import {
  paramsOf,
  SidebarRow,
  SidebarSection,
  useGraphRead,
  usePageGraph,
  type MatchedRoute,
} from "@kb/ui-sdk";
import { NodeView } from "@kb/views";
import { openToday, pageDay } from "./today";

export function TodaySection({ route }: { readonly route: MatchedRoute | null }) {
  const { schema, outline } = useGraphRead();
  const days = schema.naming(DAYS_IDS.keyField).filter((day) => outline.has(day.id));
  // Asked again as the graph moves, so a page left open past midnight turns with it.
  const today = periodNodeOf(days, usePageGraph(pageDay));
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
