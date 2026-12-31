/**
 * The end of a row that is in Trash by itself (DESIGN-UI.md → Trash):
 * Restore and Delete for good, each where the row's menu has it.
 */
import { ArrowBendUpLeftIcon, TrashIcon } from "@phosphor-icons/react";
import {
  browserHost,
  deleteNodes,
  IconButton,
  restoreNodes,
  useIsActive,
  useIsSelected,
} from "@kb/ui-sdk";

export function TrashRowAction({
  action,
  label,
  nodeId,
  instanceKey,
}: {
  readonly action: "restore" | "delete";
  readonly label: string;
  readonly nodeId: string;
  readonly instanceKey: string;
}) {
  // Of a list of rows that each have two, Tab goes through those of the one the keyboard is on.
  const isSelected = useIsSelected(nodeId, instanceKey);
  const isActive = useIsActive(nodeId, instanceKey);
  const tabIndex = isSelected || isActive ? 0 : -1;
  const restore = action === "restore";
  return (
    <IconButton
      label={label}
      icon={restore ? ArrowBendUpLeftIcon : TrashIcon}
      tabIndex={tabIndex}
      onClick={() => {
        browserHost().selectNode(nodeId, instanceKey);
        const perform = restore ? restoreNodes : deleteNodes;
        void perform(browserHost().writes, [nodeId]);
      }}
    />
  );
}
