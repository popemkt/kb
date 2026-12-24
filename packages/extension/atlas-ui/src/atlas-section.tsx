import { MapTrifoldIcon } from "@phosphor-icons/react";
import { ATLAS_PATH, AtlasView } from "@kb/atlas";
import { navigate, paramsOf, SidebarRow, SidebarSection, type MatchedRoute } from "@kb/ui-sdk";

export function AtlasSection({ route }: { readonly route: MatchedRoute | null }) {
  return (
    <SidebarSection>
      <SidebarRow
        label="Atlas"
        icon={<MapTrifoldIcon size={14} />}
        active={paramsOf(route, AtlasView) !== null}
        onClick={() => navigate(ATLAS_PATH)}
      />
    </SidebarSection>
  );
}
