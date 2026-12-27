import { TrashIcon } from "@phosphor-icons/react";
import { isTrashOn, SYSTEM_IDS } from "@kb/model";
import {
  followToPage,
  type MatchedRoute,
  navigate,
  paramsOf,
  SidebarRow,
  SidebarSection,
  textOr,
  useGraphRead,
} from "@kb/ui-sdk";
import { HomeView, nodePath, NodeView } from "@kb/views";
import { useGraphStore } from "@/stores/graph.store";

const { trash } = SYSTEM_IDS;

/**
 * The sidebar's way to Trash, which takes the rows dragged onto it
 * (DESIGN-UI.md → Trash). Where deletes are final it is there only while
 * something is in it.
 */
export function TrashSection({ route }: { readonly route: MatchedRoute | null }) {
  const { schema } = useGraphRead();
  const isZoomedIn = useGraphStore((s) => s.rootNodeId === trash);
  const place = schema.get(trash);
  if (place === undefined || (!isTrashOn(schema) && place.children.length === 0)) return null;
  const isOpen =
    paramsOf(route, NodeView)?.node === trash || (isZoomedIn && paramsOf(route, HomeView) !== null);
  return (
    <SidebarSection>
      <SidebarRow
        label={textOr(place.text, "Trash")}
        icon={<TrashIcon size={14} />}
        active={isOpen}
        dropNode={trash}
        onClick={() => {
          navigate(nodePath(trash));
          followToPage();
        }}
      />
    </SidebarSection>
  );
}
