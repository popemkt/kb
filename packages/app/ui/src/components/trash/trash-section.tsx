import { TrashIcon } from "@phosphor-icons/react";
import { SYSTEM_IDS } from "@kb/model";
import {
  type MatchedRoute,
  paramsOf,
  SidebarRow,
  SidebarSection,
  textOr,
  useGraphRead,
} from "@kb/ui-sdk";
import { HomeView, NodeView } from "@kb/views";
import { useGraphStore } from "@/stores/graph.store";
import { goToTrash, hasTrash } from "./go-to-trash";

const { trash } = SYSTEM_IDS;

/**
 * The sidebar's way to Trash, which takes the rows dragged onto it
 * (DESIGN-UI.md → Trash), while there is one to go to.
 */
export function TrashSection({ route }: { readonly route: MatchedRoute | null }) {
  const { schema } = useGraphRead();
  const isZoomedIn = useGraphStore((s) => s.rootNodeId === trash);
  if (!hasTrash(schema)) return null;
  const isOpen =
    paramsOf(route, NodeView)?.node === trash || (isZoomedIn && paramsOf(route, HomeView) !== null);
  return (
    <SidebarSection>
      <SidebarRow
        label={textOr(schema.get(trash)?.text, "Trash")}
        icon={<TrashIcon size={14} />}
        active={isOpen}
        dropNode={trash}
        onClick={goToTrash}
      />
    </SidebarSection>
  );
}
